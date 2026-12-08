import * as THREE from 'three';
import type { BookConfig, ResolvedDimensions } from './types.js';
import { normalizeAngleDelta, type OrbitState } from './scene-math.js';

export interface SceneInputHost {
  getCamera(): THREE.PerspectiveCamera;
  getBookRoot(): THREE.Group;
  getPageMeshes(): { left: THREE.Mesh; right: THREE.Mesh };
  getDims(): ResolvedDimensions;
  getConfig(): BookConfig;
  isOpen(): boolean;
  isReadingZoom(): boolean;
  getZoomBaseRadius(): number;
  getZoomFactor(): number;
  getOrbitCur(): OrbitState;
  getOrbitTgt(): OrbitState;
  clampZoomPan(): void;
  syncOrbitDerivedState(): void;
  resetZoomFocus(): void;
  requestOpen(): void;
  next(): void;
  prev(): void;
  onInteract(): void;
  onBackdropTap(): void;
  onDoubleClickOpenSpread(): void;
  onContextLost(): void;
  onContextRestored(): void;
  requestRender(): void;
}

/**
 * Binds pointer orbit drag, two-finger pinch zoom, wheel zoom, reading-zoom pan, raycast edge
 * taps / double-click zoom, and WebGL context loss listeners onto the book canvas.
 * Returns a cleanup callback that detaches every listener.
 */
