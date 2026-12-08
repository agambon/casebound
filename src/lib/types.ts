export type BindingType = 'casebound' | 'paperback' | 'saddle-stitch' | 'layflat';

export type SpineShape = 'flat' | 'rounded';

export type CoverFinish = 'matte' | 'satin' | 'cloth' | 'gloss';

export type PaperPreset =
  | 'coated-115'
  | 'coated-130'
  | 'coated-150'
  | 'uncoated-80'
  | 'uncoated-100'
  | 'cream-90'
  | 'board-350';

export type ContentMode = 'full' | 'ranges';

export type RedactedStyle = 'editorial-card' | 'ghost-lines' | 'redacted-bars' | 'skip';

export type CameraPreset = 'hero' | 'front' | 'spine' | 'back' | 'top' | 'open' | 'reading';

export type ThemeMode = 'light' | 'dark';

export interface SpreadAsset {
  /** URL to a combined two-page facing spread image (split evenly left and right). */
  url: string;
  /** Optional higher-resolution URL loaded in 3D reading zoom. */
  hiResUrl?: string;
  /** Physical 1-based page number of the left (verso) page. */
  leftPage: number;
  /** Physical 1-based page number of the right (recto) page. */
  rightPage: number;
  /** Display title for jump menus and UI metadata. */
  title?: string;
  /** Printed folio label (for example "pp. vi to vii"). */
  folio?: string;
  /** Chapter or section label shown in UI metadata. */
  section?: string;
  /** Accessible caption or description. */
  caption?: string;
}

export interface PageRange {
  /** Inclusive 1-based physical start page. */
  start: number;
  /** Inclusive 1-based physical end page. */
  end: number;
  /** Short readable label for tooltips and interleaf cross-references. */
  label?: string;
  /** Printed folio range (for example "pp. 38 to 39"). */
  folio?: string;
}

export interface CoverConfig {
  /** Front cover artwork URL (omitting generates a typographic fallback cover). */
  front?: string;
  /** Back cover artwork URL (omitting renders a tinted fallback cover). */
  back?: string;
  /** Spine artwork URL (omitting generates vertical spine typography). */
  spine?: string;
  /** Base cover board hex color used for edges, fallback spine, and inner wrap margins. */
  baseColor?: string;
  /** Text color used on generated spine and fallback cover typography. */
  textColor?: string;
  /** Accent rule color used on generated spine and fallback cover typography. */
  accentColor?: string;
  /** Surface material finish. Default: 'matte'. */
  finish?: CoverFinish;
  /** Static poster image shown before WebGL boots or when WebGL is unavailable. Defaults to `front`. */
  poster?: string;
}

export interface PrintSpec {
  /** Trimmed interior page width in millimeters. */
  widthMm: number;
  /** Trimmed interior page height in millimeters. */
  heightMm: number;
  /** Total interior page sides (minimum 4, rounded up to even); physical thickness reflects this full count. */
  pageCount: number;
  /** Binding construction controlling overhang, board thickness, gutter arch, and headbands. Default: 'casebound'. */
  binding?: BindingType;
  /** Spine silhouette. Default depends on binding ('rounded' for saddle-stitch, 'flat' otherwise). */
  spineShape?: SpineShape;
  /** Paper stock caliper preset used when `spineMm` and `paperCaliperMm` are omitted. Default depends on binding. */
  paper?: PaperPreset;
  /** Custom single-leaf (2 page sides) caliper in millimeters. Overrides `paper`. */
  paperCaliperMm?: number;
  /** Exact exterior spine width in millimeters (overrides caliper calculation). */
  spineMm?: number;
  /** Optional custom cover board thickness in millimeters. */
  boardThicknessMm?: number;
  /** Optional custom cover board overhang beyond the trimmed block in millimeters. */
  boardOverhangMm?: number;
  /** Draw decorative cloth headbands at head and tail of spine. Default: true for casebound and layflat. */
  headbands?: boolean;
}

export type PageRenderFn = (
  page: number,
  width: number,
  height: number,
) =>
  | HTMLCanvasElement
  | ImageBitmap
  | string
  | null
  | Promise<HTMLCanvasElement | ImageBitmap | string | null>;

