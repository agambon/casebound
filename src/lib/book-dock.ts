import type { BookConfig, BookStateSnapshot, JumpPreset } from './types.js';
import type { RangeResolver } from './ranges.js';
import { ICONS } from './icons.js';

export interface BookDockCallbacks {
  getResolver(): RangeResolver;
  onDismissHint(): void;
  onPrev(): void;
  onNext(): void;
  onGoToPage(page: number): void;
  onJump(preset: JumpPreset): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomReset(): void;
}

export interface BookDock {
  readonly shell: HTMLDivElement;
  readonly shellInner: HTMLDivElement;
  readonly dock: HTMLDivElement;
  applyConfig(config: BookConfig, resolver: RangeResolver): void;
  sync(snap: BookStateSnapshot, resolver: RangeResolver, isZoomed: boolean): void;
  hasContent(): boolean;
}

function getVisibleDockJumps(config: BookConfig): JumpPreset[] {
  const raw = config.jumps ?? [];
  // Open-book floating dock focuses on page highlights and interior shortcuts
  // (closed cover / back flipping lives on the left floating bubble rail).
  return raw.filter(
    (j) =>
      j.page !== undefined ||
      (j.open !== false && j.view !== 'hero' && j.view !== 'front' && j.view !== 'back'),
  );
}

export function formatCompactFolio(snap: BookStateSnapshot): string {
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

/**
 * Creates the floating bottom navigation dock: previous/next arrows, proportional range-aware
 * page scrubber (pointer drag + keyboard), folio readout, reading-zoom magnification controls,
 * and highlight jump buttons.
 */
export function createBookDock(callbacks: BookDockCallbacks): BookDock {
  const shell = document.createElement('div');
  shell.className = 'cb-dock-shell';
  const shellInner = document.createElement('div');
  shellInner.className = 'cb-dock-shell-inner';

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
  shellInner.appendChild(dock);
  shell.appendChild(shellInner);

  const jumpButtons: Array<{ preset: JumpPreset; el: HTMLButtonElement }> = [];

  // --- Wire buttons ---
  btnPrev.addEventListener('click', () => {
    callbacks.onDismissHint();
    callbacks.onPrev();
  });
  btnNext.addEventListener('click', () => {
    callbacks.onDismissHint();
    callbacks.onNext();
  });
  zIn.addEventListener('click', () => callbacks.onZoomIn());
  zOut.addEventListener('click', () => callbacks.onZoomOut());
  zPct.addEventListener('click', () => callbacks.onZoomReset());

  // --- Scrubber pointer & keyboard navigation ---
  let scrubbing = false;
  let lastScrubPage = -1;

  function pageFromScrubEvent(clientX: number): number {
    const rect = scrubTrack.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const total = callbacks.getResolver().pageCount;
    return Math.max(1, Math.min(total, Math.round(1 + frac * (total - 1))));
  }

  function showScrubTip(page: number): void {
    const resolver = callbacks.getResolver();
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
    callbacks.onDismissHint();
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
      const total = callbacks.getResolver().pageCount;
      scrubThumb.style.left = `${((pg - 1) / Math.max(1, total - 1)) * 100}%`;
    } else {
      showScrubTip(pg);
    }
  });

  const finishScrub = (e: PointerEvent): void => {
    if (!scrubbing) return;
    scrubbing = false;
    if (scrubTrack.hasPointerCapture(e.pointerId)) {
      scrubTrack.releasePointerCapture(e.pointerId);
    }
    scrubTip.classList.remove('is-visible');
    if (lastScrubPage >= 1) {
      callbacks.onGoToPage(lastScrubPage);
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
      callbacks.onNext();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      callbacks.onPrev();
    } else if (e.key === 'Home') {
      e.preventDefault();
      callbacks.onGoToPage(1);
    } else if (e.key === 'End') {
      e.preventDefault();
      callbacks.onGoToPage(callbacks.getResolver().pageCount);
    }
  });

  function rebuildJumpButtons(config: BookConfig): void {
    jumpsEl.innerHTML = '';
    jumpButtons.length = 0;
    const ui = config.ui ?? {};
    const list = getVisibleDockJumps(config);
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
        callbacks.onDismissHint();
        callbacks.onJump(preset);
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

  function rebuildScrubberSegments(resolver: RangeResolver): void {
    scrubSegLayer.innerHTML = '';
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

  return {
    shell,
    shellInner,
    dock,
    applyConfig(config: BookConfig, resolver: RangeResolver) {
      const ui = config.ui ?? {};
      const showScrub = ui.showScrubber !== false;
      scrubTrack.hidden = !showScrub;
      dockNav.hidden = ui.showToolbar === false && !showScrub;
      rebuildJumpButtons(config);
      rebuildScrubberSegments(resolver);
    },
    sync(snap: BookStateSnapshot, resolver: RangeResolver, isZoomed: boolean) {
      const skip = snap.redactedStyle === 'skip';
      const hasPrev = snap.isOpen && Boolean(resolver.getPrevSpread(snap.spread.leftPage, skip));
      const hasNext = snap.isOpen && Boolean(resolver.getNextSpread(snap.spread.leftPage, skip));

      btnPrev.disabled = !hasPrev;
      btnNext.disabled = !hasNext;
      dockFolio.textContent = formatCompactFolio(snap);

      dockZoom.hidden = !(isZoomed && snap.isOpen);
      if (!dockZoom.hidden) {
        const pct = Math.max(85, Math.min(320, Math.round(snap.zoomFactor * 100)));
        zPct.textContent = `${pct}%`;
        zOut.disabled = snap.zoomFactor <= 0.95;
        zIn.disabled = snap.zoomFactor >= 3.1;
      }

      const pctPos = Math.max(0.5, Math.min(99.5, snap.spread.progress * 100));
      scrubThumb.style.left = `${pctPos}%`;
      scrubTrack.setAttribute(
        'aria-valuenow',
        String(Math.max(1, snap.spread.leftPage || snap.spread.rightPage || 1)),
      );

      for (const { preset, el } of jumpButtons) {
        let active = false;
        if (preset.page !== undefined) {
          active =
            snap.isOpen &&
            (snap.spread.leftPage === preset.page ||
              snap.spread.rightPage === preset.page ||
              resolver.alignLeftPage(preset.page) === snap.spread.leftPage);
        } else if (preset.view) {
          active = snap.view === preset.view;
        }
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', String(active));
      }
    },
    hasContent() {
      return !dockNav.hidden || !jumpsEl.hidden;
    },
  };
}
