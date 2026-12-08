import {
  hasFullPageSource,
  type BookConfig,
  type CoverFinish,
  type JumpPreset,
  type PageRange,
  type ThemeMode,
} from '../lib';
import type { PdfBookSource } from '../lib/pdf-source';

export type PresetId = 'specimen-full' | 'gated-320' | 'paperback-cover' | 'custom-pdf';

export const SPECIMEN_MANIFEST_URL = './demo-assets/treasure-island/manifest.json';

export const SPECIMEN_DEFAULT_RANGES: PageRange[] = [
  { start: 2, end: 3, label: '1883 Map & Title', folio: 'pp. 2 to 3' },
  { start: 8, end: 9, label: 'Billy Bones', folio: 'pp. 8 to 9' },
  { start: 48, end: 49, label: 'Spy-Glass', folio: 'pp. 48 to 49' },
  { start: 82, end: 83, label: 'Ben Gunn', folio: 'pp. 82 to 83' },
  { start: 162, end: 163, label: "Flint's Pointer", folio: 'pp. 162 to 163' },
  { start: 174, end: 175, label: 'Treasure Cave', folio: 'pp. 174 to 175' },
];

const SPECIMEN_COVER = {
  front: './demo-assets/treasure-island/cover-front.webp',
  spine: './demo-assets/treasure-island/cover-spine.webp',
  back: './demo-assets/treasure-island/cover-back.webp',
  baseColor: '#142333',
  textColor: '#FAF4E8',
  accentColor: '#D4A966',
  finish: 'cloth' as CoverFinish,
};

export const SPECIMEN_FULL_JUMPS: JumpPreset[] = [
  { label: 'Map', page: 2, group: 'Highlights' },
  { label: 'Billy Bones', page: 8, primary: true, group: 'Highlights' },
  { label: 'Spy-Glass', page: 48, group: 'Highlights' },
  { label: 'Ben Gunn', page: 82, group: 'Highlights' },
  { label: "Flint's Pointer", page: 162, group: 'Highlights' },
  { label: 'Treasure Cave', page: 174, group: 'Highlights' },
];

const GATED_SPREAD_MAP: Array<{
  range: PageRange;
  srcLeft: string;
  srcRight: string;
  srcHiLeft: string;
  srcHiRight: string;
}> = [
  {
    range: { start: 2, end: 3, label: 'Map', folio: 'pp. 2 to 3' },
    srcLeft: './demo-assets/treasure-island/pages/p002.webp',
    srcRight: './demo-assets/treasure-island/pages/p003.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p002.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p003.webp',
  },
  {
    range: { start: 8, end: 9, label: 'Billy Bones', folio: 'pp. 8 to 9' },
    srcLeft: './demo-assets/treasure-island/pages/p008.webp',
    srcRight: './demo-assets/treasure-island/pages/p009.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p008.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p009.webp',
  },
  {
    range: { start: 48, end: 49, label: 'Spy-Glass', folio: 'pp. 48 to 49' },
    srcLeft: './demo-assets/treasure-island/pages/p048.webp',
    srcRight: './demo-assets/treasure-island/pages/p049.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p048.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p049.webp',
  },
  {
    range: { start: 82, end: 83, label: 'Ben Gunn', folio: 'pp. 82 to 83' },
    srcLeft: './demo-assets/treasure-island/pages/p082.webp',
    srcRight: './demo-assets/treasure-island/pages/p083.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p082.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p083.webp',
  },
  {
    range: { start: 162, end: 163, label: "Flint's Pointer", folio: 'pp. 162 to 163' },
    srcLeft: './demo-assets/treasure-island/pages/p162.webp',
    srcRight: './demo-assets/treasure-island/pages/p163.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p162.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p163.webp',
  },
  {
    range: { start: 174, end: 175, label: 'Treasure Cave', folio: 'pp. 174 to 175' },
    srcLeft: './demo-assets/treasure-island/pages/p174.webp',
    srcRight: './demo-assets/treasure-island/pages/p175.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p174.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p175.webp',
  },
];

export function minStageHeight(): number {
  return window.innerWidth < 640 ? 450 : 620;
}

