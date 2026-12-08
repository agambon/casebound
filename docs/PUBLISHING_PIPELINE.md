# Optional PDF-to-WebP Publishing Pipeline

`casebound` works out of the box with ordinary PNG, JPEG, or WebP images and requires neither Python nor cloud storage. This optional pipeline is for authors, publishers, and teams who want to turn a print PDF into a fast, two-tier static WebP pack (`manifest.json` + `pages/` + `hi/`) hosted on any static server, AWS S3, or Cloudflare R2.

## 1. Pipeline Overview

```text
Source print PDF (stays local; never uploaded or committed)
        |
        v  python scripts/prep_book.py  (PyMuPDF + Pillow, parallel across CPU cores)
.local-books/<slug>/
  ├── manifest.json                     (~1 KB metadata: pageCount, trim mm, spine, URLs)
  ├── cover-front.webp                  (front cover artwork)
  ├── cover-spine.webp                  (optional spine artwork)
  ├── cover-back.webp                   (optional back cover artwork)
  ├── pages/p001.webp .. pNNN.webp      (default 900 px, q82: fast 3D flipping)
  └── hi/p001.webp    .. pNNN.webp      (default 1600 px, q86: reading zoom tier)
        |
        v  Host anywhere (static site public/, Netlify, Vercel, S3, or Cloudflare R2)
        |  (Optional: python scripts/publish_book.py for incremental R2/S3 sync)
        |
        v  loadBookManifest(url)  or  <casebound-book src="...">
Any static website (zero pdf.js shipped to production visitors)
```

### Why Pre-Render WebPs Instead of Streaming Raw PDFs

- Visitors download only cover artwork until they open the book, then small `~75 to 110 KB` pages while flipping in 3D, and higher-resolution `hi/` pages only when entering reading zoom.
- Production pages skip `pdfjs-dist` entirely (saving `~136 kB` gzipped parser JS plus `~1.27 MB` worker script and mobile decoding RAM).
- Native browser WebP decoding completes in a few milliseconds per page.
- With `--ranges`, omitted pages are never rendered to disk or uploaded, providing genuine redaction rather than a UI-only gate.
- Direct client-side PDF streaming remains available on `casebound/pdf` (`createPdfPageSource`) for local proofing and user-upload tools.

## 2. Prerequisites

- **Python** `3.11+`
- Install script dependencies:

```bash
python -m pip install -r scripts/requirements.txt
```

Packages used:
- `pymupdf` (`fitz`): PDF rendering and automatic `TrimBox` bleed detection.
- `pillow` (`PIL`): Lanczos downsampling and WebP encoding.
- `boto3`: S3-compatible parallel incremental uploader (needed only if using `scripts/publish_book.py`).

## 3. Generating a Static Book Pack (`scripts/prep_book.py`)

### Full Book Export

```bash
python scripts/prep_book.py path/to/interior.pdf \
  --out ./public/books/my-book \
  --full \
  --binding casebound \
  --paper coated-115 \
  --cover-front path/to/cover-front.png \
  --cover-spine path/to/cover-spine.png \
  --cover-back path/to/cover-back.png \
  --clean
```

### Gated Sample Preview (True Redaction)

Only pages listed in `--ranges` (or `--range-meta`) are rendered to disk. Full book `pageCount` and physical spine width remain intact in `manifest.json`.

```bash
python scripts/prep_book.py path/to/interior.pdf \
  --out ./public/books/my-book-preview \
  --ranges "6-7,18-23,46-47" \
  --binding casebound \
  --paper coated-115 \
  --spine-mm 28.4 \
  --clean
```

For labeled ranges and printed folios, pass `--range-meta ranges.json`:

```json
[
  { "start": 6, "end": 7, "label": "Table of Contents", "folio": "pp. vi to vii" },
  { "start": 46, "end": 47, "label": "Chapter One", "folio": "pp. 38 to 39" }
]
```

> **Security note:** If omitted pages must remain private, publish only the `--ranges` output directory under its own public URL or slug so unpublished pages never exist on the CDN.

### `scripts/prep_book.py` CLI Reference

