# Casebound

**A framework-agnostic 3D interactive book component built with vanilla Three.js and TypeScript.**

Real print and binding math, physically curved open spreads, full-book and gated-range preview modes, progressive 3D reading zoom, and light and dark themes.

**[Live Interactive Playground](https://agambon.github.io/casebound/)** | [Case Study](https://alexandergambon.com/work/casebound) | [Quick Start](#quick-start) | [Configuration Reference](#configuration-reference) | [Architecture](docs/ARCHITECTURE.md)

<a href="https://agambon.github.io/casebound/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo-dark.gif" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/demo.gif" />
    <img alt="Casebound 3D linen hardcover orbiting, opening to the 1883 Treasure Island map, riffling 160 pages to an illustrated spread, zooming to 135% to read, and closing" src="docs/assets/demo.gif" />
  </picture>
</a>

[![npm version](https://img.shields.io/npm/v/casebound.svg?color=1b2834)](https://www.npmjs.com/package/casebound)
[![License: MIT](https://img.shields.io/badge/license-MIT-1b2834.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6.svg)](tsconfig.json)
[![Three.js](https://img.shields.io/badge/Three.js-peer%20%3E%3D0.165-111111.svg)](package.json)

---

## Why Casebound

- **Real print and binding math.** Pass trim dimensions (`widthMm`, `heightMm`), `pageCount`, paper thickness (caliper), and binding construction (`casebound`, `paperback`, `layflat`, `saddle-stitch`), or override with an exact press `spineMm`. Cover overhang, board thickness, rounded vs. flat spines, cloth headbands, and gutter arch all derive from physical millimeters (`1 world unit = 100 mm`).
- **Curved spreads and wave page turns.** Open pages rest on two continuous arched paper-block halves whose heights shift continuously as you read (`progress` from `0` to `1`). Multi-page jumps turn exact individual sheets up to 6 leaves and switch to a capped riffle wave across up to 34 leaves for larger jumps.
- **Full-book and gated-range previews.** Expose every page (`mode: 'full'`) or preview curated spans (`mode: 'ranges'`) while keeping the full physical spine width intact. Omitted spans render as editorial placeholder cards, ghosted layouts, redacted bars, or skipped jumps, paired with subtle fore-edge ticks on the 3D paper block.
- **Live 3D reading zoom.** Clicking zoom or double-clicking an open spread lifts the live WebGL book out of its inline slot into a full-viewport reading spotlight, scaling smoothly from its inline position with `1x` to `3.2x` magnification, drag panning, and on-demand high-resolution page textures (`hiResPageUrlTemplate` or `renderPage`).
- **Framework-agnostic with clean subpath exports.** Drop in `<casebound-book>` from HTML, call `createBook()` in React, Vue, Svelte, Astro, or vanilla JS, load static CSS (`casebound/styles.css`) under strict CSP, or mount headless with your own controls. Core depends only on `three` and never pulls in `pdfjs-dist`.

---

## Quick Start

Choose the integration path that fits your site. Paths 1 and 2 work with ordinary cover and page images and need no build pipeline or PDF library.

### Path 1: Drop-in `<casebound-book>` Web Component (HTML)

**Cover-only 3D book (no manifest file needed):**

```html
<script type="module" src="https://esm.sh/casebound@0.1.0/element?deps=three@0.187.0"></script>

<casebound-book
  title="Treasure Island"
  author="Robert Louis Stevenson"
  front="/images/cover-front.webp"
  spine="/images/cover-spine.webp"
  back="/images/cover-back.webp"
  pages="184"
  width-mm="160"
  height-mm="232"
  binding="casebound"
  finish="cloth"
  theme="light"
></casebound-book>
```

**Full interactive book from a `manifest.json` (with optional attribute overrides):**

```html
<script type="module" src="https://esm.sh/casebound@0.1.0/element?deps=three@0.187.0"></script>

<casebound-book
  src="/books/treasure-island/manifest.json"
  binding="casebound"
  finish="cloth"
  theme="dark"
></casebound-book>
```

Listen for state changes or load failures using standard DOM events:

```js
const el = document.querySelector('casebound-book');
el.addEventListener('book-state', (e) => {
  console.log(e.detail.isOpen, e.detail.spread.folio);
});
el.addEventListener('book-error', (e) => {
  console.error('Failed to load book manifest:', e.detail);
});
```

### Path 2: JavaScript / TypeScript (`npm install`)

```bash
npm install casebound three
# TypeScript projects should also install Three.js type definitions:
npm install -D @types/three
```

**Using plain cover and page images:**

```ts
import { createBook } from 'casebound';

const book = createBook(document.getElementById('book')!, {
  title: 'Treasure Island',
  author: 'Robert Louis Stevenson',
  print: {
    widthMm: 160,
    heightMm: 232,
    pageCount: 184,
    binding: 'casebound',
    paper: 'cream-90',
  },
  cover: {
    front: '/books/treasure-island/cover-front.webp',
    spine: '/books/treasure-island/cover-spine.webp',
    back: '/books/treasure-island/cover-back.webp',
    finish: 'cloth',
  },
  pages: {
    mode: 'full',
    pageUrlTemplate: '/books/treasure-island/pages/p{page:3}.webp',
    hiResPageUrlTemplate: '/books/treasure-island/hi/p{page:3}.webp',
  },
  theme: { mode: 'light' },
});

// Imperative control
book.open(8);
book.next();
book.openLightbox();
book.dispose();
```

You can also pass `pages.spreads` (combined two-page spread images sliced automatically into left and right halves), `pages.pageUrls` (a sparse `{ [pageNumber]: url }` map for gated previews), or a custom async `pages.renderPage(page, width, height)` callback.

**Using a `manifest.json` file:**

```ts
import { createBook, loadBookManifest } from 'casebound';

const { config } = await loadBookManifest('/books/treasure-island/manifest.json', {
  theme: { mode: 'dark' },
});

const book = createBook(document.getElementById('book')!, config);
```

**Headless mode (bring your own controls):**

```ts
const book = createBook(el, {
  ...config,
  ui: { showToolbar: false, showScrubber: false, showJumps: false, showHint: false },
  onStateChange: (snap) => syncCustomControls(snap),
});
```

### Path 3: Optional Live PDF Streaming (`casebound/pdf`)

To preview a local or range-served PDF directly in the browser without pre-rendering static images, install the optional `pdfjs-dist` peer (`>=6.0.0`) and import from `casebound/pdf`:

```bash
npm install pdfjs-dist
```

```ts
// In Vite apps:
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
// In other ESM bundlers, use:
// const pdfWorkerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
import { createBook } from 'casebound';
import { createPdfPageSource } from 'casebound/pdf';

const pdf = await createPdfPageSource('/books/sample.pdf', {
  workerSrc: pdfWorkerUrl,
  bleedMm: 3, // optional press bleed crop
  onError: (page, err) => console.error(`PDF page ${page} failed:`, err),
});

const book = createBook(document.getElementById('book')!, {
  title: pdf.title ?? 'PDF Preview',
  print: {
    widthMm: pdf.widthMm,
    heightMm: pdf.heightMm,
    pageCount: pdf.pageCount,
    binding: 'casebound',
  },
  cover: { baseColor: '#142933', finish: 'cloth' },
  pages: { mode: 'full', renderPage: pdf.renderPage },
});

// When tearing down:
book.dispose();
await pdf.dispose();
```

Large PDFs stream on demand via `File.slice()` (for local `File`/`Blob` objects) or HTTP `Range` (`206 Partial Content`) requests for URLs.

### Path 4: Optional Static WebP Pipeline (for Production Sites)

For public websites and product pages, pre-rendering a print PDF into static two-tier WebP images and `manifest.json` keeps `pdfjs-dist` out of the browser (saving `~136 kB` gzipped parser JS plus `~1.27 MB` worker script) and gives instant page loads over any CDN.

The optional Python helpers in `scripts/` handle bleed cropping, two-tier WebP export (default `900 px` inline + `1600 px` reading zoom), manifest generation, and S3-compatible upload:

```bash
python scripts/prep_book.py ./book.pdf --out ./public/books/my-book --title "My Book"
```

See [docs/PUBLISHING_PIPELINE.md](docs/PUBLISHING_PIPELINE.md) for the complete asset export and CDN deployment workflow.

---

## Package Entry Points & Bundle Sizes

Measured from the production ESM build (`npm run build:lib`, decimal kB reported by Vite), excluding peer dependencies (`three`, optional `pdfjs-dist`):

| Import Path | Purpose | Raw | Gzip |
|---|---|---|---|
| `casebound` | Core library (`createBook`, `BookScene`, `loadBookManifest`, `resolveBookDimensions`, `createRangeResolver`, `CaseboundBookElement`) | 167.3 kB | 43.3 kB |
| `casebound/element` | Side-effect entry that auto-registers `<casebound-book>` (shares core chunk) | +0.2 kB | +0.2 kB |
| `casebound/pdf` | Optional `createPdfPageSource()` helper (dynamically imports `pdfjs-dist`) | 7.6 kB | 2.8 kB |
| `casebound/styles.css` | Standalone widget stylesheet for strict-CSP sites (`skipStyleInjection: true`) | 18.3 kB | 3.8 kB |

`casebound` bundles the widget CSS inline by default so single-import setups work without extra stylesheet configuration, and never imports `pdfjs-dist`.

---

## Configuration Reference

### Print Bindings & Paper Thickness Presets

| `print.binding` | Board Thickness | Overhang (X / Y) | Gutter Arch | Headbands | Default Spine | Default Paper |
|---|---|---|---|---|---|---|
| `casebound` | `2.5 mm` | `3.0 / 3.0 mm` | `0.28` | `true` | `flat` | `coated-115` |
| `paperback` | `0.32 mm` | `0.0 / 0.0 mm` | `0.38` | `false` | `flat` | `cream-90` |
| `layflat` | `2.8 mm` | `2.5 / 2.5 mm` | `0.04` | `true` | `flat` | `board-350` |
| `saddle-stitch` | `0.28 mm` | `0.0 / 0.0 mm` | `0.14` | `false` | `rounded` | `coated-130` |

| `print.paper` | Leaf Thickness (Caliper) | Stock Description | Pages / in |
|---|---|---|---|
| `coated-115` | `0.104 mm` | 115 gsm matte coated | 488 |
| `coated-130` | `0.116 mm` | 130 gsm silk coated | 438 |
| `coated-150` | `0.132 mm` | 150 gsm art coated | 385 |
| `uncoated-80` | `0.105 mm` | 80 gsm uncoated white | 484 |
| `uncoated-100` | `0.128 mm` | 100 gsm uncoated white | 397 |
| `cream-90` | `0.124 mm` | 90 gsm cream book wove | 410 |
| `board-350` | `0.440 mm` | 350 gsm layflat board | 115 |

Spine width is derived automatically from `pageCount`, paper thickness, binding allowances, and board thickness (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#2-physical-print-and-spine-math) for the exact formula). Pass `print.spineMm` to lock the exterior spine to a printer template measurement.

### `<casebound-book>` HTML Attributes

All attributes work standalone (for cover-only previews) or as overrides on `src="manifest.json"`:

| Attribute | Values / Type | Maps To |
|---|---|---|
| `src` | URL string | Manifest JSON loaded via `loadBookManifest()` |
| `title`, `subtitle`, `author` | string | Top-level book metadata and fallback cover/spine text |
| `front`, `spine`, `back`, `poster` | URL string | `cover.*` artwork and pre-WebGL static poster |
| `pages`, `width-mm`, `height-mm`, `spine-mm` | number | `print.pageCount`, `widthMm`, `heightMm`, `spineMm` |
| `binding` | `casebound` \| `paperback` \| `layflat` \| `saddle-stitch` | `print.binding` |
| `spine-shape` | `flat` \| `rounded` | `print.spineShape` |
| `paper` | Paper preset key (see table above) | `print.paper` |
| `finish` | `matte` \| `satin` \| `cloth` \| `gloss` | `cover.finish` |
| `base-color`, `text-color`, `accent-color` | CSS color | `cover.*` (and `theme.accentColor` for `accent-color`) |
| `mode` | `full` \| `ranges` | `pages.mode` |
| `redacted-style` | `editorial-card` \| `ghost-lines` \| `redacted-bars` \| `skip` | `pages.redactedStyle` |
| `redacted-label` | string | `pages.redactedLabel` |
| `theme` | `light` \| `dark` | `theme.mode` |
| `initial-view` | `hero` \| `front` \| `spine` \| `back` \| `top` \| `open` \| `reading` | `initialView` |
| `initial-page` | number (1-based) | `initialPage` |
| `min-height` | number (pixels) | `ui.minHeightPx` |
| `disable-zoom` | boolean attribute | `ui.enableLightbox = false` |
| `no-toolbar`, `no-scrubber`, `no-jumps`, `no-hint` | boolean attributes | Hide matching UI chrome |
| `wheel-zoom` | boolean attribute | `ui.enableWheelZoom = true` |
| `loading` | `lazy` \| `eager` | `ui.lazy` (defers WebGL boot until near viewport via `IntersectionObserver`) |
| `skip-style-injection` | boolean attribute | `ui.skipStyleInjection = true` |

You can also pass a full `BookConfig` declaratively inside a `<script type="application/json">` child or imperatively via `element.config = config` (if assigning from a separate script before the module loads, `await customElements.whenDefined('casebound-book')` is supported and pre-upgrade assignments are preserved automatically).

### `BookController` API & Keyboard Shortcuts

| Method | Description |
|---|---|
| `open(page?)` | Open the book to its first readable spread or a specific 1-based page. |
| `close(view?)` | Smoothly close the book and animate to `view` (default `'hero'`). |
| `flipCover()` | Smoothly orbit a closed book between its front 3/4 view and back cover. |
| `goToPage(page, { instant? })` | Turn or riffle to a specific 1-based page. |
| `next()` / `prev()` | Step to the adjacent spread (respecting `redactedStyle: 'skip'`). |
| `setView(preset)` | Animate the orbit camera to any named `CameraPreset`. |
| `openLightbox()` / `closeLightbox()` | Enter or exit full-viewport 3D reading zoom. |
| `updateConfig(config)` | Update specs, cover, ranges, theme, or UI in place without remounting. |
| `getState()` | Return the current immutable `BookStateSnapshot`. |
| `dispose()` | Release GPU geometries, textures, ResizeObserver, RAF loop, and DOM listeners. |

When the widget stage has focus: `Enter` or `Space` opens/closes the book, and `ArrowRight` / `ArrowLeft` turn spreads when open. When the page scrubber has focus: `ArrowLeft` / `ArrowRight`, `PageUp` / `PageDown`, `Home`, and `End` step or jump across spreads. In reading zoom: `+` / `-` / `0` adjust magnification, arrows turn spreads, and `Escape` exits zoom.

### Light & Dark Themes

Set `theme: { mode: 'dark' }` (or `theme="dark"` on `<casebound-book>`) to switch controls, docks, tooltips, and reading-zoom portals to dark tokens while softening the stage floor shadow so the book floats cleanly over dark surfaces. Interior sheets remain warm archival paper unless you explicitly override `theme.paperColor`.

Custom tokens can be overridden via `theme` properties (`accentColor`, `uiSurface`, `uiSurfaceCard`, `uiText`, `uiMuted`, `uiBorder`, `displayFont`, `serifFont`, `uiFont`), which apply to both the inline stage and the floating zoom portal. Default CSS variables (`--cb-accent`, `--cb-surface`, `--cb-surface-card`, `--cb-text`, `--cb-muted`, `--cb-border`) are declared inside zero-specificity `:where(.cb-root, .cb-zoom-portal)` blocks, so host stylesheets can override them directly on `.cb-root, .cb-zoom-portal`.

---

## Production Notes

- **Cross-origin images (CORS):** Cover and page images load with `crossOrigin = "anonymous"` for WebGL texture upload. If images are hosted on another domain or bucket, send `Access-Control-Allow-Origin` for your site origin (see [CORS setup](docs/PUBLISHING_PIPELINE.md#cors-policy-required-for-cross-origin-webgl-textures)).
- **Server-side rendering (SSR):** Importing `casebound` is safe in Node.js and SSR frameworks (Next.js, SvelteKit, Nuxt, Astro). Call `createBook()` in the browser once the mount element exists.
- **Strict Content Security Policy (CSP):** To avoid runtime `<style>` tag injection under `style-src 'self'`, load `casebound/styles.css` statically and pass `ui: { skipStyleInjection: true }` (or `skip-style-injection` on `<casebound-book>`).
- **Multiple books on one page:** Each live 3D book allocates one WebGL context. On catalog grids with multiple books, set `loading="lazy"` on `<casebound-book>` (or `ui: { lazy: true }` in `createBook()`) so off-screen books render their static cover poster until scrolled near the viewport.
- **CDN embeds:** Pin explicit `casebound` and `three` versions in CDN script URLs and update them deliberately when upgrading.

---

## Local Development & Interactive Playground

The repository ships with a standalone Vite playground featuring an unabridged, 184-page public-domain edition of Robert Louis Stevenson's *Treasure Island* (1883) illustrated with fourteen 1911 N. C. Wyeth oil paintings and the 1883 chart, alongside a gated-range preview preset, a procedural paperback cover preset, local PDF drop support, light/dark stage toggling, and copy-ready HTML/JS/JSON embed snippets.

```bash
npm install
npm run dev        # Launches playground on http://localhost:8795
```

Verification and build scripts:

```bash
npm run check         # TypeScript typecheck + ESLint + Vitest unit tests
npm run format:check  # Prettier formatting check
npm run build         # Builds dist/ (library + .d.ts + CSS) and dist-demo/ (playground)
```

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): Module map, print math, curved-sheet deformation, recycled leaf pool, LRU texture cache, and reading-zoom portal design.
- [docs/PUBLISHING_PIPELINE.md](docs/PUBLISHING_PIPELINE.md): Optional Python scripts to convert print PDFs into static two-tier WebP manifests and upload to S3/R2 storage.
- [CHANGELOG.md](CHANGELOG.md): Release notes.
- [CONTRIBUTING.md](CONTRIBUTING.md): Development workflow and pull request guidelines.
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): Public-domain specimen plate attribution and self-hosted font licenses.
- [SECURITY.md](SECURITY.md): Security policy and vulnerability reporting.

---

## License

Built by [Alexander Gambon](https://alexandergambon.com). MIT License. Copyright (c) 2026 Fort Whimsy LLC. See [LICENSE](LICENSE).