export function buildTheme(mode: ThemeMode): BookConfig['theme'] {
  if (mode === 'dark') {
    return {
      mode: 'dark',
      paperColor: '#FAF7F0',
      endpaperColor: '#E5DDD0',
      headbandColor: '#C86D4B',
      accentColor: '#E07856',
      displayFont: "'Besley', Georgia, serif",
      serifFont: "'Source Serif 4', Georgia, serif",
    };
  }
  return {
    mode: 'light',
    paperColor: '#FAF7F0',
    endpaperColor: '#E5DDD0',
    headbandColor: '#A33A1F',
    accentColor: '#A33A1F',
    uiSurface: '#EFEAE0',
    uiText: '#1B2834',
    uiMuted: '#4E5861',
    uiBorder: 'rgba(27, 51, 72, 0.16)',
    displayFont: "'Besley', Georgia, serif",
    serifFont: "'Source Serif 4', Georgia, serif",
  };
}

export function makeBootShellConfig(mode: ThemeMode): BookConfig {
  return {
    id: 'treasure-island',
    title: 'Treasure Island',
    subtitle: 'Illustrated Collector Edition',
    author: 'Robert Louis Stevenson',
    print: {
      widthMm: 160.19,
      heightMm: 232.16,
      pageCount: 184,
      binding: 'casebound',
      spineShape: 'flat',
      paper: 'cream-90',
      headbands: true,
    },
    cover: { ...SPECIMEN_COVER },
    pages: {
      mode: 'full',
      ranges: SPECIMEN_DEFAULT_RANGES.map((r) => ({ ...r })),
      redactedStyle: 'editorial-card',
      foreEdgeMarkers: true,
      maxCachedTextures: 14,
    },
    jumps: SPECIMEN_FULL_JUMPS.map((j) => ({ ...j })),
    theme: buildTheme(mode),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

export function makeGatedHardcoverConfig(mode: ThemeMode): BookConfig {
  const pageUrls: Record<number, string> = {};
  const hiResPageUrls: Record<number, string> = {};
  const ranges: PageRange[] = [];
  const jumps: JumpPreset[] = [];

  for (const item of GATED_SPREAD_MAP) {
    ranges.push({ ...item.range });
    pageUrls[item.range.start] = item.srcLeft;
    pageUrls[item.range.end] = item.srcRight;
    hiResPageUrls[item.range.start] = item.srcHiLeft;
    hiResPageUrls[item.range.end] = item.srcHiRight;
    jumps.push({
      label: item.range.label ?? `p. ${item.range.start}`,
      page: item.range.start,
      primary: item.range.start === 8,
      group: 'Sample spreads',
    });
  }

  return {
    id: 'treasure-island-gated',
    title: 'Treasure Island',
    subtitle: 'Curated 12-page sample inside the 184-page edition',
    author: 'Robert Louis Stevenson',
    print: {
      widthMm: 160.19,
      heightMm: 232.16,
      pageCount: 184,
      binding: 'casebound',
      spineShape: 'flat',
      paper: 'cream-90',
      headbands: true,
    },
    cover: { ...SPECIMEN_COVER },
    pages: {
      mode: 'ranges',
      ranges,
      pageUrls,
      hiResPageUrls,
      redactedStyle: 'editorial-card',
      redactedLabel: 'Omitted from preview',
      foreEdgeMarkers: true,
      maxCachedTextures: 14,
    },
    jumps,
    theme: buildTheme(mode),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

export function makePaperbackConfig(mode: ThemeMode): BookConfig {
  return {
    id: 'paperback-specimen',
    title: 'Field Manual of Natural Forms',
    subtitle: 'Procedural cover and trade paperback spine geometry',
    author: 'Natural History Press',
    print: {
      widthMm: 152,
      heightMm: 229,
      pageCount: 184,
      binding: 'paperback',
      spineShape: 'flat',
      paper: 'cream-90',
    },
    cover: {
      baseColor: '#36443A',
      textColor: '#F5F0E3',
      accentColor: '#C86D4B',
      finish: 'matte',
    },
    pages: {
      mode: 'ranges',
      ranges: [],
      redactedStyle: 'editorial-card',
      redactedLabel: 'Cover-only preview',
      foreEdgeMarkers: false,
      maxCachedTextures: 10,
    },
    jumps: [],
    theme: buildTheme(mode),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

export function cloneConfig(cfg: BookConfig): BookConfig {
  return {
    ...cfg,
    print: { ...cfg.print },
    cover: { ...cfg.cover },
    pages: {
      ...cfg.pages,
      ranges: cfg.pages.ranges?.map((r) => ({ ...r })),
      spreads: cfg.pages.spreads?.map((s) => ({ ...s })),
      pageUrls: cfg.pages.pageUrls ? { ...cfg.pages.pageUrls } : undefined,
      hiResPageUrls: cfg.pages.hiResPageUrls ? { ...cfg.pages.hiResPageUrls } : undefined,
    },
    jumps: cfg.jumps?.map((j) => ({ ...j })),
    theme: cfg.theme ? { ...cfg.theme } : undefined,
    ui: cfg.ui ? { ...cfg.ui } : undefined,
  };
}

function titleFromFilename(name: string): string {
  return name
    .replace(/\.pdf$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function makeJumpsForPdf(pageCount: number): JumpPreset[] {
  const jumps: JumpPreset[] = [{ label: 'p. 1', page: 1, group: 'Highlights' }];
  if (pageCount >= 16) {
    const q1 = Math.max(2, Math.round(pageCount * 0.25));
    const q2 = Math.max(q1 + 2, Math.round(pageCount * 0.5));
    const q3 = Math.max(q2 + 2, Math.round(pageCount * 0.75));
    jumps.push({ label: `p. ${q1}`, page: q1, group: 'Highlights' });
    jumps.push({ label: `p. ${q2}`, page: q2, group: 'Highlights' });
    jumps.push({ label: `p. ${q3}`, page: q3, group: 'Highlights' });
  }
  if (pageCount >= 4) {
    jumps.push({ label: `p. ${pageCount}`, page: pageCount, group: 'Highlights' });
  }
  return jumps;
}

export function makeJumpsForRanges(ranges: readonly PageRange[]): JumpPreset[] {
  return ranges.slice(0, 9).map((r) => ({
    label: r.label ?? (r.start === r.end ? `p. ${r.start}` : `pp. ${r.start}-${r.end}`),
    page: r.start,
    group: 'Highlights',
  }));
}

export function makeCustomPdfConfig(pdf: PdfBookSource, mode: ThemeMode): BookConfig {
  const title = pdf.title || titleFromFilename(pdf.label) || 'Untitled Book';
  const defaultEnd = Math.min(
    pdf.pageCount,
    Math.max(4, Math.min(12, Math.round(pdf.pageCount * 0.1))),
  );

  return {
    id: `pdf:${pdf.label}:${pdf.pageCount}`,
    title,
    author: pdf.author,
    print: {
      widthMm: pdf.widthMm,
      heightMm: pdf.heightMm,
      pageCount: pdf.pageCount,
      binding: 'casebound',
      spineShape: 'flat',
      paper: 'coated-115',
      headbands: true,
    },
    cover: {
      baseColor: '#223544',
      textColor: '#F4EFE4',
      accentColor: '#C86D4B',
      finish: 'matte',
    },
    pages: {
      mode: 'full',
      ranges: [{ start: 1, end: defaultEnd, label: 'Opening sample' }],
      redactedStyle: 'editorial-card',
      foreEdgeMarkers: true,
      renderPage: pdf.renderPage,
      hiResRenderWidth: 1600,
      maxCachedTextures: 14,
    },
    jumps: makeJumpsForPdf(pdf.pageCount),
    theme: buildTheme(mode),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

export function getReadableCount(cfg: BookConfig, total: number): number {
  if (cfg.pages.mode === 'full' && hasFullPageSource(cfg.pages, total)) {
    return total;
  }
  if (cfg.pages.ranges) {
    return Math.min(
      total,
      cfg.pages.ranges.reduce((sum, r) => sum + (r.end - r.start + 1), 0),
    );
  }
  const spreadPages = (cfg.pages.spreads?.length ?? 0) * 2;
  const urlPages = cfg.pages.pageUrls ? Object.keys(cfg.pages.pageUrls).length : 0;
  return Math.min(total, spreadPages + urlPages);
}
