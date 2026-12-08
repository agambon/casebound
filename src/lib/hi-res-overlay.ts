import type * as THREE from 'three';
import type { SpreadSlot } from './types.js';
import type { PageTextureCache } from './page-textures.js';
import type { BookRig } from './book-assembly.js';

export function spreadKey(sp: SpreadSlot): string {
  return `${sp.leftPage}:${sp.rightPage}:${sp.isReadable ? 1 : 0}`;
}

export interface HiResOverlayHost {
  isDisposed(): boolean;
  isReadingZoom(): boolean;
  isOpen(): boolean;
  isReducedMotion(): boolean;
  hasActiveFlip(): boolean;
  getCurrentSpread(): SpreadSlot;
  getCache(): PageTextureCache;
  getRig(): Pick<
    BookRig,
    | 'leftPageMat'
    | 'rightPageMat'
    | 'leftPageMesh'
    | 'rightPageMesh'
    | 'leftHiMat'
    | 'rightHiMat'
    | 'leftHiMesh'
    | 'rightHiMesh'
  >;
  isTextureInUse(tex: THREE.Texture): boolean;
  reloadSpreadTextures(spread: SpreadSlot): void;
  requestRender(): void;
  emitState(): void;
}

/**
 * Manages asynchronous hi-res texture streaming, smooth overlay crossfading onto the resting 3D
 * pages during reading zoom, and deferred GPU disposal so textures pinned by active page turns
 * never vanish mid-flight.
 */
export class HiResOverlayController {
  private hiResGen = 0;
  private hiResLeftTex: THREE.Texture | null = null;
  private hiResRightTex: THREE.Texture | null = null;
  private hiResSpreadKey: string | null = null;
  private hiFadeActive = false;
  private hiFadeProgress = 0;
  private retiredHiResTexs: THREE.Texture[] = [];

  constructor(private readonly host: HiResOverlayHost) {}

  hasSpread(spread: SpreadSlot): boolean {
    return this.hiResSpreadKey === spreadKey(spread);
  }

  isReadyFor(spread: SpreadSlot): boolean {
    return this.hiResSpreadKey === spreadKey(spread) && !this.hiFadeActive;
  }

  flushRetired(): void {
    if (this.retiredHiResTexs.length === 0) return;
    const keep: THREE.Texture[] = [];
    for (const tex of this.retiredHiResTexs) {
      if (this.host.isTextureInUse(tex)) {
        keep.push(tex);
      } else {
        tex.dispose();
      }
    }
    this.retiredHiResTexs = keep;
  }

  clearOverlay(): void {
    this.hiFadeActive = false;
    this.hiFadeProgress = 0;
    const rig = this.host.getRig();
    rig.leftHiMesh.visible = false;
    rig.rightHiMesh.visible = false;
    rig.leftHiMat.map = null;
    rig.leftHiMat.opacity = 0;
    rig.leftHiMat.needsUpdate = true;
    rig.rightHiMat.map = null;
    rig.rightHiMat.opacity = 0;
    rig.rightHiMat.needsUpdate = true;
  }

  stepFade(dt: number): boolean {
    if (!this.hiFadeActive) return false;
    this.hiFadeProgress = Math.min(1, this.hiFadeProgress + dt / 0.28);
    const p = this.hiFadeProgress;
    const eased = 1 - (1 - p) * (1 - p);
    const rig = this.host.getRig();

    if (rig.leftHiMesh.visible) {
      rig.leftHiMat.opacity = eased;
    }
    if (rig.rightHiMesh.visible) {
      rig.rightHiMat.opacity = eased;
    }

    if (p >= 1) {
      if (this.hiResLeftTex) {
        rig.leftPageMat.map = this.hiResLeftTex;
        rig.leftPageMat.needsUpdate = true;
      }
      if (this.hiResRightTex) {
        rig.rightPageMat.map = this.hiResRightTex;
        rig.rightPageMat.needsUpdate = true;
      }
      this.clearOverlay();
      this.flushRetired();
      this.host.emitState();
      return false;
    }
    return true;
  }

