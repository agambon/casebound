import type {
  BindingType,
  BookConfig,
  BookController,
  BookStateSnapshot,
  CameraPreset,
  ContentMode,
  CoverFinish,
  PaperPreset,
  RedactedStyle,
  SpineShape,
  ThemeMode,
} from './types.js';
import { createBook } from './book-widget.js';
import {
  loadBookManifest,
  resolveManifestToConfig,
  type BookManifest,
  type BookManifestOverrides,
} from './manifest.js';

const BINDINGS = new Set<BindingType>(['casebound', 'paperback', 'saddle-stitch', 'layflat']);
const SPINE_SHAPES = new Set<SpineShape>(['flat', 'rounded']);
const FINISHES = new Set<CoverFinish>(['matte', 'satin', 'cloth', 'gloss']);
const PAPERS = new Set<PaperPreset>([
  'coated-115',
  'coated-130',
  'coated-150',
  'uncoated-80',
  'uncoated-100',
  'cream-90',
  'board-350',
]);
const CONTENT_MODES = new Set<ContentMode>(['full', 'ranges']);
const REDACTED_STYLES = new Set<RedactedStyle>([
  'editorial-card',
  'ghost-lines',
  'redacted-bars',
  'skip',
]);
const CAMERA_PRESETS = new Set<CameraPreset>([
  'hero',
  'front',
  'spine',
  'back',
  'top',
  'open',
  'reading',
]);
const THEME_MODES = new Set<ThemeMode>(['light', 'dark']);

export const CASEBOUND_ATTRIBUTES = [
  'src',
  'title',
  'subtitle',
  'author',
  'front',
  'spine',
  'back',
  'poster',
  'pages',
  'width-mm',
  'height-mm',
  'spine-mm',
  'binding',
  'spine-shape',
  'paper',
  'finish',
  'base-color',
  'text-color',
  'accent-color',
  'mode',
  'redacted-style',
  'redacted-label',
  'initial-view',
  'initial-page',
  'theme',
  'min-height',
  'disable-zoom',
  'no-toolbar',
  'no-scrubber',
  'no-jumps',
  'no-hint',
  'wheel-zoom',
  'loading',
  'skip-style-injection',
] as const;