export interface PagesConfig {
  /** 'full' exposes every page 1..pageCount; 'ranges' restricts live pages while preserving full spine thickness. */
  mode: ContentMode;
  /** Readable page spans in 'ranges' mode. Inferred from `spreads` or `pageUrls` if omitted. */
  ranges?: PageRange[];
  /** Visual and navigation treatment for omitted gaps in 'ranges' mode. Default: 'editorial-card'. */
  redactedStyle?: RedactedStyle;
  /** Heading label printed on omitted interleaf sheets. Default: 'Omitted from preview'. */
  redactedLabel?: string;
  /** Paint subtle accent ticks along the 3D paper fore-edge marking live ranges. Default: true in 'ranges' mode. */
  foreEdgeMarkers?: boolean;
  /** Combined facing-spread images (cropped into left and right halves automatically). */
  spreads?: SpreadAsset[];
  /** Individual page URLs keyed by 1-based physical page number. */
  pageUrls?: Record<number, string>;
  /** Higher-resolution per-page URLs keyed by 1-based physical page, crossfaded in during reading zoom. */
  hiResPageUrls?: Record<number, string>;
  /** URL pattern supporting `{page}` and `{page:3}` zero-padding, or a function returning a page URL. */
  pageUrlTemplate?: string | ((page: number) => string);
  /** Higher-resolution URL pattern or function crossfaded in during reading zoom. */
  hiResPageUrlTemplate?: string | ((page: number) => string);
  /** Custom async page renderer returning a canvas, ImageBitmap, or image URL. */
  renderPage?: PageRenderFn;
  /** Target single-page pixel width requested from `renderPage` during reading zoom. Default: 1600. */
  hiResRenderWidth?: number;
  /** Maximum interior page GPU textures held simultaneously in the LRU cache (>= 6). Default: 14. */
  maxCachedTextures?: number;
}

export interface JumpPreset {
  /** Button label shown in the highlights bar. */
  label: string;
  /** Target camera view preset (defaults to 'open' when `page` is set). */
  view?: CameraPreset;
  /** Optional 1-based interior page to open to directly. */
  page?: number;
  /** Whether the book should be open or closed for this jump. */
  open?: boolean;
  /** Highlight styling for a primary jump pill. */
  primary?: boolean;
  /** Section heading grouping adjacent jump pills onto one labeled row. */
  group?: string;
}

export interface BookTheme {
  /** Control chrome polarity ('light' or 'dark'). Physical paper stays warm unless `paperColor` is changed. Default: 'light'. */
  mode?: ThemeMode;
  /** Stage background CSS color, or 'transparent' to sit directly inside a host card. Default: 'transparent'. */
  stageBg?: string;
  /** Base paper color of interior sheets and page edges. Default: '#FAF7F0'. */
  paperColor?: string;
  /** Inner cover board and endpaper color. Default: '#E8E0D0'. */
  endpaperColor?: string;
  /** Headband cloth stripe color on casebound spines. Default: '#A33A1F'. */
  headbandColor?: string;
  /** Primary accent color for UI controls, range markers, and fore-edge ticks. */
  accentColor?: string;
  /** Secondary UI control surface fill. */
  uiSurface?: string;
  /** Floating dock and bubble card surface fill. */
  uiSurfaceCard?: string;
  /** Primary UI text color. */
  uiText?: string;
  /** Secondary UI text color. */
  uiMuted?: string;
  /** Subtle UI border color. */
  uiBorder?: string;
  /** Display font family for generated cover/spine text and interleaf headings. */
  displayFont?: string;
  /** Serif body font for interleaf copy. */
  serifFont?: string;
  /** Sans-serif font for widget controls and labels. */
  uiFont?: string;
}

export interface BookUiOptions {
  /** Show the highlights jump bar when `jumps` is non-empty. Default: true. */
  showJumps?: boolean;
  /** Show the proportional page and range scrubber when open. Default: true. */
  showScrubber?: boolean;
  /** Show floating action bubbles and previous/next spread buttons. Default: true. */
  showToolbar?: boolean;
  /** Enable full-viewport 3D reading zoom on button click or double-click. Default: true. */
  enableLightbox?: boolean;
  /** Allow mouse-wheel zooming on the inline stage (false avoids scroll-jacking host pages). Default: false. */
  enableWheelZoom?: boolean;
  /** Skip runtime `<style>` injection when the host loads `casebound/styles.css` directly (strict CSP). Default: false. */
  skipStyleInjection?: boolean;
  /** Defer WebGL initialization until the element nears the viewport (`IntersectionObserver`), showing the static cover poster until then. Default: false. */
  lazy?: boolean;
  /** Show the subtle interaction hint until the first drag or click. Default: true. */
  showHint?: boolean;
  /** Minimum canvas stage height in pixels. Default: 460. */
  minHeightPx?: number;
}

export interface BookConfig {
  /** Unique identifier used for cache scoping and accessibility labels. */
  id?: string;
  /** Book title used for ARIA labels and generated fallback cover/spine typography. */
  title: string;
  /** Optional subtitle. */
  subtitle?: string;
  /** Author name used on generated cover/spine typography and ARIA labels. */
  author?: string;
  /** Physical trim size, page count, paper weight, and binding type. */
  print: PrintSpec;
  /** Cover artwork and material finish configuration. */
  cover: CoverConfig;
  /** Full-book or defined-range page provider configuration. */
  pages: PagesConfig;
  /** Optional jump buttons for instant spread and view navigation. */
  jumps?: JumpPreset[];
  /** Visual styling tokens and light/dark UI polarity. */
  theme?: BookTheme;
  /** Widget chrome toggles. */
  ui?: BookUiOptions;
  /** Starting camera preset. Default: 'hero'. */
  initialView?: CameraPreset;
  /** Start opened to this 1-based page instead of closed. */
  initialPage?: number;
  /** Callback fired whenever open state, active spread, zoom state, or view changes. */
  onStateChange?: (state: BookStateSnapshot) => void;
}