  retire(restoreBase: boolean): void {
    this.hiResGen++;
    const hadHi = Boolean(
      this.hiFadeActive || this.hiResLeftTex || this.hiResRightTex || this.hiResSpreadKey,
    );
    const wasCommitted = !this.hiFadeActive;
    this.clearOverlay();
    if (restoreBase && wasCommitted && (this.hiResLeftTex || this.hiResRightTex)) {
      const sp = this.host.getCurrentSpread();
      const cache = this.host.getCache();
      const rig = this.host.getRig();
      const baseL = cache.peekPage(sp.leftPage, 'left', sp);
      const baseR = cache.peekPage(sp.rightPage, 'right', sp);
      if (baseL) {
        rig.leftPageMat.map = baseL;
        rig.leftPageMat.needsUpdate = true;
      }
      if (baseR) {
        rig.rightPageMat.map = baseR;
        rig.rightPageMat.needsUpdate = true;
      }
      if (!baseL || !baseR) {
        this.host.reloadSpreadTextures(sp);
      }
    }
    if (this.hiResLeftTex) {
      this.retiredHiResTexs.push(this.hiResLeftTex);
      this.hiResLeftTex = null;
    }
    if (this.hiResRightTex) {
      this.retiredHiResTexs.push(this.hiResRightTex);
      this.hiResRightTex = null;
    }
    this.hiResSpreadKey = null;
    this.flushRetired();
    if (hadHi) this.host.requestRender();
  }

  requestUpgrade(spread: SpreadSlot): void {
    if (
      this.host.isDisposed() ||
      !this.host.isReadingZoom() ||
      !this.host.isOpen() ||
      this.host.hasActiveFlip()
    ) {
      return;
    }
    const key = spreadKey(spread);
    if (this.hiResSpreadKey === key) return;

    const gen = ++this.hiResGen;
    const cache = this.host.getCache();
    void Promise.all([
      cache.loadHiResPageTexture(spread.leftPage, 'left', spread),
      cache.loadHiResPageTexture(spread.rightPage, 'right', spread),
    ]).then(([hiL, hiR]) => {
      const stale =
        this.host.isDisposed() ||
        !this.host.isReadingZoom() ||
        !this.host.isOpen() ||
        gen !== this.hiResGen ||
        this.host.hasActiveFlip() ||
        spreadKey(this.host.getCurrentSpread()) !== key;
      if (stale) {
        hiL?.dispose();
        hiR?.dispose();
        return;
      }
      if (!hiL && !hiR) {
        return;
      }
      this.clearOverlay();
      if (this.hiResLeftTex) this.retiredHiResTexs.push(this.hiResLeftTex);
      if (this.hiResRightTex) this.retiredHiResTexs.push(this.hiResRightTex);
      this.hiResLeftTex = hiL;
      this.hiResRightTex = hiR;
      this.hiResSpreadKey = key;

      const rig = this.host.getRig();
      if (this.host.isReducedMotion() || !rig.leftPageMesh.visible || !rig.rightPageMesh.visible) {
        if (hiL) {
          rig.leftPageMat.map = hiL;
          rig.leftPageMat.needsUpdate = true;
        }
        if (hiR) {
          rig.rightPageMat.map = hiR;
          rig.rightPageMat.needsUpdate = true;
        }
        this.flushRetired();
        this.host.requestRender();
        this.host.emitState();
        return;
      }

      // Crossfade the hi-res textures smoothly over the base resting sheets so detail resolves
      // gently without an abrupt sharpness snap.
      if (hiL) {
        rig.leftHiMat.map = hiL;
        rig.leftHiMat.opacity = 0;
        rig.leftHiMat.needsUpdate = true;
        rig.leftHiMesh.visible = true;
      }
      if (hiR) {
        rig.rightHiMat.map = hiR;
        rig.rightHiMat.opacity = 0;
        rig.rightHiMat.needsUpdate = true;
        rig.rightHiMesh.visible = true;
      }
      this.hiFadeActive = true;
      this.hiFadeProgress = 0;
      this.flushRetired();
      this.host.requestRender();
    });
  }

  dispose(): void {
    this.hiResGen++;
    this.hiFadeActive = false;
    this.hiResLeftTex?.dispose();
    this.hiResRightTex?.dispose();
    this.hiResLeftTex = null;
    this.hiResRightTex = null;
    this.hiResSpreadKey = null;
    for (const t of this.retiredHiResTexs) t.dispose();
    this.retiredHiResTexs = [];
  }
}
