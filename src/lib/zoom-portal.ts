import type { BookConfig, BookStateSnapshot } from './types.js';
import type { BookScene } from './book-scene.js';
import type { BookDock } from './book-dock.js';

export interface ZoomPortalHost {
  readonly root: HTMLDivElement;
  readonly stage: HTMLDivElement;
  readonly stagePlaceholder: HTMLDivElement;
  readonly canvasHost: HTMLDivElement;
  readonly dock: BookDock;
  isDisposed(): boolean;
  getConfig(): BookConfig;
  getScene(): BookScene | null;
  getState(): BookStateSnapshot;
  getFirstHighlightPage(): number | undefined;
  dismissHint(): void;
  syncUi(snap: BookStateSnapshot): void;
}

export interface ZoomPortal {
  readonly element: HTMLDivElement;
  readonly dockSlot: HTMLDivElement;
  isActive(): boolean;
  isOpenOrVisible(): boolean;
  setTheme(isDark: boolean, vars: Record<string, string | undefined>, title: string): void;
  syncDockPlacement(hasDockContent: boolean, isOpen: boolean): void;
  enter(): void;
  exit(immediate?: boolean, restoreFocus?: boolean): void;
  finishExit(restoreFocus: boolean): void;
  dispose(): void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Manages the full-viewport reading-zoom portal attached to document.body, reparenting the live
 * WebGL stage and navigation dock with smooth position/scale transitions back to their inline seat.
 */
export function createZoomPortal(host: ZoomPortalHost): ZoomPortal {
  let isZoomed = false;
  let isClosingZoom = false;
  let zoomAnimTimer: number | null = null;
  let prevBodyOverflow = '';
  let lastTriggerFocus: HTMLElement | null = null;
  // Saved inline rects relative to stagePlaceholder so exiting zoom glides back to the exact seat.
  let savedInlineSpread: {
    relCx: number;
    relCy: number;
    width: number;
    height: number;
    rootW: number;
  } | null = null;
  let savedInlineDock: { relCx: number; relCy: number } | null = null;

  const portal = document.createElement('div');
  portal.className = 'cb-zoom-portal';
  portal.setAttribute('role', 'dialog');
  portal.setAttribute('aria-modal', 'true');
  portal.setAttribute('aria-label', `Reading view of ${host.getConfig().title}`);
  portal.hidden = true;

  const dockSlot = document.createElement('div');
  dockSlot.className = 'cb-zoom-dock-slot';
  portal.appendChild(dockSlot);
  document.body.appendChild(portal);

  function clearGlideStyles(): void {
    host.stage.classList.remove('is-gliding');
    host.canvasHost.style.transition = '';
    host.canvasHost.style.transform = '';
    host.canvasHost.style.transformOrigin = '';
    host.dock.dock.style.transition = '';
    host.dock.dock.style.transform = '';
  }

  function finishExit(restoreFocus: boolean): void {
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
    }
    const wasZoomed = isZoomed || !portal.hidden;
    isZoomed = false;
    isClosingZoom = false;
    savedInlineSpread = null;
    savedInlineDock = null;

    clearGlideStyles();
    portal.classList.remove('is-open', 'is-closing');
    portal.hidden = true;
    host.stage.classList.remove('is-zoomed');

    if (host.stage.parentNode !== host.root) {
      host.root.insertBefore(host.stage, host.stagePlaceholder);
    }
    host.stagePlaceholder.hidden = true;
    host.stagePlaceholder.style.height = '';

    if (wasZoomed) {
      document.body.style.overflow = prevBodyOverflow;
      // Restore inline dock shell without re-running its open fade since the dock just glided into place.
      host.dock.shell.style.transition = 'none';
      host.syncUi(host.getState());
      void host.dock.shell.offsetHeight;
      void host.stage.offsetHeight;
      requestAnimationFrame(() => {
        if (!host.isDisposed()) host.dock.shell.style.transition = '';
      });
      const scene = host.getScene();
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

  function enter(): void {
    const scene = host.getScene();
    if (host.isDisposed() || !scene || host.getConfig().ui?.enableLightbox === false) return;
    if (isZoomed && !isClosingZoom) return;
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
      isClosingZoom = false;
    }

    host.dismissHint();
    const st = scene.getState();
    if (!st.isOpen) {
      scene.open(host.getFirstHighlightPage());
    }

    lastTriggerFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // 1. Measure inline viewport coordinates of root, 3D open spread, and floating dock before portaling.
    const rootRect = host.root.getBoundingClientRect();
    const fromSpread = scene.getOpenSpreadScreenRect();
    const fromDock = host.dock.dock.getBoundingClientRect();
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
    host.stagePlaceholder.style.height = `${Math.max(240, Math.round(rootRect.height))}px`;
    host.stagePlaceholder.hidden = false;

    prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // 2. Move the same live WebGL stage and dock into the full-viewport flex column overlay.
    isZoomed = true;
    clearGlideStyles();
    host.stage.classList.add('is-zoomed');
    portal.insertBefore(host.stage, dockSlot);
    portal.classList.remove('is-open', 'is-closing');
    portal.hidden = false;

    host.syncUi(scene.getState());
    void portal.offsetHeight;

    // 3. Resize renderer to upper stage above dock without overwriting inline orbitTgt, then snap zoom framing.
    scene.resizeNow(false, false);
    scene.setReadingZoom(true, true);
    scene.renderNow();

    if (prefersReducedMotion()) {
      portal.classList.add('is-open');
      return;
    }

    // 4. Invert canvasHost and dock back to their inline pixel positions on frame 0.
    const toSpread = scene.getOpenSpreadScreenRect();
    const stageRect = host.stage.getBoundingClientRect();
    const toDock = host.dock.dock.getBoundingClientRect();

    host.stage.classList.add('is-gliding');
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
      host.canvasHost.style.transition = 'none';
      host.canvasHost.style.transformOrigin = `${(toCx - stageRect.left).toFixed(1)}px ${(toCy - stageRect.top).toFixed(1)}px`;
      host.canvasHost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    }

    if (hasInlineDock && toDock.width > 40) {
      const ddx = fromDock.left + fromDock.width * 0.5 - (toDock.left + toDock.width * 0.5);
      const ddy = fromDock.top + fromDock.height * 0.5 - (toDock.top + toDock.height * 0.5);
      host.dock.dock.style.transition = 'none';
      host.dock.dock.style.transform = `translate3d(${ddx.toFixed(1)}px, ${ddy.toFixed(1)}px, 0)`;
    }

    // Commit frame 0 inverted state, then play smooth GPU glide while backdrop dims and book levels out.
    void host.canvasHost.offsetWidth;
    requestAnimationFrame(() => {
      if (host.isDisposed() || !isZoomed || isClosingZoom) return;
      const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
      portal.classList.add('is-open');
      host.canvasHost.style.transition = `transform 360ms ${ease}`;
      host.canvasHost.style.transform = 'translate3d(0, 0, 0) scale(1)';
      if (hasInlineDock && toDock.width > 40) {
        host.dock.dock.style.transition = `transform 360ms ${ease}`;
        host.dock.dock.style.transform = 'translate3d(0, 0, 0)';
      }
      zoomAnimTimer = window.setTimeout(() => {
        zoomAnimTimer = null;
        if (!host.isDisposed() && isZoomed && !isClosingZoom) {
          clearGlideStyles();
        }
      }, 380);
    });
  }

