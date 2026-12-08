import './demo.css';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  createBook,
  formatMmAndInches,
  formatPageRanges,
  hasFullPageSource,
  loadBookManifest,
  parsePageRanges,
  type BindingType,
  type BookConfig,
  type BookManifest,
  type BookStateSnapshot,
  type ContentMode,
  type CoverFinish,
  type JumpPreset,
  type PageRange,
  type PaperPreset,
  type RedactedStyle,
  type SpineShape,
  type ThemeMode,
} from '../lib';
import { createPdfPageSource, type PdfBookSource } from '../lib/pdf-source';

const SPECIMEN_MANIFEST_URL = './demo-assets/treasure-island/manifest.json';

const SPECIMEN_DEFAULT_RANGES: PageRange[] = [
  { start: 2, end: 3, label: '1883 Map & Title', folio: 'pp. 2 to 3' },
  { start: 8, end: 9, label: 'Billy Bones', folio: 'pp. 8 to 9' },
  { start: 48, end: 49, label: 'Spy-Glass', folio: 'pp. 48 to 49' },
  { start: 82, end: 83, label: 'Ben Gunn', folio: 'pp. 82 to 83' },
  { start: 134, end: 135, label: 'Israel Hands', folio: 'pp. 134 to 135' },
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

const SPECIMEN_FULL_JUMPS: JumpPreset[] = [
  { label: 'Map', page: 2, group: 'Highlights' },
  { label: 'Billy Bones', page: 8, primary: true, group: 'Highlights' },
  { label: 'Spy-Glass', page: 48, group: 'Highlights' },
  { label: 'Ben Gunn', page: 82, group: 'Highlights' },
  { label: 'Israel Hands', page: 134, group: 'Highlights' },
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
    range: { start: 134, end: 135, label: 'Israel Hands', folio: 'pp. 134 to 135' },
    srcLeft: './demo-assets/treasure-island/pages/p134.webp',
    srcRight: './demo-assets/treasure-island/pages/p135.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p134.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p135.webp',
  },
  {
    range: { start: 174, end: 175, label: 'Treasure Cave', folio: 'pp. 174 to 175' },
    srcLeft: './demo-assets/treasure-island/pages/p174.webp',
    srcRight: './demo-assets/treasure-island/pages/p175.webp',
    srcHiLeft: './demo-assets/treasure-island/hi/p174.webp',
    srcHiRight: './demo-assets/treasure-island/hi/p175.webp',
  },
];

type PresetId = 'specimen-full' | 'gated-320' | 'paperback-cover' | 'custom-pdf';

let stageTheme: ThemeMode = 'light';

function minStageHeight(): number {
  return window.innerWidth < 640 ? 450 : 620;
}

