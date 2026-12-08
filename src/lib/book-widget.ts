import type {
  BookConfig,
  BookController,
  BookStateSnapshot,
  CameraPreset,
  JumpPreset,
} from './types.js';
import { resolveBookDimensions } from './binding.js';
import { createRangeResolver } from './ranges.js';
import { BookScene } from './book-scene.js';
import { ICONS } from './icons.js';
import widgetCss from './styles.css?inline';

const STYLE_ID = 'casebound-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = widgetCss;
  document.head.appendChild(style);
}

let cachedWebGLSupport: boolean | null = null;

function hasWebGLSupport(): boolean {
  if (cachedWebGLSupport !== null) return cachedWebGLSupport;
  if (typeof document === 'undefined') return false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    cachedWebGLSupport = Boolean(gl);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return cachedWebGLSupport;
  } catch {
    cachedWebGLSupport = false;
    return false;
  }
}

function makeBubble(
  initialIcon: string,
  initialLabel: string,
): {
  btn: HTMLButtonElement;
  icon: HTMLSpanElement;
  tip: HTMLSpanElement;
  set: (icon: string, label: string) => void;
} {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'cb-bubble';
  btn.setAttribute('aria-label', initialLabel);

  const icon = document.createElement('span');
  icon.className = 'cb-bubble-icon';
  icon.innerHTML = initialIcon;

  const tip = document.createElement('span');
  tip.className = 'cb-tip';
  tip.setAttribute('role', 'tooltip');
  tip.textContent = initialLabel;

  btn.append(icon, tip);

  let curIcon = initialIcon;
  let curLabel = initialLabel;
  return {
    btn,
    icon,
    tip,
    set(nextIcon: string, nextLabel: string) {
      if (nextIcon !== curIcon) {
        curIcon = nextIcon;
        icon.innerHTML = nextIcon;
      }
      if (nextLabel !== curLabel) {
        curLabel = nextLabel;
        btn.setAttribute('aria-label', nextLabel);
        tip.textContent = nextLabel;
      }
    },
  };
}

/**
 * Mounts an interactive 3D book object with two floating left icon bubbles (Open/Close,
 * Flip front/back when closed, live 3D Zoom/Exit zoom when open), a single floating
 * Highlights + scrubber dock below the book when open or zoomed, and progressive hi-res 3D zoom.
 */
