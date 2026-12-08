import type {
  BookConfig,
  BookStateSnapshot,
  BookTheme,
  BookUiOptions,
  CameraPreset,
  ContentMode,
  CoverConfig,
  JumpPreset,
  PageRange,
  PrintSpec,
  RedactedStyle,
  SpreadAsset,
} from './types.js';

export interface BookManifestSourceMeta {
  file?: string;
  pdfPageCount?: number;
  layout?: 'single' | 'spreads';
  rawWidthMm?: number;
  rawHeightMm?: number;
  cropSource?: 'trimbox' | 'explicit' | 'mediabox';
  bleedMm?: number;
  exportedPageCount?: number;
}

export interface BookManifestPages {
  mode: ContentMode;
  pageWidthPx?: number;
  hiResWidthPx?: number;
  ranges?: PageRange[];
  redactedStyle?: RedactedStyle;
  redactedLabel?: string;
  foreEdgeMarkers?: boolean;
  spreads?: SpreadAsset[];
  pageUrls?: Record<string, string>;
  hiResPageUrls?: Record<string, string>;
  pageUrlTemplate?: string;
  hiResPageUrlTemplate?: string;
  maxCachedTextures?: number;
}

/** Static JSON manifest emitted by `scripts/prep_book.py`. */
export interface BookManifest {
  version: 1;
  id?: string;
  title: string;
  subtitle?: string;
  author?: string;
  source?: BookManifestSourceMeta;
  print: PrintSpec;
  cover?: CoverConfig;
  pages: BookManifestPages;
  jumps?: JumpPreset[];
  theme?: BookTheme;
  ui?: BookUiOptions;
}

export interface BookManifestOverrides {
  id?: string;
  title?: string;
  subtitle?: string;
  author?: string;
  print?: Partial<PrintSpec>;
  cover?: Partial<CoverConfig>;
  mode?: ContentMode;
  redactedStyle?: RedactedStyle;
  redactedLabel?: string;
  foreEdgeMarkers?: boolean;
  maxCachedTextures?: number;
  jumps?: JumpPreset[];
  theme?: BookTheme;
  ui?: BookUiOptions;
  initialView?: CameraPreset;
  initialPage?: number;
  onStateChange?: (state: BookStateSnapshot) => void;
  fetchOptions?: RequestInit;
}

const ABS_URL_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/|data:|blob:)/i;

function resolveAssetRef(ref: string | undefined, baseHref: string): string | undefined {
  if (!ref) return undefined;
  if (ABS_URL_RE.test(ref)) return ref;
  // Preserve `{page}` / `{page:3}` placeholders safely when resolving URL templates.
  const sentinel = ref.replace(/\{/g, '__CB_OB__').replace(/\}/g, '__CB_CB__');
  const resolved = new URL(sentinel, baseHref).toString();
  return resolved.replace(/__CB_OB__/g, '{').replace(/__CB_CB__/g, '}');
}

function resolvePageUrlMap(
  raw: Record<string, string> | undefined,
  baseHref: string,
): Record<number, string> | undefined {
  if (!raw) return undefined;
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const p = Number(k);
    if (Number.isFinite(p) && p >= 1 && typeof v === 'string' && v) {
      out[p] = resolveAssetRef(v, baseHref) ?? v;
    }
  }
  return out;
}

/**
 * Converts a parsed `BookManifest` into a ready-to-mount `BookConfig`, resolving all
 * relative cover and page image paths against `manifestUrl`.
 */
export function resolveManifestToConfig(
  manifest: BookManifest,
  manifestUrl: string | URL,
  overrides: BookManifestOverrides = {},
): BookConfig {
  if (!manifest || manifest.version !== 1) {
    throw new Error(
      `Unsupported book manifest version: ${String((manifest as { version?: unknown })?.version)}`,
    );
  }
  if (
    !manifest.print ||
    !Number.isFinite(manifest.print.pageCount) ||
    manifest.print.pageCount < 2
  ) {
    throw new Error('Book manifest is missing a valid print.pageCount (>= 2).');
  }
  if (!manifest.pages) {
    throw new Error('Book manifest is missing a pages configuration.');
  }

  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : 'http://localhost/';
  const baseHref = new URL(String(manifestUrl), fallbackOrigin).toString();

  const rawCover = manifest.cover ?? {};
  const cover: CoverConfig = {
    ...rawCover,
    front: resolveAssetRef(rawCover.front, baseHref),
    spine: resolveAssetRef(rawCover.spine, baseHref),
    back: resolveAssetRef(rawCover.back, baseHref),
    poster: resolveAssetRef(rawCover.poster, baseHref),
    ...overrides.cover,
  };

  const mp = manifest.pages;
  const spreads = mp.spreads?.map((sp) => ({
    ...sp,
    url: resolveAssetRef(sp.url, baseHref) ?? sp.url,
    hiResUrl: resolveAssetRef(sp.hiResUrl, baseHref),
  }));

  return {
    id: overrides.id ?? manifest.id,
    title: overrides.title ?? manifest.title,
    subtitle: overrides.subtitle ?? manifest.subtitle,
    author: overrides.author ?? manifest.author,
    print: {
      ...manifest.print,
      ...overrides.print,
    },
    cover,
    pages: {
      mode: overrides.mode ?? mp.mode,
      ranges: mp.ranges?.map((r) => ({ ...r })),
      redactedStyle: overrides.redactedStyle ?? mp.redactedStyle,
      redactedLabel: overrides.redactedLabel ?? mp.redactedLabel,
      foreEdgeMarkers: overrides.foreEdgeMarkers ?? mp.foreEdgeMarkers,
      spreads,
      pageUrls: resolvePageUrlMap(mp.pageUrls, baseHref),
      hiResPageUrls: resolvePageUrlMap(mp.hiResPageUrls, baseHref),
      pageUrlTemplate: resolveAssetRef(mp.pageUrlTemplate, baseHref),
      hiResPageUrlTemplate: resolveAssetRef(mp.hiResPageUrlTemplate, baseHref),
      hiResRenderWidth: mp.hiResWidthPx,
      maxCachedTextures: overrides.maxCachedTextures ?? mp.maxCachedTextures,
    },
    jumps: overrides.jumps ?? manifest.jumps?.map((j) => ({ ...j })),
    theme: overrides.theme ? { ...manifest.theme, ...overrides.theme } : manifest.theme,
    ui: overrides.ui ? { ...manifest.ui, ...overrides.ui } : manifest.ui,
    initialView: overrides.initialView,
    initialPage: overrides.initialPage,
    onStateChange: overrides.onStateChange,
  };
}

/**
 * Fetches a `manifest.json` produced by `scripts/prep_book.py` and returns a complete `BookConfig`
 * (including exact PDF-derived page count, trim dimensions, and resolved two-tier WebP URLs).
 */
export async function loadBookManifest(
  url: string | URL,
  overrides: BookManifestOverrides = {},
): Promise<{ config: BookConfig; manifest: BookManifest }> {
  const res = await fetch(String(url), overrides.fetchOptions);
  if (!res.ok) {
    throw new Error(`Failed to load book manifest (${res.status}): ${String(url)}`);
  }
  const manifest = (await res.json()) as BookManifest;
  const config = resolveManifestToConfig(manifest, res.url || url, overrides);
  return { config, manifest };
}