function buildTheme(mode: ThemeMode): BookConfig['theme'] {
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

function makeBootShellConfig(): BookConfig {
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
    theme: buildTheme(stageTheme),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

function makeGatedHardcoverConfig(): BookConfig {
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
    theme: buildTheme(stageTheme),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

function makePaperbackConfig(): BookConfig {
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
    theme: buildTheme(stageTheme),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

function cloneConfig(cfg: BookConfig): BookConfig {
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

function makeJumpsForPdf(pageCount: number): JumpPreset[] {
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

function makeJumpsForRanges(ranges: readonly PageRange[]): JumpPreset[] {
  return ranges.slice(0, 9).map((r) => ({
    label: r.label ?? (r.start === r.end ? `p. ${r.start}` : `pp. ${r.start}-${r.end}`),
    page: r.start,
    group: 'Highlights',
  }));
}

function makeCustomPdfConfig(pdf: PdfBookSource): BookConfig {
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
    theme: buildTheme(stageTheme),
    ui: { minHeightPx: minStageHeight() },
    initialView: 'hero',
  };
}

let activePresetId: PresetId = 'specimen-full';
let activePdf: PdfBookSource | null = null;
let activeManifest: BookManifest | null = null;
let cachedSpecimenManifest: { config: BookConfig; manifest: BookManifest } | null = null;
let currentConfig: BookConfig = makeBootShellConfig();
let loadGen = 0;

// Collapse inspector on narrow viewports so the 3D book owns the first screen.
const workspace = document.getElementById('workspace')!;
const toggleInspectorBtn = document.getElementById('btn-toggle-inspector') as HTMLButtonElement;
const toggleThemeBtn = document.getElementById('btn-toggle-theme') as HTMLButtonElement;
if (window.innerWidth <= 980) {
  workspace.classList.add('inspector-hidden');
  toggleInspectorBtn.setAttribute('aria-expanded', 'false');
}

toggleInspectorBtn.addEventListener('click', () => {
  const hidden = workspace.classList.toggle('inspector-hidden');
  toggleInspectorBtn.setAttribute('aria-expanded', String(!hidden));
});

const roTotal = document.getElementById('ro-total')!;
const roTrim = document.getElementById('ro-trim')!;
const roSpine = document.getElementById('ro-spine')!;
const roPages = document.getElementById('ro-pages')!;

const sourceBadge = document.getElementById('source-badge')!;
const sourceName = document.getElementById('source-name')!;
const sourceHint = document.getElementById('source-hint')!;
const btnChoosePdf = document.getElementById('btn-choose-pdf') as HTMLButtonElement;
const btnHeaderPdf = document.getElementById('btn-header-pdf') as HTMLButtonElement;
const inputPdfFile = document.getElementById('input-pdf-file') as HTMLInputElement;
const groupBleed = document.getElementById('group-bleed')!;
const numBleed = document.getElementById('num-bleed') as HTMLInputElement;

const selMode = document.getElementById('sel-mode') as HTMLSelectElement;
const optModeFull = document.getElementById('opt-mode-full') as HTMLOptionElement;
const modeHint = document.getElementById('mode-hint')!;
const groupRangeSpec = document.getElementById('group-range-spec')!;
const txtRanges = document.getElementById('txt-ranges') as HTMLInputElement;
const btnApplyRanges = document.getElementById('btn-apply-ranges') as HTMLButtonElement;
const rangeSpecHint = document.getElementById('range-spec-hint')!;

const selRedacted = document.getElementById('sel-redacted') as HTMLSelectElement;
const chkMarkers = document.getElementById('chk-markers') as HTMLInputElement;
const groupRedacted = document.getElementById('group-redacted')!;
const groupMarkers = document.getElementById('group-markers')!;

const selBinding = document.getElementById('sel-binding') as HTMLSelectElement;
const selSpineShape = document.getElementById('sel-spine-shape') as HTMLSelectElement;
const selFinish = document.getElementById('sel-finish') as HTMLSelectElement;
const selPaper = document.getElementById('sel-paper') as HTMLSelectElement;
const spineSourceNote = document.getElementById('spine-source-note')!;

const numGoto = document.getElementById('num-goto') as HTMLInputElement;
const btnGoto = document.getElementById('btn-goto') as HTMLButtonElement;
const btnJumpGap = document.getElementById('btn-jump-gap') as HTMLButtonElement;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const btnCopyHtml = document.getElementById('btn-copy-html') as HTMLButtonElement;
const btnCopyJs = document.getElementById('btn-copy-js') as HTMLButtonElement;
const btnCopyJson = document.getElementById('btn-copy-json') as HTMLButtonElement;

const stageDropzone = document.getElementById('stage-dropzone')!;
const dropOverlay = document.getElementById('drop-overlay')!;
const presetBar = document.getElementById('preset-bar')!;

function setActivePresetButton(id: PresetId): void {
  presetBar.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.preset === id);
  });
}

function getReadableCount(cfg: BookConfig, total: number): number {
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

function updateReadouts(snap: BookStateSnapshot): void {
  const d = snap.dimensions;
  roTotal.textContent = `${d.pageCount} pp`;
  roTrim.textContent = `${d.widthMm.toFixed(0)} x ${d.heightMm.toFixed(0)} mm`;
  roSpine.textContent = formatMmAndInches(d.spineMm);

  const readable = getReadableCount(currentConfig, d.pageCount);
  roPages.textContent =
    currentConfig.pages.mode === 'full' && readable === d.pageCount
      ? `${d.pageCount} / ${d.pageCount} (full)`
      : `${readable} / ${d.pageCount}`;

  spineSourceNote.textContent =
    d.spineSource === 'explicit'
      ? `Text block: ${d.blockThicknessMm.toFixed(1)} mm. Explicit spine override: ${d.spineMm} mm. Change binding or paper to recalculate.`
      : `Text block: ${d.blockThicknessMm.toFixed(1)} mm. Calculated from ${d.pageCount} pages (${d.leafCount} leaves x ${d.paperCaliperMm} mm + boards).`;
}

function syncInspectorInputs(): void {
  const total = currentConfig.print.pageCount;
  const fullAvailable = hasFullPageSource(currentConfig.pages, total);

  if (!fullAvailable && currentConfig.pages.mode === 'full') {
    currentConfig.pages.mode = 'ranges';
  }

  const isRanges = currentConfig.pages.mode === 'ranges';
  const hasPdf = Boolean(activePdf && currentConfig.pages.renderPage === activePdf.renderPage);

  sourceBadge.classList.remove('is-live', 'is-sparse');
  if (hasPdf && activePdf) {
    sourceBadge.textContent = 'PDF Live';
    sourceBadge.classList.add('is-live');
    const layoutNote =
      activePdf.layout === 'spreads'
        ? ` (${activePdf.pdfPageCount} sheets split to ${activePdf.pageCount} pp)`
        : ` (${activePdf.pageCount} real pages)`;
    sourceName.textContent = `${activePdf.label}${layoutNote}`;
    sourceHint.textContent =
      activePdf.bleedMm > 0
        ? `Raw PDF page: ${activePdf.rawWidthMm.toFixed(0)} x ${activePdf.rawHeightMm.toFixed(0)} mm. Cropping ${activePdf.bleedMm} mm bleed. Zoom renders at 1600 px.`
        : 'Page count and trim size come directly from the PDF. Reading zoom renders at 1600 px.';
    groupBleed.hidden = false;
    numBleed.value = String(activePdf.bleedMm);
  } else if (activePresetId === 'paperback-cover') {
    sourceBadge.textContent = 'Procedural';
    sourceBadge.classList.add('is-sparse');
    sourceName.textContent = 'Generated cover and spine typography (no artwork URLs)';
    sourceHint.textContent =
      '184-page trade paperback geometry. Drop any PDF to stream real interior pages.';
    groupBleed.hidden = true;
  } else if (activePresetId === 'gated-320') {
    sourceBadge.textContent = 'Gated Pack';
    sourceBadge.classList.add('is-sparse');
    sourceName.textContent = '12 sample pages across the 184-page novel';
    sourceHint.textContent =
      'Demonstrates honest full-book spine math, fore-edge range markers, and interleaf gaps.';
    groupBleed.hidden = true;
  } else if (activeManifest) {
    const mp = activeManifest.pages;
    const baseW = mp.pageWidthPx ?? 740;
    const hiW = mp.hiResWidthPx ?? baseW;
    sourceBadge.textContent = 'WebP Full';
    sourceBadge.classList.add('is-live');
    sourceName.textContent = `manifest.json (${total} pp, two-tier WebP)`;
    sourceHint.textContent = `Pre-rendered ${baseW} px inline and ${hiW} px reading zoom tiers. Zero pdf.js loaded.`;
    groupBleed.hidden = true;
  } else {
    sourceBadge.textContent = 'Loading';
    sourceName.textContent = 'Loading specimen manifest.json...';
    sourceHint.textContent = 'Page count and trim dimensions come straight from manifest.json.';
    groupBleed.hidden = true;
  }

  optModeFull.disabled = !fullAvailable;
  optModeFull.textContent = fullAvailable
    ? `Full book (all ${total} real pages)`
    : 'Full book (not in gated pack)';
  selMode.value = currentConfig.pages.mode;

  if (fullAvailable) {
    modeHint.textContent = isRanges
      ? 'Only defined ranges are viewable; omitted spans show interleaf sheets.'
      : hasPdf
        ? `Every page (1 to ${total}) renders lazily from the PDF on demand.`
        : `Every page (1 to ${total}) streams on demand with progressive reading zoom.`;
  } else {
    const live = getReadableCount(currentConfig, total);
    modeHint.textContent =
      live > 0
        ? `Only ${live} sample pages exist in this gated preview while the full ${total}-page spine stays intact.`
        : 'Full book is locked because no interior pages are supplied. Drop a PDF to read inside.';
  }

  groupRangeSpec.hidden = !(isRanges && fullAvailable);
  if (fullAvailable && currentConfig.pages.ranges) {
    txtRanges.value = formatPageRanges(currentConfig.pages.ranges);
    const live = getReadableCount(currentConfig, total);
    rangeSpecHint.textContent = `${live} of ${total} real pages visible across ${currentConfig.pages.ranges.length} ${currentConfig.pages.ranges.length === 1 ? 'range' : 'ranges'}.`;
  }

  selRedacted.value = currentConfig.pages.redactedStyle ?? 'editorial-card';
  chkMarkers.checked = currentConfig.pages.foreEdgeMarkers ?? true;
  groupRedacted.hidden = !isRanges;
  groupMarkers.hidden = !isRanges || getReadableCount(currentConfig, total) === 0;
  btnJumpGap.hidden = !isRanges;

  selBinding.value = currentConfig.print.binding ?? 'casebound';
  selSpineShape.value = currentConfig.print.spineShape ?? 'flat';
  selFinish.value = currentConfig.cover.finish ?? 'cloth';
  selPaper.value = currentConfig.print.paper ?? 'coated-130';

  numGoto.max = String(total);
  if (Number(numGoto.value) > total) {
    numGoto.value = String(total);
  }
}

const mountEl = document.getElementById('book-mount')!;
const book = createBook(mountEl, {
  ...currentConfig,
  onStateChange: updateReadouts,
});

syncInspectorInputs();
updateReadouts(book.getState());

function pushConfigUpdate(): void {
  currentConfig.theme = buildTheme(stageTheme);
  book.updateConfig({
    ...currentConfig,
    onStateChange: updateReadouts,
  });
  syncInspectorInputs();
}

function disposeActivePdf(): void {
  if (activePdf) {
    void activePdf.dispose();
    activePdf = null;
  }
}

async function loadSpecimenPreset(): Promise<void> {
  const gen = ++loadGen;
  disposeActivePdf();

  if (cachedSpecimenManifest) {
    activeManifest = cachedSpecimenManifest.manifest;
    currentConfig = cloneConfig(cachedSpecimenManifest.config);
    currentConfig.pages.ranges = SPECIMEN_DEFAULT_RANGES.map((r) => ({ ...r }));
    pushConfigUpdate();
    return;
  }

  try {
    const loaded = await loadBookManifest(SPECIMEN_MANIFEST_URL, {
      jumps: SPECIMEN_FULL_JUMPS.map((j) => ({ ...j })),
      theme: buildTheme(stageTheme),
      ui: { minHeightPx: minStageHeight() },
      initialView: 'hero',
    });
    cachedSpecimenManifest = loaded;
    if (gen !== loadGen) return;
    activeManifest = loaded.manifest;
    currentConfig = cloneConfig(loaded.config);
    currentConfig.pages.ranges = SPECIMEN_DEFAULT_RANGES.map((r) => ({ ...r }));
    pushConfigUpdate();
  } catch (err) {
    if (gen !== loadGen) return;
    sourceBadge.textContent = 'Error';
    sourceBadge.classList.add('is-sparse');
    sourceName.textContent = SPECIMEN_MANIFEST_URL;
    sourceHint.textContent = err instanceof Error ? err.message : 'Unable to load manifest.';
  }
}

async function openUserPdfFile(file: File): Promise<void> {
  const gen = ++loadGen;
  sourceBadge.classList.remove('is-live', 'is-sparse');
  sourceBadge.textContent = 'Reading PDF';
  sourceName.textContent = `Opening ${file.name}...`;
  sourceHint.textContent = 'Streaming page index locally via File.slice() without uploading.';

  try {
    const lower = file.name.toLowerCase();
    const guessBleed = lower.includes('bleed') || lower.includes('press') ? 3 : 0;

    const pdf = await createPdfPageSource(file, {
      workerSrc: pdfWorkerUrl,
      bleedMm: guessBleed,
      layout: 'auto',
      rangeChunkSize: 262144,
    });

    if (gen !== loadGen) {
      await pdf.dispose();
      return;
    }

    disposeActivePdf();
    activePdf = pdf;
    activeManifest = null;
    activePresetId = 'custom-pdf';
    setActivePresetButton(activePresetId);
    currentConfig = makeCustomPdfConfig(pdf);
    pushConfigUpdate();
  } catch (err) {
    if (gen !== loadGen) return;
    const msg = err instanceof Error ? err.message : 'Unable to read PDF file.';
    sourceBadge.textContent = 'Error';
    sourceBadge.classList.add('is-sparse');
    sourceName.textContent = file.name;
    sourceHint.textContent = msg;
  }
}

void loadSpecimenPreset();

toggleThemeBtn.addEventListener('click', () => {
  stageTheme = stageTheme === 'light' ? 'dark' : 'light';
  const isDark = stageTheme === 'dark';
  if (isDark) {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
  toggleThemeBtn.setAttribute('aria-pressed', String(isDark));
  toggleThemeBtn.textContent = isDark ? 'Light stage' : 'Dark stage';
  pushConfigUpdate();
});

presetBar.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.preset as PresetId;
    activePresetId = id;
    setActivePresetButton(id);

    if (id === 'specimen-full') {
      void loadSpecimenPreset();
      return;
    }

    loadGen++;
    disposeActivePdf();
    activeManifest = null;
    if (id === 'gated-320') {
      currentConfig = makeGatedHardcoverConfig();
    } else if (id === 'paperback-cover') {
      currentConfig = makePaperbackConfig();
    }
    pushConfigUpdate();
  });
});