export function createBook(container: HTMLElement, initialConfig: BookConfig): BookController {
  if (initialConfig.ui?.skipStyleInjection !== true) {
    ensureStyles();
  }
  let config = initialConfig;
  let disposed = false;
  let scene: BookScene | null = null;
  let lazyObserver: IntersectionObserver | null = null;
  let sceneBooted = false;
  let hintDismissed = false;
  let isZoomed = false;
  let isClosingZoom = false;
  let zoomAnimTimer: number | null = null;
  let coverRevealTimer: number | null = null;
  let usePosterFallback = !hasWebGLSupport();
  let prevBodyOverflow = '';
  let lastTriggerFocus: HTMLElement | null = null;
  // Saved inline rects relative to stagePlaceholder so exiting zoom glides straight back to the exact seat.
  let savedInlineSpread: {
    relCx: number;
    relCy: number;
    width: number;
    height: number;
    rootW: number;
  } | null = null;
  let savedInlineDock: { relCx: number; relCy: number } | null = null;

  // Fallback state used only if WebGL is unavailable.
  let fallbackDims = resolveBookDimensions(config.print);
  let fallbackResolver = createRangeResolver(config.pages, fallbackDims.pageCount);
  let fallbackSpread = fallbackResolver.getFirstSpread();
  let fallbackOpen = false;
  let fallbackView: CameraPreset = config.initialView ?? 'hero';

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function getFirstHighlightPage(): number | undefined {
    const first = (config.jumps ?? []).find(
      (j) => typeof j.page === 'number' && Number.isFinite(j.page),
    );
    return first?.page;
  }

  // Root DOM scaffold. Empty title suppresses inherited native tooltips from `<casebound-book title="...">`.
  container.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'cb-root';
  root.title = '';

  const stagePlaceholder = document.createElement('div');
  stagePlaceholder.className = 'cb-stage-placeholder';
  stagePlaceholder.hidden = true;

  const stage = document.createElement('div');
  stage.className = 'cb-stage';
  stage.tabIndex = 0;
  stage.setAttribute('role', 'region');

  const canvasHost = document.createElement('div');
  canvasHost.className = 'cb-canvas-host';
  stage.appendChild(canvasHost);

  const poster = document.createElement('div');
  poster.className = 'cb-poster';
  const posterImg = document.createElement('img');
  posterImg.alt = `Cover of ${config.title}`;
  poster.appendChild(posterImg);
  const posterNote = document.createElement('span');
  posterNote.className = 'cb-poster-note';
  poster.appendChild(posterNote);
  stage.appendChild(poster);

  // Floating vertical column of icon bubbles along left side of book.
  const rail = document.createElement('div');
  rail.className = 'cb-rail';
  rail.setAttribute('role', 'toolbar');
  rail.setAttribute('aria-label', 'Book controls');
  rail.setAttribute('aria-orientation', 'vertical');

  const bubbleOpen = makeBubble(ICONS.bookOpen, 'Open book');
  bubbleOpen.btn.classList.add('is-primary');
  bubbleOpen.btn.dataset.action = 'toggle-open';

  const bubbleSecondary = makeBubble(ICONS.flipCover, 'Flip to back');
  bubbleSecondary.btn.dataset.action = 'secondary';

  rail.append(bubbleOpen.btn, bubbleSecondary.btn);
  stage.appendChild(rail);

  const hintEl = document.createElement('div');
  hintEl.className = 'cb-hint';
  hintEl.textContent = 'Drag to rotate, click cover to open';
  stage.appendChild(hintEl);

  const gapBanner = document.createElement('div');
  gapBanner.className = 'cb-gap-banner';
  gapBanner.hidden = true;
  stage.appendChild(gapBanner);

  root.append(stage, stagePlaceholder);

  // Inline floating Highlights + scrubber dock shell (collapsed when book is closed).
  const dockShell = document.createElement('div');
  dockShell.className = 'cb-dock-shell';
  const dockShellInner = document.createElement('div');
  dockShellInner.className = 'cb-dock-shell-inner';

  const dock = document.createElement('div');
  dock.className = 'cb-dock';
  dock.setAttribute('role', 'region');
  dock.setAttribute('aria-label', 'Highlights and page navigation');

  const dockNav = document.createElement('div');
  dockNav.className = 'cb-dock-nav';

  const btnPrev = document.createElement('button');
  btnPrev.type = 'button';
  btnPrev.className = 'cb-nav-btn';
  btnPrev.setAttribute('aria-label', 'Previous spread');
  btnPrev.innerHTML = ICONS.chevLeft;

  const scrubTrack = document.createElement('div');
  scrubTrack.className = 'cb-scrubber-track';
  scrubTrack.tabIndex = 0;
  scrubTrack.setAttribute('role', 'slider');
  scrubTrack.setAttribute('aria-label', 'Book page scrubber');

  const scrubSegLayer = document.createElement('div');
  const scrubThumb = document.createElement('div');
  scrubThumb.className = 'cb-scrubber-thumb';
  const scrubTip = document.createElement('div');
  scrubTip.className = 'cb-scrubber-tip';
  scrubTrack.append(scrubSegLayer, scrubThumb, scrubTip);

  const dockFolio = document.createElement('span');
  dockFolio.className = 'cb-dock-folio';

  const btnNext = document.createElement('button');
  btnNext.type = 'button';
  btnNext.className = 'cb-nav-btn';
  btnNext.setAttribute('aria-label', 'Next spread');
  btnNext.innerHTML = ICONS.chevRight;

  // Inline magnification controls shown inside the single dock nav row only while zoomed.
  const dockZoom = document.createElement('div');
  dockZoom.className = 'cb-dock-zoom';
  dockZoom.hidden = true;

  const zOut = document.createElement('button');
  zOut.type = 'button';
  zOut.className = 'cb-zbtn';
  zOut.setAttribute('aria-label', 'Zoom out');
  zOut.innerHTML = ICONS.minus;

  const zPct = document.createElement('button');
  zPct.type = 'button';
  zPct.className = 'cb-zbtn';
  zPct.setAttribute('aria-label', 'Reset zoom to fit');
  zPct.textContent = '100%';

  const zIn = document.createElement('button');
  zIn.type = 'button';
  zIn.className = 'cb-zbtn';
  zIn.setAttribute('aria-label', 'Zoom in closer');
  zIn.innerHTML = ICONS.plus;

  dockZoom.append(zOut, zPct, zIn);
  dockNav.append(btnPrev, scrubTrack, dockFolio, btnNext, dockZoom);

  const jumpsEl = document.createElement('div');
  jumpsEl.className = 'cb-jumps';
  jumpsEl.setAttribute('role', 'group');
  jumpsEl.setAttribute('aria-label', 'Book highlights');

  dock.append(dockNav, jumpsEl);
  dockShellInner.appendChild(dock);
  dockShell.appendChild(dockShellInner);
  root.appendChild(dockShell);

  container.appendChild(root);

  // Full-viewport backdrop portal attached directly to document.body when zoomed
  // (flex column: live 3D book stage on top, always-visible Highlights dock below).
  const zoomPortal = document.createElement('div');
  zoomPortal.className = 'cb-zoom-portal';
  zoomPortal.setAttribute('role', 'dialog');
  zoomPortal.setAttribute('aria-modal', 'true');
  zoomPortal.setAttribute('aria-label', `Reading view of ${config.title}`);
  zoomPortal.hidden = true;

  const zoomDockSlot = document.createElement('div');
  zoomDockSlot.className = 'cb-zoom-dock-slot';
  zoomPortal.appendChild(zoomDockSlot);
  document.body.appendChild(zoomPortal);

  const jumpButtons: Array<{ preset: JumpPreset; el: HTMLButtonElement }> = [];

  function setVar(name: string, val: string | undefined): void {
    if (val) {
      root.style.setProperty(name, val);
      zoomPortal.style.setProperty(name, val);
    } else {
      root.style.removeProperty(name);
      zoomPortal.style.removeProperty(name);
    }
  }

  function applyThemeAndChrome(): void {
    const t = config.theme ?? {};
    const ui = config.ui ?? {};
    const isDark = t.mode === 'dark';

    if (isDark) {
      root.dataset.cbTheme = 'dark';
      zoomPortal.dataset.cbTheme = 'dark';
    } else {
      delete root.dataset.cbTheme;
      delete zoomPortal.dataset.cbTheme;
    }

    setVar('--cb-accent', t.accentColor);
    setVar('--cb-surface', t.uiSurface);
    // Keep dark-mode chrome independent of warm interior paperColor unless explicitly overridden.
    setVar('--cb-surface-card', t.uiSurfaceCard ?? (isDark ? undefined : t.paperColor));
    setVar('--cb-text', t.uiText);
    setVar('--cb-muted', t.uiMuted);
    setVar('--cb-border', t.uiBorder);
    setVar('--cb-font-ui', t.uiFont);
    setVar('--cb-font-display', t.displayFont);
    setVar('--cb-stage-bg', t.stageBg);
    setVar('--cb-min-h', ui.minHeightPx ? `${ui.minHeightPx}px` : undefined);

    if (usePosterFallback || (ui.lazy === true && !sceneBooted)) {
      const posterSrc = config.cover.poster ?? config.cover.front;
      if (posterSrc) {
        if (posterImg.getAttribute('src') !== posterSrc) {
          posterImg.src = posterSrc;
        }
        posterImg.hidden = false;
      } else {
        posterImg.hidden = true;
      }
    } else {
      posterImg.hidden = true;
    }
    posterImg.alt = `Cover of ${config.title}`;
    zoomPortal.setAttribute('aria-label', `Reading view of ${config.title}`);

    rail.hidden = ui.showToolbar === false;
    hintEl.hidden = ui.showHint === false;

    const showScrub = ui.showScrubber !== false;
    scrubTrack.hidden = !showScrub;
    dockNav.hidden = ui.showToolbar === false && !showScrub;

    rebuildJumpButtons();
    rebuildScrubberSegments();
  }

  function getVisibleDockJumps(): JumpPreset[] {
    const raw = config.jumps ?? [];
    // Open-book floating dock focuses on page highlights & interior shortcuts
    // (closed cover / back flipping lives on the left floating bubble rail).
    const interior = raw.filter(
      (j) =>
        j.page !== undefined ||
        (j.open !== false && j.view !== 'hero' && j.view !== 'front' && j.view !== 'back'),
    );
    return interior;
  }

  function rebuildJumpButtons(): void {
    jumpsEl.innerHTML = '';
    jumpButtons.length = 0;
    const ui = config.ui ?? {};
    const list = getVisibleDockJumps();
    const showJumps = (ui.showJumps ?? list.length > 0) && list.length > 0;
    jumpsEl.hidden = !showJumps;
    jumpsEl.classList.toggle('has-divider', showJumps && !dockNav.hidden);
    if (!showJumps) return;

    const makeBtn = (preset: JumpPreset): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cb-jump-btn${preset.primary ? ' is-accent' : ''}`;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        dismissHint();
        if (preset.page !== undefined) {
          controller.open(preset.page);
        } else if (preset.open === true) {
          controller.open();
          if (preset.view) controller.setView(preset.view);
        } else if (preset.open === false) {
          controller.close(preset.view ?? 'hero');
        } else if (preset.view) {
          controller.setView(preset.view);
        }
      });
      jumpButtons.push({ preset, el: btn });
      return btn;
    };

    const hasExplicitGroup = list.some((p) => Boolean(p.group?.trim()));
    const sections: Array<{ name: string; items: JumpPreset[] }> = [];
    for (const preset of list) {
      const name = preset.group?.trim() || (hasExplicitGroup ? '' : 'Highlights');
      const last = sections[sections.length - 1];
      if (last && last.name === name) {
        last.items.push(preset);
      } else {
        sections.push({ name, items: [preset] });
      }
    }

    for (const sec of sections) {
      const wrap = document.createElement('div');
      wrap.className = 'cb-jump-group';
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-label', sec.name || 'Book shortcuts');
      if (sec.name) {
        const lbl = document.createElement('span');
        lbl.className = 'cb-jump-group-label';
        lbl.textContent = sec.name;
        wrap.appendChild(lbl);
      }
      const row = document.createElement('div');
      row.className = 'cb-jump-row';
      for (const preset of sec.items) {
        row.appendChild(makeBtn(preset));
      }
      wrap.appendChild(row);
      jumpsEl.appendChild(wrap);
    }
  }

  function rebuildScrubberSegments(): void {
    scrubSegLayer.innerHTML = '';
    const resolver = scene ? scene.getResolver() : fallbackResolver;
    const total = resolver.pageCount;
    const isRanges = resolver.mode === 'ranges';
    scrubTrack.classList.toggle('is-ranges', isRanges);
    scrubTrack.classList.toggle('is-full', !isRanges);
    scrubTrack.setAttribute('aria-valuemin', '1');
    scrubTrack.setAttribute('aria-valuemax', String(total));

    for (const r of resolver.ranges) {
      const seg = document.createElement('div');
      seg.className = 'cb-scrubber-seg';
      const leftPct = ((r.start - 1) / total) * 100;
      const widthPct = ((r.end - r.start + 1) / total) * 100;
      seg.style.left = `${leftPct}%`;
      seg.style.width = `${widthPct}%`;
      scrubSegLayer.appendChild(seg);
    }
  }

  function dismissHint(): void {
    if (hintDismissed) return;
    hintDismissed = true;
    hintEl.classList.add('is-gone');
  }

  function formatCompactFolio(snap: BookStateSnapshot): string {
    const sp = snap.spread;
    if (!sp.isReadable && sp.gap) {
      return `pp. ${sp.gap.start} to ${sp.gap.end} (omitted)`;
    }
    if (sp.leftPage > 0 && sp.rightPage > 0) {
      return `pp. ${sp.leftPage} to ${sp.rightPage}`;
    }
    const only = sp.leftPage || sp.rightPage || 1;
    return `p. ${only}`;
  }

  function syncDockPlacement(hasDockContent: boolean, isOpen: boolean): void {
    if (isZoomed) {
      if (dock.parentNode !== zoomDockSlot) {
        zoomDockSlot.appendChild(dock);
      }
      zoomDockSlot.hidden = !(isOpen && hasDockContent);
      dockShell.classList.remove('is-visible');
    } else {
      if (dock.parentNode !== dockShellInner) {
        dockShellInner.appendChild(dock);
      }
      zoomDockSlot.hidden = true;
      dockShell.classList.toggle('is-visible', isOpen && hasDockContent);
    }
  }

  function syncUi(snap: BookStateSnapshot): void {
    const resolver = scene ? scene.getResolver() : fallbackResolver;
    const skip = snap.redactedStyle === 'skip';
    const hasPrev = snap.isOpen && Boolean(resolver.getPrevSpread(snap.spread.leftPage, skip));
    const hasNext = snap.isOpen && Boolean(resolver.getNextSpread(snap.spread.leftPage, skip));
    const canZoom = config.ui?.enableLightbox !== false && Boolean(scene);

    // Bubble 1: Open / Close (hidden in Zoom mode where Exit zoom returns directly to prior state).
    bubbleOpen.btn.hidden = isZoomed;
    if (snap.isOpen) {
      bubbleOpen.set(ICONS.bookClose, 'Close book');
      bubbleOpen.btn.classList.remove('is-primary');
    } else {
      bubbleOpen.set(ICONS.bookOpen, 'Open book');
      bubbleOpen.btn.classList.add('is-primary');
    }

    // Bubble 2: Flip cover (closed) -> Zoom (open inline) -> Exit zoom (zoomed).
    if (!snap.isOpen) {
      bubbleSecondary.btn.hidden = false;
      bubbleSecondary.btn.classList.toggle('is-active', snap.facingBack);
      bubbleSecondary.btn.setAttribute('aria-pressed', String(snap.facingBack));
      bubbleSecondary.set(
        ICONS.flipCover,
        snap.facingBack ? 'Flip to front cover' : 'Flip to back cover',
      );
    } else if (isZoomed) {
      bubbleSecondary.btn.hidden = false;
      bubbleSecondary.btn.classList.remove('is-active');
      bubbleSecondary.btn.setAttribute('aria-pressed', 'true');
      bubbleSecondary.set(ICONS.zoomOut, 'Exit zoom (Esc)');
    } else {
      bubbleSecondary.btn.hidden = !canZoom;
      bubbleSecondary.btn.classList.remove('is-active');
      bubbleSecondary.btn.setAttribute('aria-pressed', 'false');
      bubbleSecondary.set(ICONS.zoomIn, 'Zoom to read');
    }

    // Single floating bottom dock (hidden when closed; always visible cleanly below the book when open or zoomed).
    const hasDockContent = !dockNav.hidden || !jumpsEl.hidden;
    syncDockPlacement(hasDockContent, snap.isOpen);

    // Unified nav row inside the single floating dock.
    const folioText = formatCompactFolio(snap);
    btnPrev.disabled = !hasPrev;
    btnNext.disabled = !hasNext;
    dockFolio.textContent = folioText;

    dockZoom.hidden = !(isZoomed && snap.isOpen);
    if (!dockZoom.hidden) {
      const pct = Math.max(85, Math.min(320, Math.round(snap.zoomFactor * 100)));
      zPct.textContent = `${pct}%`;
      zOut.disabled = snap.zoomFactor <= 0.95;
      zIn.disabled = snap.zoomFactor >= 3.1;
    }

    // Proportional scrubber thumb sync.
    const pctPos = Math.max(0.5, Math.min(99.5, snap.spread.progress * 100));
    scrubThumb.style.left = `${pctPos}%`;
    scrubTrack.setAttribute(
      'aria-valuenow',
      String(Math.max(1, snap.spread.leftPage || snap.spread.rightPage || 1)),
    );

    // Ephemeral hint copy.
    if (!hintDismissed) {
      hintEl.textContent = snap.isOpen
        ? canZoom
          ? 'Drag to tilt, click page edge to turn, double-click to zoom'
          : 'Drag to tilt, click page edge to turn'
        : 'Drag to rotate, click cover to open';
    }

    // Contextual redacted-gap floating banner inside stage.
    if (snap.isOpen && !snap.spread.isReadable && snap.spread.gap) {
      const g = snap.spread.gap;
      gapBanner.innerHTML = '';
      const txt = document.createElement('span');
      txt.className = 'cb-gap-text';
      txt.textContent = `pp. ${g.start} to ${g.end} omitted (${g.omittedCount} pp)`;
      gapBanner.appendChild(txt);

      if (g.prevReadablePage !== null) {
        const bPrev = document.createElement('button');
        bPrev.type = 'button';
        bPrev.className = 'cb-gap-btn';
        bPrev.textContent = g.prevLabel ? `← ${g.prevLabel}` : `← p. ${g.prevReadablePage}`;
        bPrev.addEventListener('click', () => controller.goToPage(g.prevReadablePage!));
        gapBanner.appendChild(bPrev);
      }
      if (g.nextReadablePage !== null) {
        const bNext = document.createElement('button');
        bNext.type = 'button';
        bNext.className = 'cb-gap-btn is-primary';
        bNext.textContent = g.nextLabel ? `${g.nextLabel} →` : `p. ${g.nextReadablePage} →`;
        bNext.addEventListener('click', () => controller.goToPage(g.nextReadablePage!));
        gapBanner.appendChild(bNext);
      }
      gapBanner.hidden = false;
    } else {
      gapBanner.hidden = true;
    }

    // Active highlight pill state.
    for (const { preset, el } of jumpButtons) {
      let active = false;
      if (preset.page !== undefined) {
        active =
          snap.isOpen &&
          (snap.spread.leftPage === preset.page ||
            snap.spread.rightPage === preset.page ||
            resolver.alignLeftPage(preset.page) === snap.spread.leftPage);
      } else if (preset.view) {
        active = snap.isOpen ? snap.view === preset.view : snap.view === preset.view;
      }
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-pressed', String(active));
    }

    config.onStateChange?.(snap);
  }

  // --- Scrubber pointer & keyboard navigation ---
  let scrubbing = false;
  let lastScrubPage = -1;

  function pageFromScrubEvent(clientX: number): number {
    const rect = scrubTrack.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const total = (scene ? scene.getResolver() : fallbackResolver).pageCount;
    return Math.max(1, Math.min(total, Math.round(1 + frac * (total - 1))));
  }

  function showScrubTip(page: number): void {
    const resolver = scene ? scene.getResolver() : fallbackResolver;
    const sp = resolver.getSpread(page);
    const pct = Math.max(5, Math.min(95, ((page - 1) / Math.max(1, resolver.pageCount - 1)) * 100));
    scrubTip.style.left = `${pct}%`;
    scrubTip.textContent = sp.isReadable
      ? sp.title
        ? `${sp.title} (p. ${page})`
        : `p. ${page}`
      : `p. ${page} (omitted)`;
    scrubTip.classList.add('is-visible');
  }

  scrubTrack.addEventListener('pointerdown', (e) => {
    dismissHint();
    scrubbing = true;
    scrubTrack.setPointerCapture(e.pointerId);
    const pg = pageFromScrubEvent(e.clientX);
    lastScrubPage = pg;
    showScrubTip(pg);
  });

  scrubTrack.addEventListener('pointermove', (e) => {
    const pg = pageFromScrubEvent(e.clientX);
    if (scrubbing) {
      lastScrubPage = pg;
      showScrubTip(pg);
      const total = (scene ? scene.getResolver() : fallbackResolver).pageCount;
      scrubThumb.style.left = `${((pg - 1) / Math.max(1, total - 1)) * 100}%`;
    } else {
      showScrubTip(pg);
    }
  });

  const finishScrub = (e: PointerEvent) => {
    if (!scrubbing) return;
    scrubbing = false;
    if (scrubTrack.hasPointerCapture(e.pointerId)) {
      scrubTrack.releasePointerCapture(e.pointerId);
    }
    scrubTip.classList.remove('is-visible');
    if (lastScrubPage >= 1) {
      controller.goToPage(lastScrubPage);
    }
  };
  scrubTrack.addEventListener('pointerup', finishScrub);
  scrubTrack.addEventListener('pointercancel', finishScrub);
  scrubTrack.addEventListener('pointerleave', () => {
    if (!scrubbing) scrubTip.classList.remove('is-visible');
  });
  scrubTrack.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      controller.next();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      controller.prev();
    } else if (e.key === 'Home') {
      e.preventDefault();
      controller.goToPage(1);
    } else if (e.key === 'End') {
      e.preventDefault();
      controller.goToPage((scene ? scene.getResolver() : fallbackResolver).pageCount);
    }
  });

  // --- Live 3D floating spotlight zoom (pixel-exact FLIP glide on the live WebGL book & dock) ---
  function clearGlideStyles(): void {
    stage.classList.remove('is-gliding');
    canvasHost.style.transition = '';
    canvasHost.style.transform = '';
    canvasHost.style.transformOrigin = '';
    dock.style.transition = '';
    dock.style.transform = '';
  }

  function finishExitZoom(restoreFocus: boolean): void {
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
    }
    const wasZoomed = isZoomed || !zoomPortal.hidden;
    isZoomed = false;
    isClosingZoom = false;
    savedInlineSpread = null;
    savedInlineDock = null;

    clearGlideStyles();
    zoomPortal.classList.remove('is-open', 'is-closing');
    zoomPortal.hidden = true;
    stage.classList.remove('is-zoomed');

    if (stage.parentNode !== root) {
      root.insertBefore(stage, stagePlaceholder);
    }
    stagePlaceholder.hidden = true;
    stagePlaceholder.style.height = '';

    if (wasZoomed) {
      document.body.style.overflow = prevBodyOverflow;
      // Restore inline dock shell without re-running its open fade since the dock just glided into place.
      dockShell.style.transition = 'none';
      syncUi(controller.getState());
      void dockShell.offsetHeight;
      void stage.offsetHeight;
      requestAnimationFrame(() => {
        if (!disposed) dockShell.style.transition = '';
      });
      if (scene) {
        scene.resizeNow(false, false);
        scene.setReadingZoom(false, true);
        scene.renderNow();
      }
      if (restoreFocus && lastTriggerFocus?.isConnected) {
        lastTriggerFocus.focus({ preventScroll: true });
      }
      lastTriggerFocus = null;
    }
  }

  function enterZoom(): void {
    if (disposed || !scene || config.ui?.enableLightbox === false) return;
    if (isZoomed && !isClosingZoom) return;
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
      isClosingZoom = false;
    }

    dismissHint();
    const st = scene.getState();
    if (!st.isOpen) {
      scene.open(getFirstHighlightPage());
    }

    lastTriggerFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // 1. Measure exact inline viewport coordinates of root, 3D open spread, and floating dock BEFORE portaling.
    const rootRect = root.getBoundingClientRect();
    const fromSpread = scene.getOpenSpreadScreenRect();
    const fromDock = dock.getBoundingClientRect();
    const hasInlineDock = fromDock.width > 40 && fromDock.height > 20;

    if (fromSpread) {
      savedInlineSpread = {
        relCx: fromSpread.left + fromSpread.width * 0.5 - rootRect.left,
        relCy: fromSpread.top + fromSpread.height * 0.5 - rootRect.top,
        width: fromSpread.width,
        height: fromSpread.height,
        rootW: rootRect.width,
      };
    } else {
      savedInlineSpread = null;
    }
    savedInlineDock = hasInlineDock
      ? {
          relCx: fromDock.left + fromDock.width * 0.5 - rootRect.left,
          relCy: fromDock.top + fromDock.height * 0.5 - rootRect.top,
        }
      : null;

    // Hold inline height steady so the host page behind the dimming backdrop never shifts.
    stagePlaceholder.style.height = `${Math.max(240, Math.round(rootRect.height))}px`;
    stagePlaceholder.hidden = false;

    prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // 2. Move the SAME live WebGL stage and dock into the full-viewport flex column overlay.
    isZoomed = true;
    clearGlideStyles();
    stage.classList.add('is-zoomed');
    zoomPortal.insertBefore(stage, zoomDockSlot);
    zoomPortal.classList.remove('is-open', 'is-closing');
    zoomPortal.hidden = false;

    syncUi(scene.getState());
    void zoomPortal.offsetHeight;

    // 3. Resize renderer to upper stage above dock without overwriting inline orbitTgt, then snap zoom framing and draw frame 0.
    scene.resizeNow(false, false);
    scene.setReadingZoom(true, true);
    scene.renderNow();

    if (prefersReducedMotion()) {
      zoomPortal.classList.add('is-open');
      return;
    }

    // 4. Invert canvasHost & dock back to their EXACT inline pixel positions on frame 0 (zero teleport!).
    const toSpread = scene.getOpenSpreadScreenRect();
    const stageRect = stage.getBoundingClientRect();
    const toDock = dock.getBoundingClientRect();

    stage.classList.add('is-gliding');
    if (fromSpread && toSpread && toSpread.width > 20 && toSpread.height > 20) {
      const fromCx = fromSpread.left + fromSpread.width * 0.5;
      const fromCy = fromSpread.top + fromSpread.height * 0.5;
      const toCx = toSpread.left + toSpread.width * 0.5;
      const toCy = toSpread.top + toSpread.height * 0.5;
      const dx = fromCx - toCx;
      const dy = fromCy - toCy;
      const scale = Math.max(
        0.2,
        Math.min(
          1.4,
          (fromSpread.width / toSpread.width + fromSpread.height / toSpread.height) * 0.5,
        ),
      );
      canvasHost.style.transition = 'none';
      canvasHost.style.transformOrigin = `${(toCx - stageRect.left).toFixed(1)}px ${(toCy - stageRect.top).toFixed(1)}px`;
      canvasHost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    }

    if (hasInlineDock && toDock.width > 40) {
      const ddx = fromDock.left + fromDock.width * 0.5 - (toDock.left + toDock.width * 0.5);
      const ddy = fromDock.top + fromDock.height * 0.5 - (toDock.top + toDock.height * 0.5);
      dock.style.transition = 'none';
      dock.style.transform = `translate3d(${ddx.toFixed(1)}px, ${ddy.toFixed(1)}px, 0)`;
    }

    // Commit frame 0 inverted state, then play smooth GPU glide while backdrop dims & book springs straight-on.
    void canvasHost.offsetWidth;
    requestAnimationFrame(() => {
      if (disposed || !isZoomed || isClosingZoom) return;
      const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
      zoomPortal.classList.add('is-open');
      canvasHost.style.transition = `transform 360ms ${ease}`;
      canvasHost.style.transform = 'translate3d(0, 0, 0) scale(1)';
      if (hasInlineDock && toDock.width > 40) {
        dock.style.transition = `transform 360ms ${ease}`;
        dock.style.transform = 'translate3d(0, 0, 0)';
      }
      zoomAnimTimer = window.setTimeout(() => {
        zoomAnimTimer = null;
        if (!disposed && isZoomed && !isClosingZoom) {
          clearGlideStyles();
        }
      }, 380);
    });
  }

  function exitZoom(immediate = false, restoreFocus = true): void {
    if (!isZoomed && zoomPortal.hidden) return;
    if (immediate || prefersReducedMotion() || !scene) {
      finishExitZoom(restoreFocus);
      return;
    }
    if (isClosingZoom) return;
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
    }
    isClosingZoom = true;

    // Keep the actual 3D book at opacity: 1 and glide it straight back into its inline seat while backdrop undims.
    const phRect = stagePlaceholder.getBoundingClientRect();
    if (savedInlineSpread && Math.abs(phRect.width - savedInlineSpread.rootW) > 12) {
      finishExitZoom(restoreFocus);
      return;
    }
    const curSpread = scene.getOpenSpreadScreenRect();
    const stageRect = stage.getBoundingClientRect();
    const curDock = dock.getBoundingClientRect();
    const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';

    stage.classList.add('is-gliding');
    scene.beginExitZoomPose();

    if (curSpread && savedInlineSpread && curSpread.width > 20 && curSpread.height > 20) {
      const fromCx = curSpread.left + curSpread.width * 0.5;
      const fromCy = curSpread.top + curSpread.height * 0.5;
      const toCx = phRect.left + savedInlineSpread.relCx;
      const toCy = phRect.top + savedInlineSpread.relCy;
      const dx = toCx - fromCx;
      const dy = toCy - fromCy;
      // Match spread width so beginExitZoomPose() handles vertical tilt foreshortening without double-shrinking.
      const scale = Math.max(0.18, Math.min(1.4, savedInlineSpread.width / curSpread.width));
      canvasHost.style.transition = 'none';
      canvasHost.style.transformOrigin = `${(fromCx - stageRect.left).toFixed(1)}px ${(fromCy - stageRect.top).toFixed(1)}px`;
      canvasHost.style.transform = 'translate3d(0, 0, 0) scale(1)';
      void canvasHost.offsetWidth;
      canvasHost.style.transition = `transform 290ms ${ease}`;
      canvasHost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    }

    if (savedInlineDock && curDock.width > 40) {
      const ddx = phRect.left + savedInlineDock.relCx - (curDock.left + curDock.width * 0.5);
      const ddy = phRect.top + savedInlineDock.relCy - (curDock.top + curDock.height * 0.5);
      dock.style.transition = 'none';
      dock.style.transform = 'translate3d(0, 0, 0)';
      void dock.offsetWidth;
      dock.style.transition = `transform 290ms ${ease}`;
      dock.style.transform = `translate3d(${ddx.toFixed(1)}px, ${ddy.toFixed(1)}px, 0)`;
    }

    zoomPortal.classList.remove('is-open');
    zoomPortal.classList.add('is-closing');

    zoomAnimTimer = window.setTimeout(() => {
      zoomAnimTimer = null;
      if (!disposed) finishExitZoom(restoreFocus);
    }, 305);
  }

  // --- Wire UI interactions ---
  bubbleOpen.btn.addEventListener('click', () => {
    dismissHint();
    const st = controller.getState();
    if (st.isOpen) {
      controller.close('hero');
    } else {
      controller.open();
    }
  });

  bubbleSecondary.btn.addEventListener('click', () => {
    dismissHint();
    const st = controller.getState();
    if (!st.isOpen) {
      controller.flipCover();
    } else if (isZoomed) {
      exitZoom();
    } else {
      enterZoom();
    }
  });

  btnPrev.addEventListener('click', () => {
    dismissHint();
    controller.prev();
  });
  btnNext.addEventListener('click', () => {
    dismissHint();
    controller.next();
  });
  zIn.addEventListener('click', () => scene?.adjustZoom(1.35));
  zOut.addEventListener('click', () => scene?.adjustZoom(1 / 1.35));
  zPct.addEventListener('click', () => scene?.resetZoomFocus());

  zoomPortal.addEventListener('click', (e) => {
    if (e.target === zoomPortal || e.target === zoomDockSlot) exitZoom();
  });

  const onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (isZoomed) {
      if (e.key === 'Escape') {
        e.preventDefault();
        exitZoom();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        controller.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        controller.prev();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        scene?.adjustZoom(1.3);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        scene?.adjustZoom(1 / 1.3);
      } else if (e.key === '0') {
        e.preventDefault();
        scene?.resetZoomFocus();
      }
      return;
    }

    if (e.target === stage && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      if (controller.getState().isOpen) {
        controller.close();
      } else {
        controller.open();
      }
      return;
    }

    if (root.contains(document.activeElement) && controller.getState().isOpen) {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        controller.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        controller.prev();
      }
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const controller: BookController = {
    open(page) {
      if (!sceneBooted && !usePosterFallback) bootScene();
      const targetPage = page !== undefined ? page : getFirstHighlightPage();
      if (scene) {
        scene.open(targetPage);
      } else {
        fallbackOpen = true;
        fallbackSpread =
          targetPage !== undefined
            ? fallbackResolver.getSpread(targetPage)
            : fallbackResolver.getFirstSpread();
        fallbackView = 'open';
        syncUi(controller.getState());
      }
    },
    close(view = 'hero') {
      if (isZoomed || !zoomPortal.hidden) {
        finishExitZoom(false);
      }
      if (scene) {
        scene.close(view);
      } else {
        fallbackOpen = false;
        fallbackView = view;
        syncUi(controller.getState());
      }
    },
    flipCover() {
      if (!sceneBooted && !usePosterFallback) bootScene();
      if (scene) {
        if (isZoomed || !zoomPortal.hidden) {
          finishExitZoom(false);
        }
        scene.flipCover();
      } else {
        fallbackOpen = false;
        fallbackView = fallbackView === 'back' ? 'hero' : 'back';
        syncUi(controller.getState());
      }
    },
    goToPage(page, options) {
      if (!sceneBooted && !usePosterFallback) bootScene();
      if (scene) {
        scene.goToPage(page, options);
      } else {
        fallbackOpen = true;
        fallbackSpread = fallbackResolver.getSpread(page);
        syncUi(controller.getState());
      }
    },
    next() {
      if (scene) {
        if (!scene.getState().isOpen) {
          controller.open();
          return;
        }
        scene.next();
      } else {
        const n = fallbackResolver.getNextSpread(
          fallbackSpread.leftPage,
          config.pages.redactedStyle === 'skip',
        );
        if (n) {
          fallbackSpread = n;
          syncUi(controller.getState());
        }
      }
    },
    prev() {
      if (scene) {
        if (!scene.getState().isOpen) {
          controller.open();
          return;
        }
        scene.prev();
      } else {
        const p = fallbackResolver.getPrevSpread(
          fallbackSpread.leftPage,
          config.pages.redactedStyle === 'skip',
        );
        if (p) {
          fallbackSpread = p;
          syncUi(controller.getState());
        }
      }
    },
    setView(view) {
      if (!sceneBooted && !usePosterFallback) bootScene();
      if (view !== 'open' && view !== 'reading' && (isZoomed || !zoomPortal.hidden)) {
        finishExitZoom(false);
      }
      if (scene) {
        scene.setView(view);
      } else {
        fallbackView = view;
        syncUi(controller.getState());
      }
    },
    openLightbox: enterZoom,
    closeLightbox: () => exitZoom(),
    updateConfig(nextConfig) {
      const prevId = config.id ?? config.title;
      const nextId = nextConfig.id ?? nextConfig.title;
      if (prevId !== nextId && (isZoomed || !zoomPortal.hidden)) {
        finishExitZoom(false);
      }
      config = nextConfig;
      fallbackDims = resolveBookDimensions(config.print);
      fallbackResolver = createRangeResolver(config.pages, fallbackDims.pageCount);
      if (scene) {
        scene.updateConfig(nextConfig);
        applyThemeAndChrome();
        syncUi(scene.getState());
      } else {
        applyThemeAndChrome();
        if (!usePosterFallback && !sceneBooted && nextConfig.ui?.lazy !== true) {
          bootScene();
        } else {
          fallbackSpread = fallbackResolver.getFirstSpread();
          syncUi(controller.getState());
        }
      }
    },
    getState() {
      if (scene) return scene.getState();
      return {
        isOpen: fallbackOpen,
        view: fallbackView,
        spread: fallbackSpread,
        dimensions: fallbackDims,
        mode: config.pages.mode,
        redactedStyle: config.pages.redactedStyle ?? 'editorial-card',
        isFlipping: false,
        webglActive: false,
        isZoomed: false,
        hiResReady: false,
        zoomFactor: 1,
        facingBack: fallbackView === 'back',
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lazyObserver?.disconnect();
      lazyObserver = null;
      document.removeEventListener('keydown', onKeyDown);
      if (coverRevealTimer !== null) {
        window.clearTimeout(coverRevealTimer);
        coverRevealTimer = null;
      }
      finishExitZoom(false);
      zoomPortal.remove();
      scene?.dispose();
      scene = null;
      container.innerHTML = '';
    },
  };

  applyThemeAndChrome();

  const revealCanvas = () => {
    if (coverRevealTimer !== null) {
      window.clearTimeout(coverRevealTimer);
      coverRevealTimer = null;
    }
    if (!disposed) {
      poster.classList.add('is-hidden');
      canvasHost.classList.add('is-ready');
    }
  };

  const bootScene = () => {
    if (disposed || sceneBooted || usePosterFallback) return;
    sceneBooted = true;
    lazyObserver?.disconnect();
    lazyObserver = null;
    if (!config.ui?.lazy) {
      poster.classList.add('is-hidden');
    }
    try {
      coverRevealTimer = window.setTimeout(revealCanvas, 900);
      scene = new BookScene(canvasHost, config, {
        onChange: (snap) => syncUi(snap),
        onInteract: () => dismissHint(),
        onDoubleClickOpenSpread: () => enterZoom(),
        onRequestOpen: () => controller.open(),
        onBackdropTap: () => exitZoom(),
        onCoversReady: revealCanvas,
      });
    } catch {
      if (coverRevealTimer !== null) {
        window.clearTimeout(coverRevealTimer);
        coverRevealTimer = null;
      }
      scene = null;
      usePosterFallback = true;
      applyThemeAndChrome();
      poster.classList.remove('is-hidden');
      posterNote.textContent = '3D WebGL view is unavailable on this browser.';
      hintEl.hidden = true;
      rail.hidden = true;
      syncUi(controller.getState());
    }
  };

  // Mount Three.js scene eagerly by default, or defer via IntersectionObserver when `ui.lazy` is enabled.
  if (!usePosterFallback) {
    if (config.ui?.lazy === true && typeof IntersectionObserver !== 'undefined') {
      posterNote.textContent = '';
      syncUi(controller.getState());
      lazyObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            bootScene();
          }
        },
        { rootMargin: '200px 0px' },
      );
      lazyObserver.observe(stage);
    } else {
      bootScene();
    }
  } else {
    posterNote.textContent = '3D WebGL view is unavailable on this browser.';
    hintEl.hidden = true;
    rail.hidden = true;
    syncUi(controller.getState());
  }

  return controller;
}