  function exit(immediate = false, restoreFocus = true): void {
    const scene = host.getScene();
    if (!isZoomed && portal.hidden) return;
    if (immediate || prefersReducedMotion() || !scene) {
      finishExit(restoreFocus);
      return;
    }
    if (isClosingZoom) return;
    if (zoomAnimTimer !== null) {
      window.clearTimeout(zoomAnimTimer);
      zoomAnimTimer = null;
    }
    isClosingZoom = true;

    // Keep the live 3D book visible and glide it back into its inline seat while backdrop undims.
    const phRect = host.stagePlaceholder.getBoundingClientRect();
    if (savedInlineSpread && Math.abs(phRect.width - savedInlineSpread.rootW) > 12) {
      finishExit(restoreFocus);
      return;
    }
    const curSpread = scene.getOpenSpreadScreenRect();
    const stageRect = host.stage.getBoundingClientRect();
    const curDock = host.dock.dock.getBoundingClientRect();
    const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';

    host.stage.classList.add('is-gliding');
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
      host.canvasHost.style.transition = 'none';
      host.canvasHost.style.transformOrigin = `${(fromCx - stageRect.left).toFixed(1)}px ${(fromCy - stageRect.top).toFixed(1)}px`;
      host.canvasHost.style.transform = 'translate3d(0, 0, 0) scale(1)';
      void host.canvasHost.offsetWidth;
      host.canvasHost.style.transition = `transform 290ms ${ease}`;
      host.canvasHost.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    }

    if (savedInlineDock && curDock.width > 40) {
      const ddx = phRect.left + savedInlineDock.relCx - (curDock.left + curDock.width * 0.5);
      const ddy = phRect.top + savedInlineDock.relCy - (curDock.top + curDock.height * 0.5);
      host.dock.dock.style.transition = 'none';
      host.dock.dock.style.transform = 'translate3d(0, 0, 0)';
      void host.dock.dock.offsetWidth;
      host.dock.dock.style.transition = `transform 290ms ${ease}`;
      host.dock.dock.style.transform = `translate3d(${ddx.toFixed(1)}px, ${ddy.toFixed(1)}px, 0)`;
    }

    portal.classList.remove('is-open');
    portal.classList.add('is-closing');

    zoomAnimTimer = window.setTimeout(() => {
      zoomAnimTimer = null;
      if (!host.isDisposed()) finishExit(restoreFocus);
    }, 305);
  }

  portal.addEventListener('click', (e) => {
    if (e.target === portal || e.target === dockSlot) exit();
  });

  return {
    element: portal,
    dockSlot,
    isActive: () => isZoomed,
    isOpenOrVisible: () => isZoomed || !portal.hidden,
    setTheme(isDark: boolean, vars: Record<string, string | undefined>, title: string) {
      if (isDark) {
        portal.dataset.cbTheme = 'dark';
      } else {
        delete portal.dataset.cbTheme;
      }
      for (const [name, val] of Object.entries(vars)) {
        if (val) {
          portal.style.setProperty(name, val);
        } else {
          portal.style.removeProperty(name);
        }
      }
      portal.setAttribute('aria-label', `Reading view of ${title}`);
    },
    syncDockPlacement(hasDockContent: boolean, isOpen: boolean) {
      if (isZoomed) {
        if (host.dock.dock.parentNode !== dockSlot) {
          dockSlot.appendChild(host.dock.dock);
        }
        dockSlot.hidden = !(isOpen && hasDockContent);
        host.dock.shell.classList.remove('is-visible');
      } else {
        if (host.dock.dock.parentNode !== host.dock.shellInner) {
          host.dock.shellInner.appendChild(host.dock.dock);
        }
        dockSlot.hidden = true;
        host.dock.shell.classList.toggle('is-visible', isOpen && hasDockContent);
      }
    },
    enter,
    exit,
    finishExit,
    dispose() {
      finishExit(false);
      portal.remove();
    },
  };
}