const triggerFilePicker = () => {
  inputPdfFile.value = '';
  inputPdfFile.click();
};
btnChoosePdf.addEventListener('click', triggerFilePicker);
btnHeaderPdf.addEventListener('click', triggerFilePicker);
inputPdfFile.addEventListener('change', () => {
  const file = inputPdfFile.files?.[0];
  if (file) void openUserPdfFile(file);
});

let dragDepth = 0;
stageDropzone.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  stageDropzone.classList.add('is-dragover');
  dropOverlay.hidden = false;
});
stageDropzone.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
stageDropzone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    stageDropzone.classList.remove('is-dragover');
    dropOverlay.hidden = true;
  }
});
stageDropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  stageDropzone.classList.remove('is-dragover');
  dropOverlay.hidden = true;
  const file = e.dataTransfer?.files?.[0];
  if (file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))) {
    void openUserPdfFile(file);
  }
});

numBleed.addEventListener('change', () => {
  if (!activePdf) return;
  const val = Number(numBleed.value);
  const { widthMm, heightMm } = activePdf.setBleedMm(Number.isFinite(val) ? val : 0);
  currentConfig.print.widthMm = widthMm;
  currentConfig.print.heightMm = heightMm;
  pushConfigUpdate();
});

selMode.addEventListener('change', () => {
  const next = selMode.value as ContentMode;
  const total = currentConfig.print.pageCount;
  if (next === 'full' && !hasFullPageSource(currentConfig.pages, total)) {
    selMode.value = 'ranges';
    return;
  }
  currentConfig.pages.mode = next;
  if (activePresetId === 'specimen-full' && hasFullPageSource(currentConfig.pages, total)) {
    if (next === 'full') {
      currentConfig.jumps = SPECIMEN_FULL_JUMPS.map((j) => ({ ...j }));
    } else {
      if (!currentConfig.pages.ranges || currentConfig.pages.ranges.length === 0) {
        currentConfig.pages.ranges = SPECIMEN_DEFAULT_RANGES.map((r) => ({ ...r }));
      }
      currentConfig.jumps = makeJumpsForRanges(currentConfig.pages.ranges);
    }
  } else if (activePresetId === 'custom-pdf' && activePdf) {
    currentConfig.jumps =
      next === 'full'
        ? makeJumpsForPdf(total)
        : makeJumpsForRanges(currentConfig.pages.ranges ?? []);
  }
  pushConfigUpdate();
});

