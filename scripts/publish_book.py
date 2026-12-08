#!/usr/bin/env python3
"""
One-command publisher for casebound: optionally runs prep_book.py on a PDF,
then incrementally syncs the output folder to Cloudflare R2 (or any S3-compatible
bucket) in parallel with appropriate Content-Type and Cache-Control headers.

Credentials are loaded from .env (gitignored, never printed to stdout/stderr):
  R2_BUCKET=my-book-assets
  R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
  R2_ACCESS_KEY_ID=...
  R2_SECRET_ACCESS_KEY=...
  R2_PUBLIC_URL=https://cdn.example.com
  R2_VERIFY_ORIGIN=https://your-site.example  # optional

Usage examples:
  # Preview upload of an already-prepared folder (read-only, zero writes):
  python scripts/publish_book.py --dir .local-books/my-book --slug my-book --dry-run

  # Upload an already-prepared folder to R2 and verify live HTTPS + CORS:
  python scripts/publish_book.py --dir .local-books/my-book --slug my-book --verify-origin https://your-site.example

  # Render directly from a PDF and publish in one command:
  python scripts/publish_book.py path/to/interior.pdf --slug my-book \\
    --binding casebound --paper coated-115 --spine-mm 28.4 \\
    --cover-front cover-front.webp --cover-spine cover-spine.webp --cover-back cover-back.webp
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ENV_PATH = REPO_ROOT / ".env"
PREP_SCRIPT = Path(__file__).resolve().parent / "prep_book.py"

ALLOWED_EXTS = {".webp", ".json", ".png", ".jpg", ".jpeg", ".avif"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9/_-]{0,120}$")

mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/avif", ".avif")
mimetypes.add_type("application/json", ".json")


def load_dotenv(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if env_path.is_file():
        for raw_line in env_path.read_text(encoding="utf-8-sig").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            if line.lower().startswith("export "):
                line = line[7:].strip()
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            values[key] = val
    # Existing process environment overrides .env if explicitly supplied.
    for key in (
        "R2_BUCKET",
        "R2_ENDPOINT",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_PUBLIC_URL",
        "R2_VERIFY_ORIGIN",
    ):
        env_val = os.environ.get(key)
        if env_val:
            values[key] = env_val.strip()
    return values


def normalize_endpoint(raw_endpoint: str, bucket: str) -> str:
    url = raw_endpoint.strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in ("https", "http") or not parsed.netloc:
        raise ValueError("R2_ENDPOINT must be a valid https:// URL (value redacted).")
    path_clean = parsed.path.strip("/")
    # If user copied the bucket-specific S3 URL ending in /<bucket>, strip it cleanly.
    if path_clean == bucket:
        return f"{parsed.scheme}://{parsed.netloc}"
    if path_clean:
        return f"{parsed.scheme}://{parsed.netloc}/{path_clean}"
    return f"{parsed.scheme}://{parsed.netloc}"


def file_md5_hex(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        while True:
            chunk = f.read(262144)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def make_s3_client(cfg: dict[str, str], workers: int):
    try:
        import boto3
        from botocore.config import Config
    except ImportError as exc:
        raise SystemExit(
            "Error: boto3 is not installed. Run: python -m pip install boto3"
        ) from exc

    endpoint = normalize_endpoint(cfg["R2_ENDPOINT"], cfg["R2_BUCKET"])
    config_kwargs: dict[str, Any] = {
        "region_name": "auto",
        "max_pool_connections": max(16, workers + 8),
        "retries": {"max_attempts": 4, "mode": "standard"},
        "s3": {"addressing_style": "path"},
    }
    # Guard newer botocore (>=1.36) flexible checksum defaults for maximum R2 compatibility.
    try:
        test_cfg = Config(
            **config_kwargs,
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        )
        boto_cfg = test_cfg
    except TypeError:
        boto_cfg = Config(**config_kwargs)

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=cfg["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=cfg["R2_SECRET_ACCESS_KEY"],
        config=boto_cfg,
    )


def list_remote_objects(s3, bucket: str, prefix: str) -> dict[str, tuple[str, int]]:
    """Returns {key: (etag_unquoted_lower, size_bytes)} under prefix."""
    remote: dict[str, tuple[str, int]] = {}
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            etag = str(obj.get("ETag", "")).strip('"').lower()
            size = int(obj.get("Size", 0))
            remote[key] = (etag, size)
    return remote


def collect_local_files(book_dir: Path) -> list[tuple[str, Path, int]]:
    manifest = book_dir / "manifest.json"
    if not manifest.is_file():
        raise SystemExit(f"Error: manifest.json not found in {book_dir}")

    files: list[tuple[str, Path, int]] = []
    for p in sorted(book_dir.rglob("*")):
        if not p.is_file():
            continue
        if p.suffix.lower() not in ALLOWED_EXTS:
            continue
        rel = p.relative_to(book_dir).as_posix()
        files.append((rel, p, p.stat().st_size))
    return files


def content_type_for(rel: str) -> str:
    low = rel.lower()
    if low.endswith(".webp"):
        return "image/webp"
    if low.endswith(".json"):
        return "application/json; charset=utf-8"
    if low.endswith(".avif"):
        return "image/avif"
    if low.endswith(".png"):
        return "image/png"
    if low.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    return mimetypes.guess_type(rel)[0] or "application/octet-stream"


def cache_control_for(rel: str, immutable: bool) -> str:
    if rel.lower().endswith(".json"):
        return "public, max-age=300, must-revalidate"
    if immutable:
        return "public, max-age=31536000, immutable"
    return "public, max-age=604800"


def verify_public_url(public_base: str, slug: str, origin: str | None, check_manifest: bool = True) -> bool:
    base = public_base.rstrip("/")
    manifest_url = f"{base}/{slug}/manifest.json"
    ok = True

    def probe(url: str, method: str = "HEAD") -> tuple[int, str, str, bytes]:
        headers = {"User-Agent": "casebound-publisher/1.0"}
        if origin:
            headers["Origin"] = origin
        req = Request(url, method=method, headers=headers)
        with urlopen(req, timeout=15) as resp:
            body = resp.read() if method == "GET" else b""
            return (
                resp.status,
                resp.headers.get("Content-Type", ""),
                resp.headers.get("Access-Control-Allow-Origin", ""),
                body,
            )

    if not check_manifest:
        # Read-only preflight check that the custom domain resolves over HTTPS.
        try:
            st, ct, acao, _ = probe(manifest_url, "HEAD")
            cors_note = f" (CORS ACAO={acao or 'none'})" if origin else ""
            print(f"Public domain check: {manifest_url} -> HTTP {st}{cors_note}")
        except HTTPError as e:
            acao = e.headers.get("Access-Control-Allow-Origin", "") if e.headers else ""
            if e.code == 404:
                print("Public domain reachable (HTTPS OK, manifest not uploaded yet -> HTTP 404).")
            else:
                cors_note = f" (CORS ACAO={acao or 'none'})" if origin else ""
                print(f"Public domain responded HTTP {e.code}{cors_note}.")
        except URLError as e:
            print(f"Warning: could not reach {base} yet ({e.reason}). DNS/SSL may still be provisioning.")
        return True

    origin_label = origin or "none (pass --verify-origin to check CORS)"
    print(f"Verifying live deployment (Origin: {origin_label})...")
    try:
        st, ct, acao, body = probe(manifest_url, "GET")
        data = json.loads(body.decode("utf-8"))
        total = int(data["print"]["pageCount"])
        cors_part = f" | ACAO={acao or 'MISSING!'}" if origin else ""
        print(f"  OK {st} manifest.json | {total} pp | Content-Type={ct}{cors_part}")
        if origin and not acao:
            print("  Warning: Access-Control-Allow-Origin header missing! Check bucket CORS policy.")
            ok = False

        # Probe cover + first and last exported page if present.
        samples: list[str] = []
        cover_front = data.get("cover", {}).get("front")
        if cover_front and not cover_front.startswith(("http://", "https://")):
            samples.append(cover_front)
        mp = data.get("pages", {})
        tpl = mp.get("pageUrlTemplate")
        hi_tpl = mp.get("hiResPageUrlTemplate")
        if tpl:
            def fmt(t: str, p: int) -> str:
                return re.sub(
                    r"\{page(?::(\d+))?\}",
                    lambda m: str(p).zfill(int(m.group(1))) if m.group(1) else str(p),
                    t,
                )
            samples.append(fmt(tpl, 1))
            samples.append(fmt(tpl, total))
            if hi_tpl:
                samples.append(fmt(hi_tpl, 1))
        elif mp.get("pageUrls"):
            keys = sorted(mp["pageUrls"].keys(), key=lambda x: int(x))
            samples.append(mp["pageUrls"][keys[0]])
            if len(keys) > 1:
                samples.append(mp["pageUrls"][keys[-1]])

        for rel in samples:
            u = f"{base}/{slug}/{rel.lstrip('/')}"
            sst, sct, sacao, _ = probe(u, "HEAD")
            scors = f" | ACAO={sacao or 'MISSING!'}" if origin else ""
            print(f"  OK {sst} {rel} | Content-Type={sct}{scors}")
            if origin and not sacao:
                ok = False
    except Exception as e:
        print(f"  Verification failed: {e}", file=sys.stderr)
        ok = False

    return ok


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Prep (optional) and upload a casebound asset pack to Cloudflare R2."
    )
    ap.add_argument("pdf", nargs="?", default=None, help="Optional source PDF to render via prep_book.py first.")
    ap.add_argument("--dir", dest="book_dir", default=None, help="Path to an existing prepared folder containing manifest.json.")
    ap.add_argument("--slug", required=True, help='Remote folder path inside the R2 bucket (e.g. "my-book").')
    ap.add_argument("--env-file", default=str(DEFAULT_ENV_PATH), help="Path to gitignored .env file with R2 credentials.")
    ap.add_argument("--workers", type=int, default=24, help="Parallel upload threads (default: 24).")
    ap.add_argument("--immutable", action="store_true", help="Set max-age=31536000, immutable on image assets (for versioned slugs like book/v2).")
    ap.add_argument("--force", action="store_true", help="Upload all files even if remote ETag matches local MD5.")
    ap.add_argument("--delete-stale", action="store_true", help="Delete remote objects under <slug>/ not present locally.")
    ap.add_argument("--dry-run", action="store_true", help="Read-only plan: check auth, diff against R2, print counts, write nothing.")
    ap.add_argument("--no-verify", action="store_true", help="Skip live HTTPS/CORS verification after uploading.")
    ap.add_argument("--verify-origin", default=None, help="Origin header sent during CORS verification (or set R2_VERIFY_ORIGIN in .env).")

    args, prep_extra = ap.parse_known_args(argv)

    slug = args.slug.strip().strip("/")
    if not SLUG_RE.match(slug) or ".." in slug:
        ap.error(f"Invalid --slug {args.slug!r}. Use lowercase letters, numbers, hyphens, underscores, or slashes.")

    if not args.pdf and not args.book_dir:
        ap.error("Provide either a source PDF path or --dir <prepared-folder>.")
    if args.pdf and args.book_dir:
        ap.error("Provide either a source PDF path or --dir, not both.")

    env_path = Path(args.env_file).resolve()
    cfg = load_dotenv(env_path)
    missing = [
        k
        for k in ("R2_BUCKET", "R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
        if not cfg.get(k)
    ]
    if missing:
        print(
            f"Error: missing required R2 settings ({', '.join(missing)}) in {env_path} or environment.",
            file=sys.stderr,
        )
        return 1

    bucket = cfg["R2_BUCKET"]
    public_url = (cfg.get("R2_PUBLIC_URL") or "").rstrip("/")
    verify_origin = args.verify_origin or (cfg.get("R2_VERIFY_ORIGIN") or "").strip() or None

    if args.pdf:
        book_dir = (REPO_ROOT / ".local-books" / slug.replace("/", "-")).resolve()
        if not PREP_SCRIPT.is_file():
            print(f"Error: prep_book.py not found at {PREP_SCRIPT}", file=sys.stderr)
            return 1
        cmd = [sys.executable, str(PREP_SCRIPT), args.pdf, "--out", str(book_dir), *prep_extra]
        if "--ranges" not in prep_extra and "--range-meta" not in prep_extra and "--full" not in prep_extra:
            cmd.append("--full")
        print(f"Step 1/2: Running prep_book.py -> {book_dir}", flush=True)
        res = subprocess.run(cmd)
        if res.returncode != 0:
            return res.returncode
    else:
        if prep_extra:
            ap.error(f"Unrecognized arguments when using --dir: {' '.join(prep_extra)}")
        book_dir = Path(args.book_dir).resolve()

    local_files = collect_local_files(book_dir)
    prefix = f"{slug}/"
    workers = max(1, min(48, args.workers))

    print(
        f"Bucket:   {bucket} | Prefix: {prefix} | Local files: {len(local_files)} "
        f"({sum(sz for _, _, sz in local_files) / 1e6:.2f} MB)",
        flush=True,
    )

    s3 = make_s3_client(cfg, workers)
    t_list = time.perf_counter()
    try:
        remote = list_remote_objects(s3, bucket, prefix)
    except Exception as e:
        print(f"Error connecting to R2 bucket {bucket!r}: {e.__class__.__name__}: {e}", file=sys.stderr)
        return 1
    print(f"Remote:   {len(remote)} existing objects under {prefix} (listed in {time.perf_counter() - t_list:.2f}s)", flush=True)

    # Hash locally only when a matching remote object exists (saves disk read on first upload).
    to_upload: list[tuple[str, Path, int]] = []
    skipped = 0
    local_keys: set[str] = set()

    for rel, path, size in local_files:
        key = f"{prefix}{rel}"
        local_keys.add(key)
        if not args.force and key in remote:
            rem_etag, rem_size = remote[key]
            if rem_size == size:
                if "-" not in rem_etag and file_md5_hex(path) == rem_etag:
                    skipped += 1
                    continue
        to_upload.append((rel, path, size))

    stale_keys = sorted(set(remote.keys()) - local_keys) if args.delete_stale else []

    # Upload manifest.json last so readers never see a manifest pointing at un-uploaded WebPs.
    to_upload.sort(key=lambda item: (1 if item[0] == "manifest.json" else 0, item[0]))
    upload_bytes = sum(sz for _, _, sz in to_upload)

    print(
        f"Plan:     upload {len(to_upload)} files ({upload_bytes / 1e6:.2f} MB) | "
        f"skip {skipped} unchanged"
        + (f" | delete {len(stale_keys)} stale" if args.delete_stale else ""),
        flush=True,
    )
    if public_url:
        print(f"Target:   {public_url}/{slug}/manifest.json", flush=True)

    if args.dry_run:
        if public_url and not args.no_verify:
            verify_public_url(public_url, slug, verify_origin, check_manifest=False)
        print("Dry run complete (zero objects modified).")
        return 0

    t_up = time.perf_counter()
    manifest_item: tuple[str, Path, int] | None = None
    asset_items = to_upload
    if to_upload and to_upload[-1][0] == "manifest.json":
        manifest_item = to_upload[-1]
        asset_items = to_upload[:-1]

    def put_one(item: tuple[str, Path, int]) -> int:
        rel, path, size = item
        key = f"{prefix}{rel}"
        ct = content_type_for(rel)
        cc = cache_control_for(rel, args.immutable)
        data = path.read_bytes()
        s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=data,
            ContentType=ct,
            CacheControl=cc,
        )
        return size

    done = 0
    sent_bytes = 0
    total_to_send = len(to_upload)
    report_every = max(1, total_to_send // 10)

    if asset_items:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(put_one, item) for item in asset_items]
            for fut in as_completed(futs):
                sent_bytes += fut.result()
                done += 1
                if done % report_every == 0 or done == len(asset_items):
                    elapsed = max(0.01, time.perf_counter() - t_up)
                    mbps = (sent_bytes / 1e6) / elapsed
                    print(
                        f"  uploaded {done}/{total_to_send} ({sent_bytes / 1e6:.1f}/{upload_bytes / 1e6:.1f} MB, {mbps:.1f} MB/s)",
                        flush=True,
                    )

    if manifest_item is not None:
        sent_bytes += put_one(manifest_item)
        done += 1
        print(f"  uploaded {done}/{total_to_send} (manifest.json finalized)", flush=True)

    if stale_keys:
        for i in range(0, len(stale_keys), 1000):
            batch = [{"Key": k} for k in stale_keys[i : i + 1000]]
            s3.delete_objects(Bucket=bucket, Delete={"Objects": batch, "Quiet": True})
        print(f"  deleted {len(stale_keys)} stale remote objects.", flush=True)

    total_s = time.perf_counter() - t_up
    print(f"Upload complete: {done} files ({sent_bytes / 1e6:.2f} MB) in {total_s:.1f}s.", flush=True)

    if public_url and not args.no_verify:
        ok = verify_public_url(public_url, slug, verify_origin, check_manifest=True)
        if not ok:
            return 2

    if public_url:
        print(f"\nEmbed URL:\n  {public_url}/{slug}/manifest.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
