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
import { createBookDock } from './book-dock.js';
import { createZoomPortal } from './zoom-portal.js';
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
 * Mounts an interactive 3D book object with floating left action bubbles (Open/Close,
 * Flip front/back when closed, live 3D Zoom/Exit zoom when open), a floating Highlights and
 * scrubber dock below the book when open or zoomed, and progressive hi-res 3D zoom.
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
  let coverRevealTimer: number | null = null;
  let usePosterFallback = !hasWebGLSupport();

  // Fallback state used only when WebGL is unavailable.
  let fallbackDims = resolveBookDimensions(config.print);
  let fallbackResolver = createRangeResolver(config.pages, fallbackDims.pageCount);
  let fallbackSpread = fallbackResolver.getFirstSpread();
  let fallbackOpen = false;
  let fallbackView: CameraPreset = config.initialView ?? 'hero';

  function getFirstHighlightPage(): number | undefined {
    const first = (config.jumps ?? []).find(
      (j) => typeof j.page === 'number' && Number.isFinite(j.page),
    );
    return first?.page;
  }

  function getActiveResolver() {
    return scene ? scene.getResolver() : fallbackResolver;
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

  function dismissHint(): void {
    if (hintDismissed) return;
    hintDismissed = true;
    hintEl.classList.add('is-gone');
  }

  function handleJump(preset: JumpPreset): void {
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
  }

  const dock = createBookDock({
    getResolver: getActiveResolver,
    onDismissHint: dismissHint,
    onPrev: () => controller.prev(),
    onNext: () => controller.next(),
    onGoToPage: (page) => controller.goToPage(page),
    onJump: handleJump,
    onZoomIn: () => scene?.adjustZoom(1.35),
    onZoomOut: () => scene?.adjustZoom(1 / 1.35),
    onZoomReset: () => scene?.resetZoomFocus(),
  });

  root.append(stage, stagePlaceholder, dock.shell);
  container.appendChild(root);

  const portal = createZoomPortal({
    root,
    stage,
    stagePlaceholder,
    canvasHost,
    dock,
    isDisposed: () => disposed,
    getConfig: () => config,
    getScene: () => scene,
    getState: () => controller.getState(),
    getFirstHighlightPage,
    dismissHint,
    syncUi: (snap) => syncUi(snap),
  });

  function applyThemeAndChrome(): void {
    const t = config.theme ?? {};
    const ui = config.ui ?? {};
    const isDark = t.mode === 'dark';

    if (isDark) {
      root.dataset.cbTheme = 'dark';
    } else {
      delete root.dataset.cbTheme;
    }

    const cssVars: Record<string, string | undefined> = {
      '--cb-accent': t.accentColor,
      '--cb-surface': t.uiSurface,
      // Keep dark-mode chrome independent of warm interior paperColor unless explicitly overridden.
      '--cb-surface-card': t.uiSurfaceCard ?? (isDark ? undefined : t.paperColor),
      '--cb-text': t.uiText,
      '--cb-muted': t.uiMuted,
      '--cb-border': t.uiBorder,
      '--cb-font-ui': t.uiFont,
      '--cb-font-display': t.displayFont,
      '--cb-stage-bg': t.stageBg,
      '--cb-min-h': ui.minHeightPx ? `${ui.minHeightPx}px` : undefined,
    };

    for (const [name, val] of Object.entries(cssVars)) {
      if (val) {
        root.style.setProperty(name, val);
      } else {
        root.style.removeProperty(name);
      }
    }
    portal.setTheme(isDark, cssVars, config.title);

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

    rail.hidden = ui.showToolbar === false;
    hintEl.hidden = ui.showHint === false;
    dock.applyConfig(config, getActiveResolver());
  }

  function syncUi(snap: BookStateSnapshot): void {
    const resolver = getActiveResolver();
    const zoomed = portal.isActive();
    const canZoom = config.ui?.enableLightbox !== false && Boolean(scene);

    // Bubble 1: Open / Close (hidden in zoom mode where Exit zoom returns directly to prior state).
    bubbleOpen.btn.hidden = zoomed;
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
    } else if (zoomed) {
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

    portal.syncDockPlacement(dock.hasContent(), snap.isOpen);
    dock.sync(snap, resolver, zoomed);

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

    config.onStateChange?.(snap);
  }

  // --- Wire stage rail & keyboard interactions ---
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
    } else if (portal.isActive()) {
      portal.exit();
    } else {
      portal.enter();
    }
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (portal.isActive()) {
      if (e.key === 'Escape') {
        e.preventDefault();
        portal.exit();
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
      if (portal.isOpenOrVisible()) {
        portal.finishExit(false);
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
        if (portal.isOpenOrVisible()) {
          portal.finishExit(false);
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
      if (view !== 'open' && view !== 'reading' && portal.isOpenOrVisible()) {
        portal.finishExit(false);
      }
      if (scene) {
        scene.setView(view);
      } else {
        fallbackView = view;
        syncUi(controller.getState());
      }
    },
    openLightbox: () => portal.enter(),
    closeLightbox: () => portal.exit(),
    updateConfig(nextConfig) {
      const prevId = config.id ?? config.title;
      const nextId = nextConfig.id ?? nextConfig.title;
      if (prevId !== nextId && portal.isOpenOrVisible()) {
        portal.finishExit(false);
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
      portal.dispose();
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
        onDoubleClickOpenSpread: () => portal.enter(),
        onRequestOpen: () => controller.open(),
        onBackdropTap: () => portal.exit(),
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