function applyRangeInput(): void {
  const total = currentConfig.print.pageCount;
  if (!hasFullPageSource(currentConfig.pages, total)) return;
  const parsed = parsePageRanges(txtRanges.value, total);
  currentConfig.pages.ranges = parsed;
  currentConfig.jumps = makeJumpsForRanges(parsed);
  pushConfigUpdate();
}

btnApplyRanges.addEventListener('click', applyRangeInput);
txtRanges.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyRangeInput();
  }
});

selRedacted.addEventListener('change', () => {
  currentConfig.pages.redactedStyle = selRedacted.value as RedactedStyle;
  pushConfigUpdate();
});

chkMarkers.addEventListener('change', () => {
  currentConfig.pages.foreEdgeMarkers = chkMarkers.checked;
  pushConfigUpdate();
});

selBinding.addEventListener('change', () => {
  currentConfig.print.binding = selBinding.value as BindingType;
  delete currentConfig.print.spineMm;
  pushConfigUpdate();
});

selSpineShape.addEventListener('change', () => {
  currentConfig.print.spineShape = selSpineShape.value as SpineShape;
  pushConfigUpdate();
});

selFinish.addEventListener('change', () => {
  currentConfig.cover.finish = selFinish.value as CoverFinish;
  pushConfigUpdate();
});

