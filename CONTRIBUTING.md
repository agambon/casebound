# Contributing to casebound

Contributions, bug reports, and documentation improvements are welcome.

## Local Setup

Requirements:

- Node.js `20.19+` or `22+` (`.nvmrc` pins `22`)
- Optional for the PDF-to-WebP scripts: Python `3.11+` and `python -m pip install -r scripts/requirements.txt`

Install dependencies and launch the interactive playground:

```bash
npm install
npm run dev
```

The Vite playground opens at `http://localhost:8795`.

## Verification Commands

Run the full check suite before opening a pull request:

```bash
npm run check         # TypeScript typecheck + ESLint + Vitest
npm run format:check  # Prettier formatting check
npm run build         # Library bundles + TypeScript declarations + demo app
```

If you edit the optional Python scripts, also verify syntax:

```bash
python -m py_compile scripts/prep_book.py scripts/publish_book.py
```

## Engineering Guidelines

- **Keep core isolated from optional peers:** Never import `pdfjs-dist` from `src/lib/index.ts` or any file bundled into `dist/casebound.es.js`. PDF streaming belongs strictly under `src/lib/pdf-source.ts` (`casebound/pdf`).
- **One canonical stylesheet:** Edit widget styles in `src/lib/styles.css` only. The build both inlines it for zero-config installs and emits `dist/casebound.css` for strict-CSP hosts.
- **Preserve render-on-demand:** Do not leave continuous `requestAnimationFrame` loops running while the book is idle.
- **Honest physical dimensions:** Page count and trim geometry derive from the supplied manifest, PDF, or `PrintSpec`. Avoid synthetic page-count fillers.
- **Present-tense comments:** Explain invariants, ordering requirements, and browser or WebGL quirks concisely in the present tense. Keep historical commentary in commit messages, not source comments.
- **Visual checks:** When changing 3D geometry, shading, layout, or controls, inspect both desktop (`1440px`) and mobile (`390px`) viewports in light and dark stage themes, plus reading zoom and reduced motion.