| Flag | Default | Description |
|---|---|---|
| `pdf` (positional) | required | Path to source PDF file. |
| `--out <dir>` | required | Output folder for `manifest.json`, covers, `pages/`, and `hi/`. |
| `--full` | default if no ranges | Export every logical page `1..N` using URL templates in `manifest.json`. |
| `--ranges <spec>` | none | Comma-separated 1-based ranges (for example `"6-7,18-23,46-47"`). |
| `--range-meta <file>` | none | JSON array of `{ start, end, label?, folio? }` objects (implies `ranges` mode). |
| `--bleed <mm>` | auto (`TrimBox`) | Explicit press bleed cropped from all four edges. Defaults to PDF `TrimBox` when inset from `MediaBox`, else `0 mm`. |
| `--layout` | `auto` | `single` (1 PDF page = 1 book page), `spreads` (split double-wide sheets), or `auto` (inspects PDFs with `<= 64` raw pages). |
| `--width <px>` | `900` | Single-page pixel width for the 3D tier (`pages/pNNN.webp`). |
| `--quality <1..100>` | `82` | WebP quality for the 3D tier. |
| `--hi-width <px>` | `1600` | Single-page pixel width for the reading zoom tier (`hi/pNNN.webp`). |
| `--hi-quality <1..100>` | `86` | WebP quality for the hi-res tier. |
| `--no-hi` | off | Emit only the `pages/` tier (halves file count and storage). |
| `--webp-method <0..6>` | `4` | WebP encoder effort (`6` is smaller and slightly slower). |
| `--workers <n>` | `min(8, cpu_count)` | Parallel worker processes. |
| `--id`, `--title`, `--subtitle`, `--author` | PDF metadata / filename | Display metadata written into `manifest.json`. |
| `--binding` | `casebound` | `casebound`, `paperback`, `layflat`, or `saddle-stitch`. |
| `--spine-shape` | `flat` | `flat` or `rounded`. |
| `--paper` | `coated-115` | `coated-115`, `coated-130`, `coated-150`, `uncoated-80`, `uncoated-100`, `cream-90`, or `board-350`. |
| `--spine-mm <float>` | calculated | Exact printer template exterior spine width override in mm. |
| `--finish` | `matte` | `matte`, `satin`, `cloth`, or `gloss`. |
| `--base-color`, `--text-color`, `--accent-color` | defaults | Hex colors for cover board wrap edges and fallback typography. |
| `--cover-front`, `--cover-spine`, `--cover-back` | none | Local image paths (copied or converted to WebP inside `--out`) or external URLs. |
| `--redacted-style` | `editorial-card` | `editorial-card`, `ghost-lines`, `redacted-bars`, or `skip`. |
| `--redacted-label <str>` | `"Omitted from preview"` | Heading text painted on omitted interleaf sheets. |
| `--clean` | off | Remove existing `pages/` and `hi/` folders inside `--out` before writing. |

## 4. Hosting on Cloudflare R2 or S3 (`scripts/publish_book.py`)

If you host large books on a separate CDN bucket instead of your site's `public/` directory, configure:

### CORS Policy (Required for Cross-Origin WebGL Textures)

Three.js loads cross-origin cover and page images with `crossOrigin = 'anonymous'`. Without `GET` and `HEAD` CORS headers matching your site's exact origin, WebGL cannot upload the textures.

Example Cloudflare R2 CORS JSON (top-level array):

```json
[
  {
    "AllowedOrigins": [
      "https://your-site.example",
      "http://localhost:8795"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 86400
  }
]
```

Use `"AllowedOrigins": ["*"]` if you want unrestricted public read-only embeds.

### Credentials (`.env`)

Copy `.env.example` to `.env` (gitignored) and populate a bucket-scoped `Object Read & Write` API token:

| Variable | Purpose | Example |
|---|---|---|
| `R2_BUCKET` | Target bucket name | `my-book-assets` |
| `R2_ENDPOINT` | S3 API endpoint (without trailing `/<bucket>`) | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `R2_ACCESS_KEY_ID` | Scoped token Access Key ID | *(secret)* |
| `R2_SECRET_ACCESS_KEY` | Scoped token Secret Access Key | *(secret)* |
| `R2_PUBLIC_URL` | Public CDN base URL for verification and embed output | `https://cdn.example.com` |
| `R2_VERIFY_ORIGIN` | Optional default `Origin` header sent during CORS checks | `https://your-site.example` |

### Running `publish_book.py`

Preview the upload diff first (read-only):

```bash
python scripts/publish_book.py --dir .local-books/my-book --slug my-book --dry-run
```

Upload changed files in parallel (`24` threads), skip unchanged files via MD5/ETag comparison, upload `manifest.json` last, and verify live HTTPS + CORS:

```bash
python scripts/publish_book.py --dir .local-books/my-book --slug my-book --verify-origin https://your-site.example
```

Or render from a PDF and upload in one command:

```bash
python scripts/publish_book.py path/to/interior.pdf \
  --slug my-book \
  --binding casebound \
  --paper coated-115 \
  --cover-front path/to/cover-front.png
```

### `scripts/publish_book.py` CLI Reference

| Flag | Default | Description |
|---|---|---|
| `pdf` (positional) | optional | Source PDF rendered via `prep_book.py` into `.local-books/<slug>` before uploading (extra flags forward to `prep_book.py`). |
| `--dir <folder>` | optional | Existing prepared directory containing `manifest.json` (mutually exclusive with `pdf`). |
| `--slug <path>` | required | Key prefix inside the bucket (for example `my-book` or `my-book/v2`). |
| `--env-file <path>` | `<repo>/.env` | Path to gitignored `.env` file. Process environment variables override `.env`. |
| `--workers <n>` | `24` | Parallel upload threads (`1..48`). |
| `--immutable` | off | Sets `Cache-Control: public, max-age=31536000, immutable` on images (for versioned slugs). Default is `max-age=604800` (7 days). |
| `--force` | off | Re-upload all files even when remote `ETag` matches local MD5. |
| `--delete-stale` | off | Delete remote objects under `<slug>/` absent locally. |
| `--dry-run` | off | Read-only plan: validates auth, lists remote prefix, prints counts, writes nothing. |
| `--no-verify` | off | Skip post-upload HTTPS and CORS checks. |
| `--verify-origin <url>` | `R2_VERIFY_ORIGIN` or none | `Origin` header sent during CORS verification. |

## 5. `manifest.json` (Version 1 Schema)

Full-book manifests stay under `1 KB` by using zero-padded URL templates:

```json
{
  "version": 1,
  "id": "kunstformen-specimen",
  "title": "Kunstformen der Natur",
  "subtitle": "Selected Studies in Natural Symmetry",
  "author": "Ernst Haeckel",
  "source": {
    "file": "kunstformen_specimen_24pp.pdf",
    "pdfPageCount": 24,
    "layout": "single",
    "rawWidthMm": 180.26,
    "rawHeightMm": 240.28,
    "cropSource": "mediabox",
    "bleedMm": 0.0,
    "exportedPageCount": 24
  },
  "print": {
    "widthMm": 180.26,
    "heightMm": 240.28,
    "pageCount": 24,
    "binding": "casebound",
    "spineShape": "flat",
    "paper": "coated-130",
    "headbands": true
  },
  "cover": {
    "finish": "cloth",
    "front": "cover-front.webp",
    "spine": "cover-spine.webp",
    "back": "cover-back.webp",
    "baseColor": "#142933",
    "textColor": "#FAF6EC",
    "accentColor": "#C86D4B"
  },
  "pages": {
    "mode": "full",
    "pageWidthPx": 820,
    "hiResWidthPx": 1440,
    "redactedStyle": "editorial-card",
    "foreEdgeMarkers": false,
    "pageUrlTemplate": "pages/p{page:3}.webp",
    "hiResPageUrlTemplate": "hi/p{page:3}.webp"
  }
}
```

In `ranges` mode, `pageUrlTemplate` and `hiResPageUrlTemplate` are replaced with explicit `ranges`, `pageUrls`, and `hiResPageUrls`. `loadBookManifest()` resolves all relative paths against the fetched `manifest.json` URL automatically.

## 6. Troubleshooting

- **Black cover/pages or CORS errors in the browser console:** Confirm the bucket CORS policy allows `GET` and `HEAD` for your exact site origin (including scheme and port) and that your site's `Content-Security-Policy` allows your CDN origin in both `connect-src` and `img-src`.
- **R2 checksum errors on newer `botocore`:** `publish_book.py` configures `request_checksum_calculation="when_required"` and `response_checksum_validation="when_required"` for compatibility with `botocore >= 1.36`.
- **Updated page still displays cached image:** Either purge the changed URL at your CDN, or deploy to a versioned slug (`--slug my-book/v2 --immutable`) for instant rollouts and clean rollbacks.
- **Slow initial boot on large direct-URL PDFs:** Non-linearized PDFs require `pdf.js` to walk page tables over HTTP Range requests. Pre-render to WebP for public sites, or linearize the PDF first (for example `qpdf --linearize`) when streaming PDFs directly.