selPaper.addEventListener('change', () => {
  currentConfig.print.paper = selPaper.value as PaperPreset;
  delete currentConfig.print.spineMm;
  pushConfigUpdate();
});

function jumpToNumberedPage(): void {
  const total = currentConfig.print.pageCount;
  const raw = Math.round(Number(numGoto.value));
  const page = Math.max(1, Math.min(total, Number.isFinite(raw) ? raw : 1));
  numGoto.value = String(page);
  book.open(page);
  stageDropzone.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

btnGoto.addEventListener('click', jumpToNumberedPage);
numGoto.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    jumpToNumberedPage();
  }
});

btnJumpGap.addEventListener('click', () => {
  if (currentConfig.pages.mode !== 'ranges') return;
  const total = currentConfig.print.pageCount;
  const ranges = currentConfig.pages.ranges ?? SPECIMEN_DEFAULT_RANGES;
  let target = Math.min(total, Math.max(1, Math.round(total * 0.2)));
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let cursor = 1;
  for (const r of sorted) {
    if (r.start - cursor >= 4) {
      target = Math.floor((cursor + r.start - 1) / 2);
      break;
    }
    cursor = Math.max(cursor, r.end + 1);
  }
  book.open(target);
});

btnReset.addEventListener('click', () => {
  if (activePresetId === 'specimen-full' && cachedSpecimenManifest) {
    currentConfig = cloneConfig(cachedSpecimenManifest.config);
    currentConfig.pages.ranges = SPECIMEN_DEFAULT_RANGES.map((r) => ({ ...r }));
  } else if (activePresetId === 'gated-320') {
    currentConfig = makeGatedHardcoverConfig();
  } else if (activePresetId === 'paperback-cover') {
    currentConfig = makePaperbackConfig();
  } else if (activePresetId === 'custom-pdf' && activePdf) {
    activePdf.setBleedMm(0);
    currentConfig = makeCustomPdfConfig(activePdf);
  }
  pushConfigUpdate();
});