function parseNumberAttr(el: Element, name: string): number | undefined {
  const raw = el.getAttribute(name);
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseBoolAttr(el: Element, name: string): boolean | undefined {
  if (!el.hasAttribute(name)) return undefined;
  const raw = (el.getAttribute(name) ?? '').trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return true;
}

function parseEnumAttr<T extends string>(
  el: Element,
  name: string,
  allowed: ReadonlySet<T>,
): T | undefined {
  const raw = el.getAttribute(name)?.trim() as T | undefined;
  return raw && allowed.has(raw) ? raw : undefined;
}

function readAttributeOverrides(el: Element): BookManifestOverrides {
  const overrides: BookManifestOverrides = {};
  const title = el.getAttribute('title')?.trim();
  const subtitle = el.getAttribute('subtitle')?.trim();
  const author = el.getAttribute('author')?.trim();
  if (title) overrides.title = title;
  if (subtitle) overrides.subtitle = subtitle;
  if (author) overrides.author = author;

  const widthMm = parseNumberAttr(el, 'width-mm');
  const heightMm = parseNumberAttr(el, 'height-mm');
  const pageCount = parseNumberAttr(el, 'pages');
  const spineMm = parseNumberAttr(el, 'spine-mm');
  const binding = parseEnumAttr(el, 'binding', BINDINGS);
  const spineShape = parseEnumAttr(el, 'spine-shape', SPINE_SHAPES);
  const paper = parseEnumAttr(el, 'paper', PAPERS);
  if (
    widthMm !== undefined ||
    heightMm !== undefined ||
    pageCount !== undefined ||
    spineMm !== undefined ||
    binding !== undefined ||
    spineShape !== undefined ||
    paper !== undefined
  ) {
    overrides.print = {
      ...(widthMm !== undefined ? { widthMm } : {}),
      ...(heightMm !== undefined ? { heightMm } : {}),
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(spineMm !== undefined ? { spineMm } : {}),
      ...(binding !== undefined ? { binding } : {}),
      ...(spineShape !== undefined ? { spineShape } : {}),
      ...(paper !== undefined ? { paper } : {}),
    };
  }

  const front = el.getAttribute('front')?.trim();
  const spine = el.getAttribute('spine')?.trim();
  const back = el.getAttribute('back')?.trim();
  const poster = el.getAttribute('poster')?.trim();
  const finish = parseEnumAttr(el, 'finish', FINISHES);
  const baseColor = el.getAttribute('base-color')?.trim();
  const textColor = el.getAttribute('text-color')?.trim();
  const accentColor = el.getAttribute('accent-color')?.trim();
  if (front || spine || back || poster || finish || baseColor || textColor || accentColor) {
    overrides.cover = {
      ...(front ? { front } : {}),
      ...(spine ? { spine } : {}),
      ...(back ? { back } : {}),
      ...(poster ? { poster } : {}),
      ...(finish ? { finish } : {}),
      ...(baseColor ? { baseColor } : {}),
      ...(textColor ? { textColor } : {}),
      ...(accentColor ? { accentColor } : {}),
    };
  }

  const mode = parseEnumAttr(el, 'mode', CONTENT_MODES);
  const redactedStyle = parseEnumAttr(el, 'redacted-style', REDACTED_STYLES);
  const redactedLabel = el.getAttribute('redacted-label')?.trim();
  if (mode) overrides.mode = mode;
  if (redactedStyle) overrides.redactedStyle = redactedStyle;
  if (redactedLabel) overrides.redactedLabel = redactedLabel;

  const themeMode = parseEnumAttr(el, 'theme', THEME_MODES);
  if (themeMode || accentColor) {
    overrides.theme = {
      ...(themeMode ? { mode: themeMode } : {}),
      ...(accentColor ? { accentColor } : {}),
    };
  }

  const minHeightPx = parseNumberAttr(el, 'min-height');
  const disableZoom = parseBoolAttr(el, 'disable-zoom');
  const noToolbar = parseBoolAttr(el, 'no-toolbar');
  const noScrubber = parseBoolAttr(el, 'no-scrubber');
  const noJumps = parseBoolAttr(el, 'no-jumps');
  const noHint = parseBoolAttr(el, 'no-hint');
  const wheelZoom = parseBoolAttr(el, 'wheel-zoom');
  const loadingAttr = el.getAttribute('loading')?.trim().toLowerCase();
  const lazy = loadingAttr === 'lazy' ? true : loadingAttr === 'eager' ? false : undefined;
  const skipStyleInjection = parseBoolAttr(el, 'skip-style-injection');
  if (
    minHeightPx !== undefined ||
    disableZoom !== undefined ||
    noToolbar !== undefined ||
    noScrubber !== undefined ||
    noJumps !== undefined ||
    noHint !== undefined ||
    wheelZoom !== undefined ||
    lazy !== undefined ||
    skipStyleInjection !== undefined
  ) {
    overrides.ui = {
      ...(minHeightPx !== undefined ? { minHeightPx } : {}),
      ...(disableZoom !== undefined ? { enableLightbox: !disableZoom } : {}),
      ...(noToolbar !== undefined ? { showToolbar: !noToolbar } : {}),
      ...(noScrubber !== undefined ? { showScrubber: !noScrubber } : {}),
      ...(noJumps !== undefined ? { showJumps: !noJumps } : {}),
      ...(noHint !== undefined ? { showHint: !noHint } : {}),
      ...(wheelZoom !== undefined ? { enableWheelZoom: wheelZoom } : {}),
      ...(lazy !== undefined ? { lazy } : {}),
      ...(skipStyleInjection !== undefined ? { skipStyleInjection } : {}),
    };
  }

  const initialView = parseEnumAttr(el, 'initial-view', CAMERA_PRESETS);
  const initialPage = parseNumberAttr(el, 'initial-page');
  if (initialView) overrides.initialView = initialView;
  if (initialPage !== undefined) overrides.initialPage = initialPage;

  return overrides;
}

function buildStandaloneConfigFromAttributes(el: Element): BookConfig | null {
  const o = readAttributeOverrides(el);
  const hasExplicitCoverOrBook = Boolean(
    o.title || o.cover?.front || o.cover?.spine || o.cover?.back || o.print?.pageCount,
  );
  if (!hasExplicitCoverOrBook) return null;

  return {
    title: o.title ?? 'Untitled Book',
    subtitle: o.subtitle,
    author: o.author,
    print: {
      widthMm: o.print?.widthMm ?? 152,
      heightMm: o.print?.heightMm ?? 229,
      pageCount: Math.max(4, Math.round(o.print?.pageCount ?? 240)),
      binding: o.print?.binding ?? 'casebound',
      spineShape: o.print?.spineShape,
      paper: o.print?.paper,
      spineMm: o.print?.spineMm,
    },
    cover: o.cover ?? {},
    pages: {
      mode: o.mode ?? 'ranges',
      ranges: [],
      redactedStyle: o.redactedStyle ?? 'editorial-card',
      redactedLabel: o.redactedLabel ?? 'Cover preview',
      foreEdgeMarkers: false,
    },
    theme: o.theme,
    ui: o.ui,
    initialView: o.initialView,
    initialPage: o.initialPage,
  };
}

function mergeOverridesOntoConfig(base: BookConfig, overrides: BookManifestOverrides): BookConfig {
  return {
    ...base,
    title: overrides.title ?? base.title,
    subtitle: overrides.subtitle ?? base.subtitle,
    author: overrides.author ?? base.author,
    print: overrides.print ? { ...base.print, ...overrides.print } : base.print,
    cover: overrides.cover ? { ...base.cover, ...overrides.cover } : base.cover,
    pages: {
      ...base.pages,
      ...(overrides.mode ? { mode: overrides.mode } : {}),
      ...(overrides.redactedStyle ? { redactedStyle: overrides.redactedStyle } : {}),
      ...(overrides.redactedLabel ? { redactedLabel: overrides.redactedLabel } : {}),
    },
    theme: overrides.theme ? { ...base.theme, ...overrides.theme } : base.theme,
    ui: overrides.ui ? { ...base.ui, ...overrides.ui } : base.ui,
    initialView: overrides.initialView ?? base.initialView,
    initialPage: overrides.initialPage ?? base.initialPage,
  };
}

const ElementBase = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Framework-agnostic `<casebound-book>` Custom Element wrapper.
 * Configure via `src="/books/my-book/manifest.json"`, declarative HTML attributes,
 * the JS `element.config = {...}` property, or a nested `<script type="application/json">` block.
 */
export class CaseboundBookElement extends ElementBase {
  static get observedAttributes(): string[] {
    return [...CASEBOUND_ATTRIBUTES];
  }

  private _baseConfig: BookConfig | null = null;
  private _config: BookConfig | null = null;
  private _cachedManifest: { url: string; manifest: BookManifest } | null = null;
  private _abortController: AbortController | null = null;
  private _controller: BookController | null = null;
  private _loadGen = 0;

  get config(): BookConfig | null {
    return this._config;
  }

  set config(value: BookConfig | null) {
    this._loadGen++;
    this._abortController?.abort();
    this._abortController = null;
    this._cachedManifest = null;
    this._baseConfig = value;
    this._config = value ? mergeOverridesOntoConfig(value, readAttributeOverrides(this)) : null;
    if (!this.isConnected) return;
    if (!this._config) {
      this._controller?.dispose();
      this._controller = null;
      return;
    }
    this.mountOrUpdate(this._config);
  }

  get controller(): BookController | null {
    return this._controller;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue || !this.isConnected) return;
    const src = this.getAttribute('src');
    if (name === 'src') {
      if (newValue) {
        void this.loadSrc(newValue);
      } else {
        this._loadGen++;
        this._abortController?.abort();
        this._abortController = null;
        this._cachedManifest = null;
        this.applyLocalConfigOrDispose();
      }
      return;
    }
    if (src) {
      if (this._cachedManifest && this._cachedManifest.url === src) {
        this._config = resolveManifestToConfig(
          this._cachedManifest.manifest,
          src,
          readAttributeOverrides(this),
        );
        this.mountOrUpdate(this._config);
      } else {
        void this.loadSrc(src);
      }
      return;
    }
    this.applyLocalConfigOrDispose();
  }

  connectedCallback(): void {
    this.style.display = this.style.display || 'block';
    if (Object.prototype.hasOwnProperty.call(this, 'config')) {
      const preUpgrade = (this as unknown as { config: BookConfig | null }).config;
      delete (this as unknown as { config?: BookConfig | null }).config;
      this._baseConfig = preUpgrade;
      this._config = preUpgrade
        ? mergeOverridesOntoConfig(preUpgrade, readAttributeOverrides(this))
        : null;
    }
    if (!this._baseConfig) {
      const jsonScript = this.querySelector('script[type="application/json"]');
      if (jsonScript?.textContent) {
        try {
          const parsed = JSON.parse(jsonScript.textContent) as BookConfig;
          this._baseConfig = parsed;
          this._config = mergeOverridesOntoConfig(parsed, readAttributeOverrides(this));
        } catch (err) {
          this.dispatchEvent(new CustomEvent('book-error', { detail: err }));
          return;
        }
      }
    }
    if (this._config && !this._controller) {
      this.safeMount(this._config);
      return;
    }
    const src = this.getAttribute('src');
    if (src && !this._controller) {
      void this.loadSrc(src);
      return;
    }
    if (!this._controller) {
      const standalone = buildStandaloneConfigFromAttributes(this);
      if (standalone) {
        this._config = standalone;
        this.safeMount(standalone);
      }
    }
  }

  disconnectedCallback(): void {
    this._loadGen++;
    this._abortController?.abort();
    this._abortController = null;
    this._controller?.dispose();
    this._controller = null;
  }

  private applyLocalConfigOrDispose(): void {
    if (this._baseConfig) {
      this._config = mergeOverridesOntoConfig(this._baseConfig, readAttributeOverrides(this));
      this.mountOrUpdate(this._config);
      return;
    }
    const standalone = buildStandaloneConfigFromAttributes(this);
    if (standalone) {
      this._config = standalone;
      this.mountOrUpdate(standalone);
      return;
    }
    this._config = null;
    this._controller?.dispose();
    this._controller = null;
  }

  private async loadSrc(url: string): Promise<void> {
    const gen = ++this._loadGen;
    this._abortController?.abort();
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._abortController = ac;
    try {
      const { manifest, config } = await loadBookManifest(url, {
        ...readAttributeOverrides(this),
        ...(ac ? { fetchOptions: { signal: ac.signal } } : {}),
      });
      if (gen !== this._loadGen || !this.isConnected) return;
      this._cachedManifest = { url, manifest };
      this._config = config;
      this.mountOrUpdate(config);
    } catch (err) {
      if (gen !== this._loadGen || ac?.signal.aborted) return;
      this.dispatchEvent(new CustomEvent('book-error', { detail: err }));
    }
  }

  private wrapStateEvent(cfg: BookConfig): BookConfig {
    return {
      ...cfg,
      onStateChange: (snap) => {
        cfg.onStateChange?.(snap);
        this.dispatchEvent(new CustomEvent<BookStateSnapshot>('book-state', { detail: snap }));
      },
    };
  }

  private mountOrUpdate(cfg: BookConfig): void {
    const wrapped = this.wrapStateEvent(cfg);
    if (this._controller) {
      this._controller.updateConfig(wrapped);
    } else {
      this.safeMount(cfg);
    }
  }

  private safeMount(cfg: BookConfig): void {
    try {
      this._controller = createBook(this, this.wrapStateEvent(cfg));
    } catch (err) {
      this.dispatchEvent(new CustomEvent('book-error', { detail: err }));
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'casebound-book': CaseboundBookElement;
  }
  interface HTMLElementEventMap {
    'book-state': CustomEvent<BookStateSnapshot>;
    'book-error': CustomEvent<unknown>;
  }
}

/** Registers the `<casebound-book>` custom element (or a custom tag name). */
export function registerCaseboundElement(tagName = 'casebound-book'): void {
  if (typeof customElements === 'undefined' || customElements.get(tagName)) return;
  const existingName =
    typeof customElements.getName === 'function'
      ? customElements.getName(CaseboundBookElement)
      : null;
  if (existingName) {
    customElements.define(tagName, class extends CaseboundBookElement {});
  } else {
    customElements.define(tagName, CaseboundBookElement);
  }
}
