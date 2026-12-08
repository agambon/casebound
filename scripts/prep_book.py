#!/usr/bin/env python3
"""
Pre-render a PDF into a web-ready static asset folder + manifest.json for casebound.

Features:
  - Reads exact page count and trimmed width/height (mm) directly from the supplied PDF.
  - Auto-respects embedded PDF TrimBox when smaller than MediaBox, or applies an explicit --bleed (mm).
  - Supports single-page interior PDFs and double-wide facing-spread PDFs (--layout auto|single|spreads).
  - Exports ONLY requested --ranges for true redaction security (omitted pages are never written),
    or --full for every page 1..N.
  - Emits two-tier progressive WebPs by default:
      * pages/pNNN.webp  (900 px wide, fast 3D flipping and instant lightbox base frame)
      * hi/pNNN.webp     (1600 px wide, ~213 DPI flat reading zoom; disable with --no-hi)
  - Parallelized across CPU cores using PyMuPDF (fitz) + Pillow.

Usage examples:
  # Full book (host output folder on Cloudflare R2, S3, or static storage):
  python scripts/prep_book.py path/to/interior.pdf --out ./out/my-book --full --binding casebound --paper coated-115

  # Gated sample preview (only the listed pages are exported; full physical spine kept):
  python scripts/prep_book.py path/to/interior.pdf --out ./public/books/my-book \\
    --ranges "6-7,18-23,46-47" \\
    --binding casebound --paper coated-115 --spine-mm 28.4 \\
    --cover-front cover-front.webp --cover-spine cover-spine.webp --cover-back cover-back.webp
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
from typing import Any

import fitz  # PyMuPDF
from PIL import Image

PT_TO_MM = 25.4 / 72.0
MM_TO_PT = 72.0 / 25.4

BINDINGS = ("casebound", "paperback", "layflat", "saddle-stitch")
SPINE_SHAPES = ("flat", "rounded")
FINISHES = ("matte", "satin", "cloth", "gloss")
PAPERS = (
    "coated-115",
    "coated-130",
    "coated-150",
    "uncoated-80",
    "uncoated-100",
    "cream-90",
    "board-350",
)
REDACTED_STYLES = ("editorial-card", "ghost-lines", "redacted-bars", "skip")


def parse_ranges(spec: str, page_count: int) -> list[dict[str, int]]:
    raw: list[tuple[int, int]] = []
    for token in re.split(r"[,;\n]+", spec):
        t = token.strip()
        if not t:
            continue
        m = re.match(r"^(\d+)\s*(?:(?:-|to)\s*(\d+))?$", t, re.I)
        if not m:
            raise ValueError(f"Invalid page range token: {t!r}")
        a = int(m.group(1))
        b = int(m.group(2)) if m.group(2) is not None else a
        lo = max(1, min(page_count, min(a, b)))
        hi = max(1, min(page_count, max(a, b)))
        raw.append((lo, hi))
    if not raw:
        raise ValueError("No valid page ranges supplied.")
    raw.sort()
    merged: list[list[int]] = []
    for lo, hi in raw:
        if merged and lo <= merged[-1][1] + 1:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    return [{"start": r[0], "end": r[1]} for r in merged]


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "book"


def compute_trim_rect(page: fitz.Page, explicit_bleed_mm: float | None) -> tuple[fitz.Rect, float, str]:
    media = page.mediabox
    if explicit_bleed_mm is not None:
        bleed_pt = max(0.0, explicit_bleed_mm) * MM_TO_PT
        max_pt = min(media.width, media.height) * 0.2
        bleed_pt = min(bleed_pt, max_pt)
        clip = fitz.Rect(
            media.x0 + bleed_pt,
            media.y0 + bleed_pt,
            media.x1 - bleed_pt,
            media.y1 - bleed_pt,
        )
        return clip, round(bleed_pt * PT_TO_MM, 2), "explicit"

    trim = page.trimbox
    dx = (media.width - trim.width) * 0.5
    dy = (media.height - trim.height) * 0.5
    if (
        trim.width > 10
        and trim.height > 10
        and (dx > 0.5 or dy > 0.5)
        and trim.x0 >= media.x0 - 0.5
        and trim.y0 >= media.y0 - 0.5
        and trim.x1 <= media.x1 + 0.5
        and trim.y1 <= media.y1 + 0.5
    ):
        avg_bleed_mm = round(((dx + dy) * 0.5) * PT_TO_MM, 2)
        return trim, avg_bleed_mm, "trimbox"

    return media, 0.0, "mediabox"


def build_slice_map(
    doc: fitz.Document,
    layout_arg: str,
    explicit_bleed_mm: float | None,
) -> tuple[list[tuple[int, str]], str, float, float, float, float, float, str]:
    pdf_count = len(doc)
    if pdf_count < 1:
        raise ValueError("Supplied PDF has zero pages.")

    p0 = doc[0]
    p0_media = p0.mediabox
    p0_trim, bleed_mm, crop_source = compute_trim_rect(p0, explicit_bleed_mm)

    inspect_spreads = layout_arg == "spreads" or (layout_arg == "auto" and pdf_count <= 64)
    if inspect_spreads:
        dims: list[tuple[float, float]] = []
        for i in range(pdf_count):
            t_rect, _, _ = compute_trim_rect(doc[i], explicit_bleed_mm)
            dims.append((t_rect.width, t_rect.height))
        min_w = min(w for w, _ in dims)
        has_double = any(
            abs(w / min_w - 2.0) < 0.14 or (layout_arg == "spreads" and w > h * 1.25)
            for w, h in dims
        )
        if has_double:
            slices: list[tuple[int, str]] = []
            single_w = min_w
            single_h = dims[0][1]
            for i, (w, h) in enumerate(dims):
                split = abs(w / min_w - 2.0) < 0.14 or (layout_arg == "spreads" and w > h * 1.25)
                if split:
                    slices.append((i, "left"))
                    slices.append((i, "right"))
                    single_w = w * 0.5
                    single_h = h
                else:
                    slices.append((i, "full"))
                    single_w = w
                    single_h = h
            raw_w_mm = round(single_w * PT_TO_MM + bleed_mm * 2.0, 2)
            raw_h_mm = round(single_h * PT_TO_MM + bleed_mm * 2.0, 2)
            return (
                slices,
                "spreads",
                raw_w_mm,
                raw_h_mm,
                round(single_w * PT_TO_MM, 2),
                round(single_h * PT_TO_MM, 2),
                bleed_mm,
                crop_source,
            )

    slices = [(i, "full") for i in range(pdf_count)]
    return (
        slices,
        "single",
        round(p0_media.width * PT_TO_MM, 2),
        round(p0_media.height * PT_TO_MM, 2),
        round(p0_trim.width * PT_TO_MM, 2),
        round(p0_trim.height * PT_TO_MM, 2),
        bleed_mm,
        crop_source,
    )


def _render_chunk(task: dict[str, Any]) -> tuple[int, int, int]:
    """Worker routine rendering a subset of logical pages inside its own fitz.Document."""
    pdf_path: str = task["pdf_path"]
    items: list[tuple[int, int, str]] = task["items"]  # (logical_page_1based, pdf_idx_0based, half)
    explicit_bleed_mm: float | None = task["bleed_mm"]
    base_dir = Path(task["base_dir"])
    hi_dir = Path(task["hi_dir"]) if task["hi_dir"] else None
    pad: int = task["pad"]
    width_px: int = task["width_px"]
    quality: int = task["quality"]
    hi_width_px: int = task["hi_width_px"]
    hi_quality: int = task["hi_quality"]
    webp_method: int = task["webp_method"]

    doc = fitz.open(pdf_path)
    base_bytes = 0
    hi_bytes = 0
    count = 0

    try:
        for logical_page, pdf_idx, half in items:
            pg = doc[pdf_idx]
            trim_rect, _, _ = compute_trim_rect(pg, explicit_bleed_mm)
            if half == "left":
                clip = fitz.Rect(
                    trim_rect.x0,
                    trim_rect.y0,
                    trim_rect.x0 + trim_rect.width * 0.5,
                    trim_rect.y1,
                )
            elif half == "right":
                clip = fitz.Rect(
                    trim_rect.x0 + trim_rect.width * 0.5,
                    trim_rect.y0,
                    trim_rect.x1,
                    trim_rect.y1,
                )
            else:
                clip = trim_rect

            fname = f"p{logical_page:0{pad}d}.webp"

            if hi_dir is not None and hi_width_px > width_px:
                # Render once at hi-res and downsample via Lanczos for faster, crisper 3D textures.
                sc_hi = hi_width_px / clip.width
                pm = pg.get_pixmap(matrix=fitz.Matrix(sc_hi, sc_hi), clip=clip, alpha=False)
                im_hi = Image.frombytes("RGB", [pm.width, pm.height], pm.samples)
                out_hi = hi_dir / fname
                im_hi.save(out_hi, "WEBP", quality=hi_quality, method=webp_method)
                hi_bytes += out_hi.stat().st_size

                target_h = max(1, round(im_hi.height * (width_px / im_hi.width)))
                im_base = im_hi.resize((width_px, target_h), Image.Resampling.LANCZOS)
                out_base = base_dir / fname
                im_base.save(out_base, "WEBP", quality=quality, method=webp_method)
                base_bytes += out_base.stat().st_size
            else:
                sc = width_px / clip.width
                pm = pg.get_pixmap(matrix=fitz.Matrix(sc, sc), clip=clip, alpha=False)
                im_base = Image.frombytes("RGB", [pm.width, pm.height], pm.samples)
                out_base = base_dir / fname
                im_base.save(out_base, "WEBP", quality=quality, method=webp_method)
                base_bytes += out_base.stat().st_size

            count += 1
    finally:
        doc.close()

    return count, base_bytes, hi_bytes


def copy_or_convert_cover(src_arg: str | None, out_dir: Path, stem: str, quality: int) -> str | None:
    if not src_arg:
        return None
    src = Path(src_arg)
    if not src.exists():
        # Treat non-existent strings as already-relative or remote URLs.
        return src_arg
    dest = out_dir / f"{stem}.webp"
    if src.resolve() == dest.resolve():
        return dest.name
    if src.suffix.lower() == ".webp":
        shutil.copy2(src, dest)
        return dest.name
    with Image.open(src) as im:
        im.convert("RGB").save(dest, "WEBP", quality=quality, method=4)
    return dest.name


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Pre-render a book PDF into fast two-tier WebP pages + manifest.json for casebound."
    )
    ap.add_argument("pdf", help="Path to source book PDF.")
    ap.add_argument("--out", required=True, help="Output folder for manifest.json and WebP pages.")
    ap.add_argument(
        "--ranges",
        default=None,
        help='Comma-separated 1-based page ranges to export (e.g. "6-7,18-23,46-47"). Omitted pages are NOT written.',
    )
    ap.add_argument(
        "--full",
        action="store_true",
        help="Export every page 1..N (default when --ranges is omitted).",
    )
    ap.add_argument(
        "--bleed",
        type=float,
        default=None,
        help="Explicit bleed margin in mm on all four edges (default: auto-detect PDF TrimBox).",
    )
    ap.add_argument(
        "--layout",
        choices=("auto", "single", "spreads"),
        default="auto",
        help="Map 1 PDF page = 1 book page ('single'), split double-wide sheets ('spreads'), or 'auto'.",
    )
    ap.add_argument("--width", type=int, default=900, help="3D tier page width in px (default: 900).")
    ap.add_argument("--quality", type=int, default=82, help="3D tier WebP quality 1..100 (default: 82).")
    ap.add_argument(
        "--hi-width",
        type=int,
        default=1600,
        help="Hi-res flat zoom tier page width in px (default: 1600).",
    )
    ap.add_argument(
        "--hi-quality",
        type=int,
        default=86,
        help="Hi-res tier WebP quality 1..100 (default: 86).",
    )
    ap.add_argument("--no-hi", action="store_true", help="Skip the hi-res tier (single WebP size only).")
    ap.add_argument("--webp-method", type=int, default=4, choices=range(0, 7), help="WebP encoder effort 0..6 (default: 4).")
    ap.add_argument("--workers", type=int, default=min(8, os.cpu_count() or 4), help="Parallel worker processes.")

    # Book print & metadata options.
    ap.add_argument("--id", dest="book_id", default=None, help="Unique book identifier slug.")
    ap.add_argument("--title", default=None, help="Book title (defaults to PDF metadata or filename).")
    ap.add_argument("--subtitle", default=None, help="Optional subtitle.")
    ap.add_argument("--author", default=None, help="Author name (defaults to PDF metadata).")
    ap.add_argument("--binding", choices=BINDINGS, default="casebound", help="Binding type (default: casebound).")
    ap.add_argument("--spine-shape", choices=SPINE_SHAPES, default="flat")
    ap.add_argument("--paper", choices=PAPERS, default="coated-115")
    ap.add_argument("--spine-mm", type=float, default=None, help="Exact printer spine width override in mm.")
    ap.add_argument("--finish", choices=FINISHES, default="matte")
    ap.add_argument("--base-color", default=None, help="Cover board base hex color (e.g. #172C40).")
    ap.add_argument("--text-color", default=None, help="Fallback spine/cover ink hex color.")
    ap.add_argument("--accent-color", default=None, help="Accent hex color.")
    ap.add_argument("--cover-front", default=None, help="Front cover image path (copied/converted to WebP) or URL.")
    ap.add_argument("--cover-spine", default=None, help="Spine image path (copied/converted to WebP) or URL.")
    ap.add_argument("--cover-back", default=None, help="Back cover image path (copied/converted to WebP) or URL.")
    ap.add_argument("--redacted-style", choices=REDACTED_STYLES, default="editorial-card")
    ap.add_argument("--redacted-label", default=None, help="Custom label printed on omitted interleaf sheets.")
    ap.add_argument(
        "--range-meta",
        default=None,
        help="Optional JSON file containing labeled range objects ([{start, end, label, folio}]).",
    )
    ap.add_argument("--clean", action="store_true", help="Remove existing pages/ and hi/ folders before writing.")

    args = ap.parse_args(argv)
    if args.ranges and args.full:
        ap.error("Pass either --ranges or --full, not both.")

    pdf_path = Path(args.pdf).resolve()
    if not pdf_path.is_file():
        print(f"Error: PDF not found: {pdf_path}", file=sys.stderr)
        return 1

    t_start = time.perf_counter()
    doc = fitz.open(str(pdf_path))
    meta = doc.metadata or {}
    (
        slices,
        detected_layout,
        raw_w_mm,
        raw_h_mm,
        trim_w_mm,
        trim_h_mm,
        bleed_mm,
        crop_source,
    ) = build_slice_map(doc, args.layout, args.bleed)
    pdf_page_count = len(doc)
    doc.close()

    page_count = len(slices)
    pad = max(3, len(str(page_count)))

    title = args.title or (meta.get("title") or "").strip() or pdf_path.stem.replace("_", " ").strip()
    author = args.author or (meta.get("author") or "").strip() or None
    book_id = args.book_id or slugify(title)

    binding = args.binding

    mode = "ranges" if (args.ranges or args.range_meta) else "full"
    ranges_out: list[dict[str, Any]] | None = None
    target_pages: list[int]

    if args.range_meta:
        meta_path = Path(args.range_meta)
        loaded_meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(loaded_meta, list) or not loaded_meta:
            raise ValueError("--range-meta must be a non-empty JSON array.")
        ranges_out = []
        seen: set[int] = set()
        for entry in loaded_meta:
            s = max(1, min(page_count, int(entry["start"])))
            e = max(1, min(page_count, int(entry["end"])))
            if s > e:
                s, e = e, s
            obj: dict[str, Any] = {"start": s, "end": e}
            if entry.get("label"):
                obj["label"] = str(entry["label"])
            if entry.get("folio"):
                obj["folio"] = str(entry["folio"])
            ranges_out.append(obj)
            seen.update(range(s, e + 1))
        ranges_out.sort(key=lambda r: (r["start"], r["end"]))
        target_pages = sorted(seen)
    elif args.ranges:
        ranges_out = parse_ranges(args.ranges, page_count)
        seen = set()
        for r in ranges_out:
            seen.update(range(r["start"], r["end"] + 1))
        target_pages = sorted(seen)
    else:
        target_pages = list(range(1, page_count + 1))

    out_dir = Path(args.out).resolve()
    base_dir = out_dir / "pages"
    emit_hi = not args.no_hi and args.hi_width > args.width
    hi_dir = out_dir / "hi" if emit_hi else None

    if args.clean:
        if base_dir.exists():
            shutil.rmtree(base_dir)
        if (out_dir / "hi").exists():
            shutil.rmtree(out_dir / "hi")

    base_dir.mkdir(parents=True, exist_ok=True)
    if hi_dir is not None:
        hi_dir.mkdir(parents=True, exist_ok=True)

    print(
        f"Source: {pdf_path.name} ({pdf_page_count} PDF pp -> {page_count} logical pp, layout={detected_layout})\n"
        f"Trim:   {trim_w_mm:.2f} x {trim_h_mm:.2f} mm (raw {raw_w_mm:.2f} x {raw_h_mm:.2f} mm, "
        f"bleed={bleed_mm:.2f} mm via {crop_source})\n"
        f"Mode:   {mode} ({len(target_pages)} of {page_count} pages to render) | "
        f"3D={args.width}px q{args.quality}"
        + (f" | Hi-res={args.hi_width}px q{args.hi_quality}" if emit_hi else " | single tier"),
        flush=True,
    )

    items = [(p, slices[p - 1][0], slices[p - 1][1]) for p in target_pages]
    worker_count = max(1, min(args.workers, len(items)))
    chunk_size = max(1, (len(items) + worker_count - 1) // worker_count)
    chunks = [items[i : i + chunk_size] for i in range(0, len(items), chunk_size)]

    tasks = [
        {
            "pdf_path": str(pdf_path),
            "items": ch,
            "bleed_mm": args.bleed,
            "base_dir": str(base_dir),
            "hi_dir": str(hi_dir) if hi_dir is not None else None,
            "pad": pad,
            "width_px": args.width,
            "quality": args.quality,
            "hi_width_px": args.hi_width,
            "hi_quality": args.hi_quality,
            "webp_method": args.webp_method,
        }
        for ch in chunks
    ]

    done_count = 0
    total_base_bytes = 0
    total_hi_bytes = 0

    if worker_count == 1:
        c, bb, hb = _render_chunk(tasks[0])
        done_count += c
        total_base_bytes += bb
        total_hi_bytes += hb
    else:
        with ProcessPoolExecutor(max_workers=worker_count) as pool:
            futs = [pool.submit(_render_chunk, t) for t in tasks]
            for fut in as_completed(futs):
                c, bb, hb = fut.result()
                done_count += c
                total_base_bytes += bb
                total_hi_bytes += hb
                print(f"  rendered {done_count}/{len(items)} pages...", flush=True)

    cover_obj: dict[str, Any] = {"finish": args.finish}
    front_ref = copy_or_convert_cover(args.cover_front, out_dir, "cover-front", args.hi_quality)
    spine_ref = copy_or_convert_cover(args.cover_spine, out_dir, "cover-spine", args.hi_quality)
    back_ref = copy_or_convert_cover(args.cover_back, out_dir, "cover-back", args.hi_quality)
    if front_ref:
        cover_obj["front"] = front_ref
    if spine_ref:
        cover_obj["spine"] = spine_ref
    if back_ref:
        cover_obj["back"] = back_ref
    if args.base_color:
        cover_obj["baseColor"] = args.base_color
    if args.text_color:
        cover_obj["textColor"] = args.text_color
    if args.accent_color:
        cover_obj["accentColor"] = args.accent_color

    print_obj: dict[str, Any] = {
        "widthMm": trim_w_mm,
        "heightMm": trim_h_mm,
        "pageCount": page_count,
        "binding": binding,
        "spineShape": args.spine_shape,
        "paper": args.paper,
    }
    if args.spine_mm is not None:
        print_obj["spineMm"] = args.spine_mm
    if binding == "casebound":
        print_obj["headbands"] = True

    pages_obj: dict[str, Any] = {
        "mode": mode,
        "pageWidthPx": args.width,
        "redactedStyle": args.redacted_style,
        "foreEdgeMarkers": mode == "ranges",
    }
    if emit_hi:
        pages_obj["hiResWidthPx"] = args.hi_width
    if args.redacted_label:
        pages_obj["redactedLabel"] = args.redacted_label

    if mode == "full":
        pages_obj["pageUrlTemplate"] = f"pages/p{{page:{pad}}}.webp"
        if emit_hi:
            pages_obj["hiResPageUrlTemplate"] = f"hi/p{{page:{pad}}}.webp"
    else:
        pages_obj["ranges"] = ranges_out or []
        pages_obj["pageUrls"] = {str(p): f"pages/p{p:0{pad}d}.webp" for p in target_pages}
        if emit_hi:
            pages_obj["hiResPageUrls"] = {str(p): f"hi/p{p:0{pad}d}.webp" for p in target_pages}

    manifest: dict[str, Any] = {
        "version": 1,
        "id": book_id,
        "title": title,
    }
    if args.subtitle:
        manifest["subtitle"] = args.subtitle
    if author:
        manifest["author"] = author
    manifest["source"] = {
        "file": pdf_path.name,
        "pdfPageCount": pdf_page_count,
        "layout": detected_layout,
        "rawWidthMm": raw_w_mm,
        "rawHeightMm": raw_h_mm,
        "cropSource": crop_source,
        "bleedMm": bleed_mm,
        "exportedPageCount": len(target_pages),
    }
    manifest["print"] = print_obj
    manifest["cover"] = cover_obj
    manifest["pages"] = pages_obj

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    elapsed = time.perf_counter() - t_start
    total_mb = (total_base_bytes + total_hi_bytes) / 1e6
    print(
        f"Done in {elapsed:.1f}s -> {manifest_path}\n"
        f"  3D tier ({args.width}px):     {total_base_bytes / 1e6:.2f} MB "
        f"(avg {total_base_bytes / max(1, done_count) / 1024:.1f} KB/page)"
    )
    if emit_hi:
        print(
            f"  Hi-res tier ({args.hi_width}px): {total_hi_bytes / 1e6:.2f} MB "
            f"(avg {total_hi_bytes / max(1, done_count) / 1024:.1f} KB/page)"
        )
    print(f"  Combined total:        {total_mb:.2f} MB across {done_count} pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
