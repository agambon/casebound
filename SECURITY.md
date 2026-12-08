# Security Policy

## Scope and Trust Model

- **Runtime library (`casebound`):** Runs entirely client-side in the browser. It makes no telemetry requests and only fetches URLs explicitly configured by the host application (manifest JSON, cover images, page images, or range-streamed PDFs).
- **Strict Content Security Policy (CSP):** Import `casebound/styles.css` and set `ui: { skipStyleInjection: true }` to run under `style-src 'self'` without `'unsafe-inline'`. Allow your asset origin in `connect-src` (for `manifest.json` or PDF range requests) and `img-src` (for page and cover images).
- **Gated previews (`mode: 'ranges'`):** Client-side `ranges` configuration hides pages in the UI only. For genuine content protection, run `scripts/prep_book.py --ranges ...` so omitted pages are never rendered to disk or uploaded to public storage.
- **Optional R2/S3 uploader (`scripts/publish_book.py`):** Loads credentials from a local gitignored `.env` file or process environment variables, uploads only allowlisted image and JSON extensions (`.webp`, `.json`, `.png`, `.jpg`, `.jpeg`, `.avif`), and never prints secret keys to stdout or stderr.

## Reporting a Vulnerability

If you discover a security issue (such as unsafe HTML handling, path traversal in the prep/publish scripts, or CSP bypasses), please avoid opening a public issue first. Use GitHub's private vulnerability reporting on the repository's **Security** tab, or contact the maintainer via the repository profile. Include reproduction steps and affected versions.
