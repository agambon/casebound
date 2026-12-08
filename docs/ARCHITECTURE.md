# Architecture

This guide explains how `casebound` is structured internally, why each boundary exists, and how physical print specifications turn into a real-time Three.js book without a persistent idle animation loop.

## 1. Module Map and Package Subpaths

`src/lib/` separates pure calculations, GPU geometry/textures, Three.js scene orchestration, DOM chrome, and optional integrations into focused modules:

| Module | Responsibility |
|---|---|
| `src/lib/types.ts` | Public TypeScript contracts (`BookConfig`, `PrintSpec`, `PagesConfig`, `BookController`, `BookStateSnapshot`). |
| `src/lib/binding.ts` | Millimeter-to-world conversion (`WORLD_PER_MM = 0.01`), binding profiles, paper caliper table, spine calculation. |
| `src/lib/ranges.ts` | Range string parser/formatter, full-vs-gated resolver, spread pairing (`leftPage`, `rightPage`), and gap metadata. |
| `src/lib/scene-math.ts` | Pure orbit framing (`computePresetOrbit`, `computeZoomReadingOrbit`), pan clamping, angle wrapping, damping, and leaf-wave scaling. |
| `src/lib/page-geometry.ts` | Procedural Three.js geometries (curved half-blocks, resting spreads, turning sheet pairs, flat/rounded spines, contact shadow, studio PMREM environment). |
| `src/lib/procedural-textures.ts` | Canvas generators for cover micro-grain roughness/bump maps, fore-edge leaf striping and range ticks, generated spine/cover typography, endpapers, and omitted interleaf sheets. |
| `src/lib/page-textures.ts` | Pin-guarded LRU GPU texture cache (`PageTextureCache`), image/spread slicing, and uncached hi-res zoom texture loading. |
| `src/lib/book-assembly.ts` | Constructs the physical book mesh rig (twin-hinge boards, flat/rounded spine, headbands, half-blocks, curved resting sheets, hi-res crossfade overlays, and the 14-sheet turning pool) with deterministic GPU disposal. |
| `src/lib/hi-res-overlay.ts` | Manages async hi-res texture loading, smooth reading-zoom crossfading, and deferred GPU disposal while textures stay pinned by active page turns. |
| `src/lib/flip-wave.ts` | Orchestrates single-leaf turns and staggered multi-leaf riffle waves over the 14-sheet pool, sampling intermediate spreads in travel order and throttling shadows during dense waves. |
| `src/lib/scene-input.ts` | Binds pointer orbit drag, two-finger pinch zoom, wheel zoom, magnified spread panning, raycast edge/cover taps, double-click zoom, and WebGL context loss/restore listeners. |
| `src/lib/book-scene.ts` | Coordinates Three.js renderer setup, three-point studio lighting, twin-hinge kinematics, camera orbit/zoom framing, render-on-demand scheduling, and the scene API. |
| `src/lib/styles.css` | Canonical widget stylesheet with light and dark theme tokens (`[data-cb-theme="dark"]`). Inlined via `?inline` for single-import setup and copied to `dist/casebound.css` for strict CSP. |
| `src/lib/icons.ts` | Inline 24x24 SVG stroke icons for the floating bubble rail and dock. |
| `src/lib/book-dock.ts` | Floating bottom navigation dock with previous/next arrows, proportional range-aware pointer/keyboard scrubber, folio readout, reading-zoom magnification buttons, and highlight jump pills. |
| `src/lib/zoom-portal.ts` | Full-viewport reading-zoom dialog portal attached to `document.body`, reparenting the live WebGL stage and dock with smooth scale/position transitions back to their inline seat. |
| `src/lib/book-widget.ts` | High-level `createBook()` controller assembling the stage, action rail, `book-dock`, `zoom-portal`, lazy `IntersectionObserver` boot, WebGL poster fallback, and keyboard shortcuts. |
| `src/lib/manifest.ts` | `loadBookManifest()` and `resolveManifestToConfig()` for version 1 static manifests. |
| `src/lib/element.ts` + `element-entry.ts` | Native `<casebound-book>` Custom Element with declarative HTML attribute parsing and override merging. |
| `src/lib/pdf-source.ts` | Optional lazy `pdfjs-dist` range-streaming adapter (`File.slice()` and HTTP `206 Partial Content`), exported strictly on `casebound/pdf`. |

### Why Four Subpath Exports Exist

- `casebound` imports only `three`. Keeping `pdf-source.ts` out of the main barrel guarantees Vite, Astro, Rollup, Next.js, and Webpack users never hit missing-module errors when `pdfjs-dist` is not installed.
- `casebound/element` registers `<casebound-book>` immediately on import so plain HTML and CMS embeds work with one `<script type="module">` tag.
- `casebound/pdf` isolates the optional `pdfjs-dist` peer dependency.
- `casebound/styles.css` lets strict-CSP pages (`style-src 'self'`) load styles statically with `ui: { skipStyleInjection: true }`.

## 2. Physical Print and Spine Math

All physical measurements enter in millimeters and scale by `WORLD_PER_MM = 0.01` (`1 Three.js world unit = 100 mm`). Keeping typical books around `1.5 to 3.0` world units keeps perspective camera near/far planes and directional shadow frustums numerically well-conditioned.

When `print.spineMm` is omitted, `resolveBookDimensions()` computes:

1. `leafCount = ceilEven(max(4, round(pageCount))) / 2`
2. `blockThicknessMm = clamp(leafCount * paperCaliperMm + spineAllowanceMm, 1.0, 110)`
3. `spineMm = blockThicknessMm + boardThicknessMm * 2`

`spineAllowanceMm` is a per-binding allowance for glue, endpapers, and lining (`1.1 mm` casebound, `0.35 mm` paperback, `1.4 mm` layflat, `0.1 mm` saddle-stitch). Saddle-stitch spines cap at `9.5 mm`.

When a printer provides an exact case template value (for example `spineMm: 38.568`), `blockThicknessMm` solves backward as `max(1.0, spineMm - boardThicknessMm * 2)` so cover overhang, spine wrap, and text block stay geometrically exact.

Gutter arch amplitude scales subtly with `blockThicknessMm` (`thicknessFactor = clamp(0.45 + blockThicknessMm / 42, 0.45, 1.25)`) so thin booklets open flatter while thick casebound volumes show a natural central gutter rise.

## 3. Twin-Hinge Kinematics and Curved Half-Blocks

An open book is assembled around a spine center with independent front and back cover pivots plus two dynamic half-blocks (left and right paper stacks):

- As `progress` moves from `0` (front of book) to `1` (back of book), left and right stack heights redistribute continuously while total text-block thickness stays constant.
- Each half-block top cap curves smoothly to match the active resting page arch (`updateHalfBlockGeometry` + `updateRestingPageGeometry`) so there is no gap or z-fighting between the resting spread and the paper block underneath.
- Fore-edge striping (`createPageEdgeTexture`) maps page progress across the stack and, in `'ranges'` mode with `foreEdgeMarkers: true`, paints accent ticks scaled so even a single 2-page spread stays visible on a 600-page volume.

## 4. Recycled 14-Sheet Flip-Wave Pool

Allocating a separate mesh per page does not scale to 600+ page volumes. Instead, `BookScene` pre-allocates a fixed pool of **`POOL_SIZE = 14`** turning sheet pairs (front and back faces per leaf, each sharing `32 x 6` grid topology deformed in place on the CPU during turns):

- Short jumps (`1` to `6` physical leaves) animate an exact 1:1 count of turning sheets (`EXACT_LEAF_LIMIT = 6`).
- Longer jumps scale smoothly via `round(6 + sqrt(n - 6) * 1.62)` capped at `MAX_RIFFLE_LEAVES = 34`, recycling slots from the 14-sheet pool as earlier leaves land.
- During dense riffles, only a bounded subset of airborne leaves casts dynamic shadows to avoid muddy over-darkening on the resting stack.
- Rapid chained flips settle the active wave's destination textures cleanly before launching the next wave.

## 5. Pin-Guarded LRU GPU Texture Cache

`PageTextureCache` holds at most `maxCachedTextures` (default `14`, minimum `6`) interior `THREE.Texture` instances at a time:

- Before evicting the least-recently-used texture, `store()` consults `isPinned(tex)` supplied by `BookScene`, which checks the resting left/right spreads, hi-res overlays, and every airborne leaf slot.
- Evicted textures call `.dispose()` immediately so GPU memory remains flat even when scrubbing across 1,000 pages.
- High-resolution zoom textures (`loadHiResPageTexture`) stay outside the base LRU cache, crossfade onto the resting spread once decoded, and are retired lazily only after any turn using them completes.

## 6. Render-on-Demand Loop

`BookScene` runs **no persistent animation loop**. `requestRender()` schedules a `requestAnimationFrame` tick whenever pointer input, damped springs (open angle, orbit angles, tilt, zoom blend, hi-res crossfade), or active flip waves have remaining delta above convergence epsilon. Once every spring settles, the loop exits and GPU usage drops to `0%`.

When `prefers-reduced-motion: reduce` is active, damped springs snap rapidly (`lambda = 80`) and page flips transition cleanly without long multi-sheet animations.

## 7. Full-Viewport 3D Reading Zoom (FLIP Transition)

Rather than swapping the 3D book for a separate 2D image lightbox, `zoom-portal.ts` (coordinated by `book-widget.ts`) elevates the live WebGL stage itself into a full-viewport portal using a First-Last-Invert-Play (FLIP) transform:

1. `BookScene.getOpenSpreadScreenRect()` projects the active open spread's 3D vertices into viewport CSS pixels before moving the stage into the portal.
2. After reparenting the stage and shared highlights dock into `.cb-zoom-portal`, the widget computes the exact scale and translation delta from the old screen rect to the new zoomed screen rect, then eases cleanly to identity (`FLIP`).
3. Inside reading zoom, the camera settles straight-on, gutter arch relaxes for legibility, shadows soften, wheel/pinch zoom (`1x` to `3.2x`) and pan unlock, and `PageTextureCache.loadHiResPageTexture()` streams higher-resolution page textures directly onto the resting 3D pages.
4. Exiting zoom plays the inverse glide back to the book's exact inline seat on the host page.

## 8. WebGL Fallback and Strict CSP

- If `webgl2` and `webgl` context creation both fail (or on initial boot before the first frame renders), `.cb-poster` displays the configured `cover.poster` (or `cover.front`) cleanly while keeping `BookController` methods and `onStateChange` snapshots functional.
- Passing `ui: { skipStyleInjection: true }` and loading `casebound/styles.css` avoids runtime `<style>` tag creation entirely, compatible with `Content-Security-Policy: style-src 'self'`.
