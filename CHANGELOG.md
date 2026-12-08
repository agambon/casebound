# Changelog

All notable changes to `casebound` are recorded here.

## 0.1.0 (2026-12-08)

Initial open-source release.

- Core Three.js PBR physical book component (`createBook`, `BookScene`) with real millimeter print and binding math (`casebound`, `paperback`, `layflat`, `saddle-stitch`), seven paper stock caliper presets, custom spine overrides, flat and rounded spines, headbands, and four cover finishes (`matte`, `satin`, `cloth`, `gloss`).
- Honest `full` and `ranges` content modes with four omitted-range treatments (`editorial-card`, `ghost-lines`, `redacted-bars`, `skip`) and optional fore-edge range markers on the 3D paper block.
- Recycled 14-sheet turning mesh pool (1:1 turns up to 6 leaves, proportional riffle up to 34 leaves) backed by a pin-guarded LRU GPU texture cache and render-on-demand loop (`0%` idle GPU).
- Floating action bubbles, unified highlights and scrubber dock, full-viewport FLIP 3D reading zoom (`1x` to `3.2x` pan/pinch/wheel) with high-resolution texture crossfade, optional `IntersectionObserver` lazy WebGL boot (`ui.lazy` / `loading="lazy"`), light and dark theme polarity, and `prefers-reduced-motion` support.
- Modular subpath exports: `casebound` (core, `three` peer only), `casebound/element` (declarative `<casebound-book>` Web Component), `casebound/pdf` (optional `pdfjs-dist` range streaming), and `casebound/styles.css` (standalone stylesheet for strict CSP hosts).
- Optional Python asset pipeline (`scripts/prep_book.py`, `scripts/publish_book.py`) for converting print PDFs into two-tier WebP packs, `manifest.json`, and S3/R2 static buckets.