function toPortableUrl(url?: string): string | undefined {
  if (!url) return url;
  const origin = window.location.origin;
  if (origin && url.startsWith(origin + '/')) {
    return '.' + url.slice(origin.length);
  }
  return url;
}

function portableCover(cover: BookConfig['cover']): BookConfig['cover'] {
  return {
    ...cover,
    front: toPortableUrl(cover.front),
    spine: toPortableUrl(cover.spine),
    back: toPortableUrl(cover.back),
  };
}

function buildHtmlSnippet(): string {
  const p = currentConfig.print;
  const c = portableCover(currentConfig.cover);
  const attrs: string[] = [];
  if (activePresetId === 'specimen-full') {
    attrs.push('src="/books/treasure-island/manifest.json"');
  } else {
    attrs.push(`title="${currentConfig.title.replace(/"/g, '&quot;')}"`);
    if (currentConfig.author)
      attrs.push(`author="${currentConfig.author.replace(/"/g, '&quot;')}"`);
    if (c.front) attrs.push(`front="${c.front}"`);
    attrs.push(`pages="${p.pageCount}"`);
    attrs.push(`width-mm="${Math.round(p.widthMm)}"`);
    attrs.push(`height-mm="${Math.round(p.heightMm)}"`);
  }
  if (p.binding) attrs.push(`binding="${p.binding}"`);
  if (p.spineShape) attrs.push(`spine-shape="${p.spineShape}"`);
  if (p.paper) attrs.push(`paper="${p.paper}"`);
  if (c.finish) attrs.push(`finish="${c.finish}"`);
  if (currentConfig.pages.mode === 'ranges') {
    attrs.push('mode="ranges"');
    if (currentConfig.pages.redactedStyle) {
      attrs.push(`redacted-style="${currentConfig.pages.redactedStyle}"`);
    }
  }
  if (stageTheme === 'dark') attrs.push('theme="dark"');

  return `<script type="module" src="https://esm.sh/casebound@0.1.0/element?deps=three@0.187.0"></script>\n<casebound-book\n  ${attrs.join('\n  ')}\n></casebound-book>`;
}