export function bindSceneInput(canvas: HTMLCanvasElement, host: SceneInputHost): () => void {
  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStart: { x: number; y: number; time: number; moved: boolean } | null = null;
  let pinchStartDist: number | null = null;
  let pinchStartRadius = 5;
  let lastClickTime = 0;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  const handleTap = (e: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, host.getCamera());

    const now = performance.now();
    const isDouble = now - lastClickTime < 340;
    lastClickTime = now;

    if (!host.isOpen()) {
      const hits = raycaster.intersectObject(host.getBookRoot(), true);
      if (hits.length > 0) {
        host.onInteract();
        host.requestOpen();
      }
      return;
    }

    if (host.isReadingZoom()) {
      const bookHits = raycaster.intersectObject(host.getBookRoot(), true);
      if (bookHits.length === 0) {
        host.onBackdropTap();
        return;
      }
      if (isDouble) {
        if (host.getZoomFactor() > 1.25) {
          host.resetZoomFocus();
        } else {
          const hitPt = bookHits[0].point;
          const orbitCur = host.getOrbitCur();
          const orbitTgt = host.getOrbitTgt();
          orbitTgt.radius = host.getZoomBaseRadius() / 2.05;
          orbitTgt.theta = normalizeAngleDelta(orbitCur.theta, 0);
          orbitTgt.phi = 0.012;
          orbitTgt.targetX = hitPt.x * 0.65;
          orbitTgt.targetY = hitPt.y * 0.65;
          host.clampZoomPan();
          host.syncOrbitDerivedState();
          host.requestRender();
        }
        return;
      }
      if (host.getZoomFactor() > 1.08) {
        // Ignore single-tap edge turns while magnified so panning/reading never misfires a flip.
        return;
      }
    } else if (isDouble && host.getConfig().ui?.enableLightbox !== false) {
      host.onDoubleClickOpenSpread();
      return;
    }

    // Tap outer right edge -> next spread, outer left edge -> prev spread.
    const { left, right } = host.getPageMeshes();
    const hits = raycaster.intersectObjects([right, left], false);
    if (hits.length > 0) {
      const hit = hits[0];
      const u = hit.uv?.x ?? 0.5;
      if (hit.object === right && u > 0.66) {
        host.onInteract();
        host.next();
      } else if (hit.object === left && u < 0.34) {
        host.onInteract();
        host.prev();
      }
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      dragStart = { x: e.clientX, y: e.clientY, time: performance.now(), moved: false };
      canvas.style.cursor = 'grabbing';
    } else if (activePointers.size === 2) {
      const pts = [...activePointers.values()];
      pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRadius = host.getOrbitTgt().radius;
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    const prev = activePointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;

    const orbitCur = host.getOrbitCur();
    const orbitTgt = host.getOrbitTgt();
    const readingZoom = host.isReadingZoom();

    if (activePointers.size === 1 && dragStart) {
      const totalMove = Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y);
      if (totalMove > 5) {
        dragStart.moved = true;
        host.onInteract();
      }
      if (dragStart.moved) {
        if (readingZoom && host.getZoomFactor() > 1.08) {
          // Pan smoothly across the magnified 3D spread.
          const fovRad = THREE.MathUtils.degToRad(host.getCamera().fov);
          const visH = 2 * orbitCur.radius * Math.tan(fovRad / 2);
          const hPx = Math.max(1, canvas.clientHeight);
          const worldPerPx = visH / hPx;
          orbitTgt.targetX -= dx * worldPerPx;
          orbitTgt.targetY += dy * worldPerPx;
          host.clampZoomPan();
        } else {
          const sens = e.pointerType === 'touch' ? 0.0085 : 0.0072;
          const scale = readingZoom ? 0.55 : 1;
          orbitTgt.theta -= dx * sens * scale;
          const phiMin = readingZoom ? -0.42 : -0.58;
          const phiMax = readingZoom ? 0.52 : 1.2;
          orbitTgt.phi = THREE.MathUtils.clamp(
            orbitTgt.phi + dy * sens * 0.72 * scale,
            phiMin,
            phiMax,
          );
          host.syncOrbitDerivedState();
        }
        host.requestRender();
      }
    } else if (
      activePointers.size === 2 &&
      pinchStartDist &&
      (readingZoom ||
        host.getConfig().ui?.enableLightbox !== false ||
        host.getConfig().ui?.enableWheelZoom === true)
    ) {
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const factor = pinchStartDist / Math.max(24, dist);
      const dims = host.getDims();
      const baseRadius = host.getZoomBaseRadius();
      const minR = readingZoom ? baseRadius / 3.2 : Math.max(1.8, dims.pageH * 0.85);
      const maxR = readingZoom ? baseRadius * 1.15 : Math.max(8.5, dims.pageH * 4.2);
      orbitTgt.radius = THREE.MathUtils.clamp(pinchStartRadius * factor, minR, maxR);
      if (readingZoom) {
        host.clampZoomPan();
        host.syncOrbitDerivedState();
      }
      host.requestRender();
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchStartDist = null;
    if (activePointers.size === 0) {
      canvas.style.cursor = 'grab';
      if (dragStart && !dragStart.moved && performance.now() - dragStart.time < 320) {
        handleTap(e);
      }
      dragStart = null;
    }
  };

  const onWheel = (e: WheelEvent): void => {
    const readingZoom = host.isReadingZoom();
    if (!readingZoom && !host.getConfig().ui?.enableWheelZoom) return;
    e.preventDefault();
    const dims = host.getDims();
    const baseRadius = host.getZoomBaseRadius();
    const orbitTgt = host.getOrbitTgt();
    const minR = readingZoom ? baseRadius / 3.2 : Math.max(1.8, dims.pageH * 0.85);
    const maxR = readingZoom ? baseRadius * 1.15 : Math.max(8.5, dims.pageH * 4.2);
    orbitTgt.radius = THREE.MathUtils.clamp(orbitTgt.radius * (1 + e.deltaY * 0.0011), minR, maxR);
    if (readingZoom) {
      host.clampZoomPan();
      host.syncOrbitDerivedState();
    }
    host.onInteract();
    host.requestRender();
  };

  const onContextLost = (e: Event): void => {
    e.preventDefault();
    host.onContextLost();
  };

  const onContextRestored = (): void => {
    host.onContextRestored();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  return () => {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    canvas.removeEventListener('webglcontextrestored', onContextRestored);
  };
}