export interface ResolvedDimensions {
  /** World scale conversion: 1 world unit = 100 mm. */
  worldPerMm: number;
  widthMm: number;
  heightMm: number;
  pageCount: number;
  leafCount: number;
  spineMm: number;
  spineSource: 'explicit' | 'calculated';
  paperCaliperMm: number;
  blockThicknessMm: number;
  boardThicknessMm: number;
  boardOverhangXMm: number;
  boardOverhangYMm: number;
  boardWidthMm: number;
  boardHeightMm: number;
  binding: BindingType;
  spineShape: SpineShape;
  headbands: boolean;
  /** Normalized Three.js world dimensions (1 unit = 100 mm). */
  pageW: number;
  pageH: number;
  blockT: number;
  boardT: number;
  boardW: number;
  boardH: number;
  spineW: number;
  overhangX: number;
  overhangY: number;
  /** Arch amplitude multiplier when open (higher produces a tighter gutter curve). */
  gutterArch: number;
  /** Whether the cover displays a casebound hinge groove along the spine edge. */
  hasHingeGroove: boolean;
}

export interface SpreadSlot {
  /** Physical 1-based left (verso) page, or 0 for the front endpaper. */
  leftPage: number;
  /** Physical 1-based right (recto) page, or 0 for the back endpaper. */
  rightPage: number;
  /** Whether the left page is readable in the current mode. */
  leftReadable: boolean;
  /** Whether the right page is readable in the current mode. */
  rightReadable: boolean;
  /** True when at least one side of this spread is readable. */
  isReadable: boolean;
  /** Normalized reading position [0..1] driving left and right paper-block thickness. */
  progress: number;
  /** Printed folio label when known. */
  folio: string;
  /** Display title when known. */
  title?: string;
  /** Section or chapter label when known. */
  section?: string;
  /** SpreadAsset metadata when this spread matches a combined facing image. */
  asset?: SpreadAsset;
  /** Omitted gap metadata when `!isReadable`. */
  gap?: {
    start: number;
    end: number;
    omittedCount: number;
    prevReadablePage: number | null;
    prevLabel?: string;
    nextReadablePage: number | null;
    nextLabel?: string;
  };
}

export interface BookStateSnapshot {
  isOpen: boolean;
  view: CameraPreset;
  spread: SpreadSlot;
  dimensions: ResolvedDimensions;
  mode: ContentMode;
  redactedStyle: RedactedStyle;
  isFlipping: boolean;
  webglActive: boolean;
  /** True when the live 3D book is elevated in full-viewport reading zoom. */
  isZoomed: boolean;
  /** True when high-resolution textures are painted on the active zoomed spread. */
  hiResReady: boolean;
  /** Magnification ratio inside reading zoom (1 = full spread fit; > 1 = magnified). */
  zoomFactor: number;
  /** True when the closed book's orbit camera faces the back cover. */
  facingBack: boolean;
}

export interface BookController {
  /** Open the book to the first readable spread or a specific 1-based page. */
  open(page?: number): void;
  /** Smoothly close the book and return to the requested closed view (default 'hero'). */
  close(view?: CameraPreset): void;
  /** Flip a closed book smoothly between the front 3/4 view and the back cover. */
  flipCover(): void;
  /** Jump to a 1-based physical page with single-sheet or multi-sheet riffle animation. */
  goToPage(page: number, options?: { instant?: boolean }): void;
  /** Turn to the next spread (respects `redactedStyle === 'skip'` in 'ranges' mode). */
  next(): void;
  /** Turn to the previous spread (respects `redactedStyle === 'skip'` in 'ranges' mode). */
  prev(): void;
  /** Move the camera smoothly to a named preset. */
  setView(view: CameraPreset): void;
  /** Enter floating full-viewport 3D reading zoom (streaming hi-res textures when available). */
  openLightbox(): void;
  /** Exit floating 3D reading zoom back to the inline stage. */
  closeLightbox(): void;
  /** Update print, cover, page, theme, or UI configuration in place without remounting. */
  updateConfig(config: BookConfig): void;
  /** Return the current immutable state snapshot. */
  getState(): BookStateSnapshot;
  /** Dispose GPU buffers, textures, animation loops, and event listeners. */
  dispose(): void;
}
