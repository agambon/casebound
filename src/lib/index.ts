export { createBook } from './book-widget.js';
export { BookScene } from './book-scene.js';
export { CaseboundBookElement, registerCaseboundElement } from './element.js';
export {
  resolveBookDimensions,
  PAPER_CALIPER_MM,
  WORLD_PER_MM,
  formatMmAndInches,
} from './binding.js';
export {
  createRangeResolver,
  parsePageRanges,
  formatPageRanges,
  hasFullPageSource,
  type RangeResolver,
  type NormalizedRange,
} from './ranges.js';
export { PageTextureCache, createRedactedPageCanvas } from './page-textures.js';
export {
  loadBookManifest,
  resolveManifestToConfig,
  type BookManifest,
  type BookManifestPages,
  type BookManifestSourceMeta,
  type BookManifestOverrides,
} from './manifest.js';
export type {
  BindingType,
  SpineShape,
  CoverFinish,
  PaperPreset,
  ContentMode,
  RedactedStyle,
  CameraPreset,
  ThemeMode,
  SpreadAsset,
  PageRange,
  CoverConfig,
  PrintSpec,
  PageRenderFn,
  PagesConfig,
  JumpPreset,
  BookTheme,
  BookUiOptions,
  BookConfig,
  ResolvedDimensions,
  SpreadSlot,
  BookStateSnapshot,
  BookController,
} from './types.js';