function buildJsSnippet(): string {
  if (activePresetId === 'specimen-full') {
    const overrides = {
      print: {
        binding: currentConfig.print.binding,
        spineShape: currentConfig.print.spineShape,
        paper: currentConfig.print.paper,
      },
      cover: { finish: currentConfig.cover.finish },
      mode: currentConfig.pages.mode,
      ...(currentConfig.pages.mode === 'ranges'
        ? { redactedStyle: currentConfig.pages.redactedStyle }
        : {}),
      ...(stageTheme === 'dark' ? { theme: { mode: 'dark' as const } } : {}),
    };
    return `import { createBook, loadBookManifest } from 'casebound';\n\nconst { config } = await loadBookManifest('/books/treasure-island/manifest.json', ${JSON.stringify(overrides, null, 2)});\n\nconst book = createBook(document.getElementById('book'), config);`;
  }

  const serializable = {
    title: currentConfig.title,
    author: currentConfig.author,
    print: currentConfig.print,
    cover: portableCover(currentConfig.cover),
    pages: {
      mode: currentConfig.pages.mode,
      ranges: currentConfig.pages.ranges,
      redactedStyle: currentConfig.pages.redactedStyle,
      foreEdgeMarkers: currentConfig.pages.foreEdgeMarkers,
    },
    ...(stageTheme === 'dark' ? { theme: { mode: 'dark' as const } } : {}),
  };
  return `import { createBook } from 'casebound';\n\nconst book = createBook(document.getElementById('book'), ${JSON.stringify(serializable, null, 2)});`;
}

async function copyWithFeedback(
  btn: HTMLButtonElement,
  text: string,
  promptLabel: string,
): Promise<void> {
  const prev = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
    setTimeout(() => {
      btn.textContent = prev || 'Copy';
    }, 1600);
  } catch {
    window.prompt(promptLabel, text);
  }
}

btnCopyHtml.addEventListener('click', () => {
  void copyWithFeedback(btnCopyHtml, buildHtmlSnippet(), 'Copy <casebound-book> HTML:');
});

btnCopyJs.addEventListener('click', () => {
  void copyWithFeedback(btnCopyJs, buildJsSnippet(), 'Copy JavaScript snippet:');
});

btnCopyJson.addEventListener('click', () => {
  const serializable = {
    ...currentConfig,
    cover: portableCover(currentConfig.cover),
    pages: {
      ...currentConfig.pages,
      pageUrlTemplate:
        typeof currentConfig.pages.pageUrlTemplate === 'string'
          ? toPortableUrl(currentConfig.pages.pageUrlTemplate)
          : undefined,
      hiResPageUrlTemplate:
        typeof currentConfig.pages.hiResPageUrlTemplate === 'string'
          ? toPortableUrl(currentConfig.pages.hiResPageUrlTemplate)
          : undefined,
      renderPage: undefined,
      pdfSource: activePdf ? activePdf.label : undefined,
      bleedMm: activePdf ? activePdf.bleedMm : undefined,
    },
  };
  void copyWithFeedback(
    btnCopyJson,
    JSON.stringify(serializable, null, 2),
    'Copy BookConfig JSON:',
  );
});
