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
  type PaperPreset,
  type RedactedStyle,
  type SpineShape,
  type ThemeMode,
} from '../lib';
import { createPdfPageSource, type PdfBookSource } from '../lib/pdf-source';
import {
  SPECIMEN_DEFAULT_RANGES,
  SPECIMEN_FULL_JUMPS,
  SPECIMEN_MANIFEST_URL,
  buildTheme,
  cloneConfig,
  getReadableCount,
  makeBootShellConfig,
  makeCustomPdfConfig,
  makeGatedHardcoverConfig,
  makeJumpsForPdf,
  makeJumpsForRanges,
  makePaperbackConfig,
  minStageHeight,
  type PresetId,
} from './presets';
import { buildHtmlSnippet, buildJsSnippet, buildJsonSnippet, copyWithFeedback } from './snippets';

let stageTheme: ThemeMode = 'light';
let activePresetId: PresetId = 'specimen-full';
let activePdf: PdfBookSource | null = null;
let activeManifest: BookManifest | null = null;
let cachedSpecimenManifest: { config: BookConfig; manifest: BookManifest } | null = null;
let currentConfig: BookConfig = makeBootShellConfig(stageTheme);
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
      'Demonstrates full-book spine math, fore-edge range markers, and placeholder gaps.';
    groupBleed.hidden = true;
  } else if (activeManifest) {
    const mp = activeManifest.pages;
    const baseW = mp.pageWidthPx ?? 740;
    const hiW = mp.hiResWidthPx ?? baseW;
    sourceBadge.textContent = 'WebP Full';
    sourceBadge.classList.add('is-live');
    sourceName.textContent = `manifest.json (${total} pp, two-tier WebP)`;
    sourceHint.textContent = `Pre-rendered ${baseW} px inline and ${hiW} px reading zoom tiers (no pdf.js loaded).`;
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
      ? 'Only defined ranges are viewable; omitted spans show placeholder sheets.'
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
    currentConfig = makeCustomPdfConfig(pdf, stageTheme);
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
      currentConfig = makeGatedHardcoverConfig(stageTheme);
    } else if (id === 'paperback-cover') {
      currentConfig = makePaperbackConfig(stageTheme);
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
    currentConfig = makeGatedHardcoverConfig(stageTheme);
  } else if (activePresetId === 'paperback-cover') {
    currentConfig = makePaperbackConfig(stageTheme);
  } else if (activePresetId === 'custom-pdf' && activePdf) {
    activePdf.setBleedMm(0);
    currentConfig = makeCustomPdfConfig(activePdf, stageTheme);
  }
  pushConfigUpdate();
});

btnCopyHtml.addEventListener('click', () => {
  void copyWithFeedback(
    btnCopyHtml,
    buildHtmlSnippet(currentConfig, activePresetId, stageTheme),
    'Copy <casebound-book> HTML:',
  );
});

btnCopyJs.addEventListener('click', () => {
  void copyWithFeedback(
    btnCopyJs,
    buildJsSnippet(currentConfig, activePresetId, stageTheme),
    'Copy JavaScript snippet:',
  );
});

btnCopyJson.addEventListener('click', () => {
  void copyWithFeedback(
    btnCopyJson,
    buildJsonSnippet(currentConfig, activePdf),
    'Copy BookConfig JSON:',
  );
});

const footerYear = document.getElementById('footer-year');
if (footerYear) {
  footerYear.textContent = String(new Date().getFullYear());
}
