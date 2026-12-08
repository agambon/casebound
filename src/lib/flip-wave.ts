import * as THREE from 'three';
import type { BookConfig, ResolvedDimensions, SpreadSlot } from './types.js';
import type { RangeResolver } from './ranges.js';
import type { PageTextureCache } from './page-textures.js';
import { updateTurningSheetPair } from './page-geometry.js';
import { computeWaveLeafCount, EXACT_LEAF_LIMIT } from './scene-math.js';
import type { ActiveFlip, BookRig } from './book-assembly.js';

export interface OpenPageProfile {
  easeO: number;
  spineSpan: number;
  rightT: number;
  leftT: number;
  gutterX: number;
  gutterZ: number;
  archH: number;
  pageReveal: number;
}

export interface SpreadTexPair {
  spread: SpreadSlot;
  left: THREE.Texture | null;
  right: THREE.Texture | null;
}

export interface FlipWave {
  gen: number;
  direction: 1 | -1;
  totalLeaves: number;
  nextToSpawn: number;
  landedCount: number;
  elapsed: number;
  stagger: number;
  leafDuration: number;
  totalDuration: number;
  riffle: boolean;
  fromProgress: number;
  toProgress: number;
  toSpread: SpreadSlot;
  /** Length = totalLeaves + 1: entry k sits visibly between leaf k-1 and leaf k. */
  slots: SpreadTexPair[];
}

export interface FlipWaveHost {
  isDisposed(): boolean;
  isOpen(): boolean;
  isReducedMotion(): boolean;
  isReadingZoom(): boolean;
  getOpenCurrent(): number;
  getProgressCurrent(): number;
  setProgressCurrent(progress: number): void;
  setProgressTarget(progress: number): void;
  getCurrentSpread(): SpreadSlot;
  setCurrentSpread(spread: SpreadSlot): void;
  getConfig(): BookConfig;
  getDims(): ResolvedDimensions;
  getResolver(): RangeResolver;
  getCache(): PageTextureCache;
  getRig(): BookRig;
  getOpenPageProfile(): OpenPageProfile;
  invalidateSpreadLoads(): void;
  retireHiResForFlip(): void;
  flushRetiredHiRes(): void;
  loadSpreadTextures(spread: SpreadSlot): void;
  prefetchNeighbors(spread: SpreadSlot): void;
  requestHiResUpgrade(spread: SpreadSlot): void;
  emitState(): void;
  requestRender(): void;
}

/**
 * Orchestrates single-leaf turns and staggered multi-leaf riffle waves over the pooled turning
 * sheets, keeping textures pinned while airborne and synchronizing stack thickness with each leaf.
 */
export class FlipWaveController {
  private activeWave: FlipWave | null = null;
  private pendingWaveSlots: SpreadTexPair[] | null = null;
  private flipGen = 0;

  constructor(private readonly host: FlipWaveHost) {}

  hasActiveFlip(): boolean {
    return Boolean(this.activeWave) || this.host.getRig().flipPool.some((f) => f.active);
  }

  hasPendingOrActive(): boolean {
    return Boolean(this.activeWave || this.pendingWaveSlots);
  }

  isWaveActive(): boolean {
    return Boolean(this.activeWave);
  }

  isTextureInUse(tex: THREE.Texture): boolean {
    for (const f of this.host.getRig().flipPool) {
      if (!f.active) continue;
      if (f.frontMat.map === tex || f.backMat.map === tex) return true;
    }
    if (this.activeWave) {
      for (const s of this.activeWave.slots) {
        if (s.left === tex || s.right === tex) return true;
      }
    }
    if (this.pendingWaveSlots) {
      for (const s of this.pendingWaveSlots) {
        if (s.left === tex || s.right === tex) return true;
      }
    }
    return false;
  }

  cancelAndSettle(commitPending: boolean): void {
    this.flipGen++;
    this.settleImmediately(commitPending);
  }

  settleImmediately(commitPending: boolean): void {
    const rig = this.host.getRig();
    const cache = this.host.getCache();
    this.pendingWaveSlots = null;
    if (commitPending && this.activeWave) {
      const dest = this.activeWave.slots[this.activeWave.totalLeaves];
      const finalL =
        dest?.left ??
        cache.peekPage(this.activeWave.toSpread.leftPage, 'left', this.activeWave.toSpread);
      const finalR =
        dest?.right ??
        cache.peekPage(this.activeWave.toSpread.rightPage, 'right', this.activeWave.toSpread);
      if (finalL) {
        rig.leftPageMat.map = finalL;
        rig.leftPageMat.needsUpdate = true;
      }
      if (finalR) {
        rig.rightPageMat.map = finalR;
        rig.rightPageMat.needsUpdate = true;
      }
    }
    this.activeWave = null;
    for (const f of rig.flipPool) {
      f.active = false;
      f.leafIndex = -1;
      f.frontMesh.visible = false;
      f.backMesh.visible = false;
      f.frontMesh.castShadow = false;
      f.backMesh.castShadow = false;
    }
  }

  private hasFastImageSource(): boolean {
    const p = this.host.getConfig().pages;
    return Boolean(p.pageUrlTemplate || p.pageUrls || (p.spreads && p.spreads.length > 0));
  }

  private buildWaveSpreads(
    fromSpread: SpreadSlot,
    toSpread: SpreadSlot,
    direction: 1 | -1,
    physicalLeaves: number,
    totalLeaves: number,
  ): { spreads: SpreadSlot[]; sampleSpreads: SpreadSlot[] } {
    const resolver = this.host.getResolver();
    const spreads: SpreadSlot[] = new Array(totalLeaves + 1);
    spreads[0] = fromSpread;
    spreads[totalLeaves] = toSpread;

    if (totalLeaves === 1) {
      return { spreads, sampleSpreads: [] };
    }

    // Exact 1:1 literal consecutive spreads for short turns (2..6 leaves = 4..12 pages).
    if (physicalLeaves === totalLeaves) {
      const uniqueSamples: SpreadSlot[] = [];
      let cur = fromSpread;
      for (let m = 1; m < totalLeaves; m++) {
        const step =
          direction === 1
            ? resolver.getSpread(Math.min(resolver.pageCount, (cur.rightPage || cur.leftPage) + 1))
            : resolver.getSpread(Math.max(0, (cur.leftPage || 1) - 2));
        cur = step;
        spreads[m] = step;
        uniqueSamples.push(step);
      }
      return { spreads, sampleSpreads: uniqueSamples };
    }

    // Larger jump (7..309+ leaves): map wave chronologically across evenly sampled real spreads.
    const desiredSamples = this.hasFastImageSource()
      ? totalLeaves >= 20
        ? 6
        : totalLeaves >= 12
          ? 5
          : 4
      : 1; // Keep raw pdf.js jumps snappy without kicking off 12 PDF canvas renders.

    const sampleSpreads: SpreadSlot[] = [];
    const seenLeft = new Set<number>([fromSpread.leftPage, toSpread.leftPage]);

    // Always include the immediate prefetched neighbor first when available for zero-latency liftoff.
    const immediate =
      direction === 1
        ? resolver.getNextSpread(fromSpread.leftPage, false)
        : resolver.getPrevSpread(fromSpread.leftPage, false);
    if (immediate && !seenLeft.has(immediate.leftPage)) {
      sampleSpreads.push(immediate);
      seenLeft.add(immediate.leftPage);
    }

    const fromL = fromSpread.leftPage;
    const toL = toSpread.leftPage;
    const span = toL - fromL;
    for (let i = 1; i <= desiredSamples; i++) {
      const frac = i / (desiredSamples + 1);
      const probe = Math.max(1, Math.min(resolver.pageCount, Math.round(fromL + span * frac)));
      const sp = resolver.getSpread(probe);
      if (!seenLeft.has(sp.leftPage)) {
        sampleSpreads.push(sp);
        seenLeft.add(sp.leftPage);
      }
    }

    // Sort sampled spreads strictly in travel order so chapters pass sequentially.
    sampleSpreads.sort((a, b) =>
      direction === 1 ? a.leftPage - b.leftPage : b.leftPage - a.leftPage,
    );

    if (sampleSpreads.length === 0) {
      for (let m = 1; m < totalLeaves; m++) spreads[m] = fromSpread;
      return { spreads, sampleSpreads: [] };
    }

    for (let m = 1; m < totalLeaves; m++) {
      const frac = (m - 1) / Math.max(1, totalLeaves - 1);
      const idx = Math.min(sampleSpreads.length - 1, Math.floor(frac * sampleSpreads.length));
      spreads[m] = sampleSpreads[idx];
    }

    return { spreads, sampleSpreads };
  }

  launch(fromSpread: SpreadSlot, toSpread: SpreadSlot, pageDelta: number): void {
    const fGen = ++this.flipGen;

    if (this.host.isReducedMotion() || this.host.getOpenCurrent() < 0.55) {
      this.settleImmediately(false);
      this.host.setCurrentSpread(toSpread);
      this.host.setProgressTarget(toSpread.progress);
      this.host.loadSpreadTextures(toSpread);
      this.host.emitState();
      return;
    }

    const direction: 1 | -1 = pageDelta >= 0 ? 1 : -1;
    const absPages = Math.abs(pageDelta);
    const physicalLeaves = Math.max(1, Math.round(absPages / 2));
    const totalLeaves = computeWaveLeafCount(physicalLeaves);
    const isRiffle = totalLeaves > 1;

    // Cancel any earlier loadSpreadTextures call and retire active hi-res maps lazily
    // (they stay alive while leaf 0 holds startPair and dispose once the wave finishes).
    this.host.invalidateSpreadLoads();
    this.host.retireHiResForFlip();

    // Commit any active wave's destination textures so chained flips start cleanly.
    this.settleImmediately(true);

    // Update UI header/scrubber state immediately so controls respond without lag.
    this.host.setCurrentSpread(toSpread);
    this.host.emitState();

    const { spreads, sampleSpreads } = this.buildWaveSpreads(
      fromSpread,
      toSpread,
      direction,
      physicalLeaves,
      totalLeaves,
    );

    const cache = this.host.getCache();
    const rig = this.host.getRig();
    const blank = cache.getBlankPaper();
    const startLeftTex = rig.leftPageMat.map ?? blank;
    const startRightTex = rig.rightPageMat.map ?? blank;

    // Pair entries by unique leftPage so hot-swapped textures update every referencing slot at once.
    const pairByLeft = new Map<number, SpreadTexPair>();
    const startPair: SpreadTexPair = {
      spread: fromSpread,
      left: startLeftTex,
      right: startRightTex,
    };
    pairByLeft.set(fromSpread.leftPage, startPair);

    const getOrCreatePair = (sp: SpreadSlot): SpreadTexPair => {
      const existing = pairByLeft.get(sp.leftPage);
      if (existing) return existing;
      const pair: SpreadTexPair = {
        spread: sp,
        left: cache.peekPage(sp.leftPage, 'left', sp),
        right: cache.peekPage(sp.rightPage, 'right', sp),
      };
      pairByLeft.set(sp.leftPage, pair);
      return pair;
    };

    const destPair = getOrCreatePair(toSpread);
    const slotPairs = spreads.map((sp) => getOrCreatePair(sp));
    // Pin textures while parallel fetches arrive so the LRU cache cannot evict leaf 1 before liftoff.
    this.pendingWaveSlots = slotPairs;
    let waveStarted = false;

    // Fetch destination + sampled intermediate real spreads in parallel over HTTP/2.
    const fetchPair = (pair: SpreadTexPair): Promise<void> => {
      if (pair.left && pair.right) return Promise.resolve();
      return Promise.all([
        cache.getPageTexture(pair.spread.leftPage, 'left', pair.spread),
        cache.getPageTexture(pair.spread.rightPage, 'right', pair.spread),
      ]).then(([l, r]) => {
        if (this.host.isDisposed()) return;
        pair.left = l;
        pair.right = r;
        const liveRig = this.host.getRig();
        // Hot-swap destination face once the wave is running, or after it has already finished landing.
        // Never touch resting sheets while still in the preload window before beginWave() fires.
        if (fGen === this.flipGen && this.activeWave && pair === destPair) {
          if (this.activeWave.nextToSpawn >= this.activeWave.totalLeaves) {
            if (direction === 1) {
              liveRig.rightPageMat.map = r;
              liveRig.rightPageMat.needsUpdate = true;
            } else {
              liveRig.leftPageMat.map = l;
              liveRig.leftPageMat.needsUpdate = true;
            }
          }
          for (const slot of liveRig.flipPool) {
            if (slot.active && slot.leafIndex === totalLeaves - 1) {
              if (direction === 1) {
                slot.backMat.map = l;
                slot.backMat.needsUpdate = true;
              } else {
                slot.frontMat.map = r;
                slot.frontMat.needsUpdate = true;
              }
            }
          }
          this.host.requestRender();
        } else if (
          waveStarted &&
          fGen === this.flipGen &&
          !this.activeWave &&
          this.host.getCurrentSpread() === toSpread &&
          pair === destPair
        ) {
          liveRig.leftPageMat.map = l;
          liveRig.leftPageMat.needsUpdate = true;
          liveRig.rightPageMat.map = r;
          liveRig.rightPageMat.needsUpdate = true;
          this.host.prefetchNeighbors(toSpread);
          this.host.requestRender();
        }
      });
    };

    const destReadyPromise = fetchPair(destPair);
    const shouldFetchSamples = this.hasFastImageSource() || physicalLeaves <= 2;
    const samplePromises = shouldFetchSamples
      ? sampleSpreads.map((sp) => fetchPair(getOrCreatePair(sp)))
      : [];

    // Choose leaf duration and stagger so short jumps feel tactile and big jumps finish in ~1.2 s
    // while keeping simultaneous airborne leaves comfortably inside POOL_SIZE (14).
    let leafDuration: number;
    let stagger: number;
    if (totalLeaves === 1) {
      leafDuration = 0.46;
      stagger = 0;
    } else if (totalLeaves <= 3) {
      leafDuration = 0.42;
      stagger = 0.1;
    } else if (totalLeaves <= EXACT_LEAF_LIMIT) {
      leafDuration = 0.36;
      stagger = 0.068;
    } else if (totalLeaves <= 14) {
      leafDuration = 0.32;
      stagger = 0.042;
    } else if (totalLeaves <= 24) {
      leafDuration = 0.29;
      stagger = 0.032;
    } else {
      leafDuration = 0.27;
      stagger = 0.027;
    }
    const totalDuration = (totalLeaves - 1) * stagger + leafDuration;

    const beginWave = (): void => {
      if (this.host.isDisposed() || fGen !== this.flipGen || !this.host.isOpen()) return;
      waveStarted = true;
      this.pendingWaveSlots = null;

      const wave: FlipWave = {
        gen: fGen,
        direction,
        totalLeaves,
        nextToSpawn: 0,
        landedCount: 0,
        elapsed: 0,
        stagger,
        leafDuration,
        totalDuration,
        riffle: isRiffle,
        fromProgress: this.host.getProgressCurrent(),
        toProgress: toSpread.progress,
        toSpread,
        slots: slotPairs,
      };
      this.activeWave = wave;
      this.host.setProgressTarget(toSpread.progress);

      // Spawn leaf 0 immediately on frame 0 so liftoff begins without a blank frame.
      this.spawnWaveLeaf(wave, 0);
      this.host.emitState();
      this.host.requestRender();
    };

    const allCached =
      Boolean(destPair.left && destPair.right) &&
      (!shouldFetchSamples ||
        sampleSpreads.every((sp) => {
          const pr = pairByLeft.get(sp.leftPage);
          return Boolean(pr?.left && pr?.right);
        }));

    if (allCached) {
      beginWave();
      return;
    }

    // Brief preload grace window so destination + sampled real pages are painted before liftoff.
    const waitMs = totalLeaves <= EXACT_LEAF_LIMIT ? 300 : 340;
    const allNeeded = Promise.all([destReadyPromise, ...samplePromises]);
    const cap = new Promise<void>((resolve) => window.setTimeout(resolve, waitMs));
    void Promise.race([allNeeded, cap]).then(beginWave);
  }

  private acquireFlipSlot(wave: FlipWave): ActiveFlip {
    const flipPool = this.host.getRig().flipPool;
    for (const slot of flipPool) {
      if (!slot.active) return slot;
    }
    // Extreme frame-spike fallback: retire oldest airborne leaf and commit its landed face first.
    let oldest = flipPool[0];
    for (const slot of flipPool) {
      if (slot.leafIndex < oldest.leafIndex) oldest = slot;
    }
    this.retireFlipSlot(wave, oldest);
    return oldest;
  }

  private resolveFaceTexture(
    wave: FlipWave,
    slotIndex: number,
    side: 'left' | 'right',
  ): THREE.Texture {
    const pair = wave.slots[slotIndex];
    const direct = side === 'left' ? pair?.left : pair?.right;
    if (direct) return direct;
    // Search nearest already-loaded neighbor spread so a slow CDN image never flashes blank paper.
    for (let dist = 1; dist <= wave.totalLeaves; dist++) {
      const a = slotIndex - dist;
      if (a >= 0) {
        const t = side === 'left' ? wave.slots[a].left : wave.slots[a].right;
        if (t) return t;
      }
      const b = slotIndex + dist;
      if (b <= wave.totalLeaves) {
        const t = side === 'left' ? wave.slots[b].left : wave.slots[b].right;
        if (t) return t;
      }
    }
    return this.host.getCache().getBlankPaper();
  }

  private spawnWaveLeaf(wave: FlipWave, leafIndex: number): void {
    const slot = this.acquireFlipSlot(wave);
    const rig = this.host.getRig();
    const dir = wave.direction;

    slot.active = true;
    slot.leafIndex = leafIndex;
    slot.startTime = leafIndex * wave.stagger;
    slot.duration = wave.leafDuration;
    slot.direction = dir;
    slot.riffle = wave.riffle;
    slot.rightLift = 0.005;
    slot.leftLift = 0.005;
    // Limit simultaneous shadow casters during fast dense riffles to avoid dark over-stacking.
    slot.castShadowEligible =
      wave.totalLeaves <= 4 ||
      leafIndex === 0 ||
      leafIndex === wave.totalLeaves - 1 ||
      leafIndex % 3 === 0;

    if (dir === 1) {
      slot.frontMat.map = this.resolveFaceTexture(wave, leafIndex, 'right');
      slot.backMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'left');
      // Reveal the next spread's right face right underneath the lifting leaf.
      rig.rightPageMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'right');
      rig.rightPageMat.needsUpdate = true;
    } else {
      slot.backMat.map = this.resolveFaceTexture(wave, leafIndex, 'left');
      slot.frontMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'right');
      // Reveal the next spread's left face right underneath the lifting leaf.
      rig.leftPageMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'left');
      rig.leftPageMat.needsUpdate = true;
    }
    slot.frontMat.needsUpdate = true;
    slot.backMat.needsUpdate = true;

    const d = this.host.getDims();
    const prof = this.host.getOpenPageProfile();
    const raw = Math.max(0, Math.min(1, (wave.elapsed - slot.startTime) / slot.duration));
    const t = dir === 1 ? raw : 1 - raw;

    updateTurningSheetPair(slot.frontGeo, slot.backGeo, {
      t,
      pageW: d.pageW,
      pageH: d.pageH,
      gutterX: prof.gutterX,
      gutterZ: prof.gutterZ,
      rightEdgeZ: prof.rightT,
      leftEdgeZ: prof.leftT,
      archHeight: prof.archH,
      rightLift: slot.rightLift,
      leftLift: slot.leftLift,
      riffle: slot.riffle,
    });

    slot.frontMesh.visible = true;
    slot.backMesh.visible = true;
    slot.frontMesh.castShadow = false;
    slot.backMesh.castShadow = false;
    wave.nextToSpawn = Math.max(wave.nextToSpawn, leafIndex + 1);
  }

  private retireFlipSlot(wave: FlipWave, slot: ActiveFlip): void {
    const rig = this.host.getRig();
    // Synchronously commit the landed leaf's visible face onto the destination resting sheet
    // BEFORE hiding this leaf so the resting stack updates live without a 1-frame flash.
    const landedSlotIdx = slot.leafIndex + 1;
    if (wave.direction === 1) {
      rig.leftPageMat.map = this.resolveFaceTexture(wave, landedSlotIdx, 'left');
      rig.leftPageMat.needsUpdate = true;
    } else {
      rig.rightPageMat.map = this.resolveFaceTexture(wave, landedSlotIdx, 'right');
      rig.rightPageMat.needsUpdate = true;
    }
    slot.active = false;
    slot.leafIndex = -1;
    slot.frontMesh.visible = false;
    slot.backMesh.visible = false;
    slot.frontMesh.castShadow = false;
    slot.backMesh.castShadow = false;
    wave.landedCount++;
  }

  step(dt: number): boolean {
    const wave = this.activeWave;
    if (!wave) return false;

    const rig = this.host.getRig();
    wave.elapsed += dt;

    // Drive left/right paper half-block thickness in lockstep with the cascading page wave.
    const wf = Math.max(0, Math.min(1, wave.elapsed / Math.max(0.01, wave.totalDuration)));
    const easedWf = wf < 0.5 ? 2 * wf * wf : 1 - Math.pow(-2 * wf + 2, 2) / 2;
    this.host.setProgressCurrent(THREE.MathUtils.lerp(wave.fromProgress, wave.toProgress, easedWf));

    // 1. Retire any leaves that finished landing (oldest first so the newest landed page stays on top).
    const finished = rig.flipPool
      .filter((s) => s.active && (wave.elapsed - s.startTime) / s.duration >= 1)
      .sort((a, b) => a.leafIndex - b.leafIndex);
    for (const s of finished) {
      this.retireFlipSlot(wave, s);
    }

    // 2. Spawn any new leaves whose stagger time has arrived.
    while (wave.nextToSpawn < wave.totalLeaves && wave.elapsed >= wave.nextToSpawn * wave.stagger) {
      const idx = wave.nextToSpawn;
      // If a huge dt jumped completely past this leaf's lifetime, commit its face directly.
      if ((wave.elapsed - idx * wave.stagger) / wave.leafDuration >= 1) {
        if (wave.direction === 1) {
          rig.rightPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'right');
          rig.leftPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'left');
        } else {
          rig.leftPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'left');
          rig.rightPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'right');
        }
        rig.leftPageMat.needsUpdate = true;
        rig.rightPageMat.needsUpdate = true;
        wave.nextToSpawn = idx + 1;
        wave.landedCount++;
        continue;
      }
      this.spawnWaveLeaf(wave, idx);
    }

    // 3. Update geometry for all currently airborne leaves against the shared resting stack profile.
    const d = this.host.getDims();
    const { gutterX, gutterZ, rightT, leftT, archH } = this.host.getOpenPageProfile();
    let anyActive = false;
    for (const slot of rig.flipPool) {
      if (!slot.active) continue;
      anyActive = true;
      const raw = Math.max(0, Math.min(1, (wave.elapsed - slot.startTime) / slot.duration));
      const t = slot.direction === 1 ? raw : 1 - raw;

      const airborne = slot.castShadowEligible && raw > 0.04 && raw < 0.96;
      slot.frontMesh.castShadow = airborne;
      slot.backMesh.castShadow = airborne;

      updateTurningSheetPair(slot.frontGeo, slot.backGeo, {
        t,
        pageW: d.pageW,
        pageH: d.pageH,
        gutterX,
        gutterZ,
        rightEdgeZ: rightT,
        leftEdgeZ: leftT,
        archHeight: archH,
        rightLift: slot.rightLift,
        leftLift: slot.leftLift,
        riffle: slot.riffle,
      });
    }

    // 4. Finalize synchronously once every leaf in the wave has landed.
    if (!anyActive && wave.nextToSpawn >= wave.totalLeaves) {
      const cache = this.host.getCache();
      const dest = wave.slots[wave.totalLeaves];
      const toSpread = wave.toSpread;
      const finalL = dest?.left ?? cache.peekPage(toSpread.leftPage, 'left', toSpread);
      const finalR = dest?.right ?? cache.peekPage(toSpread.rightPage, 'right', toSpread);
      if (finalL) {
        rig.leftPageMat.map = finalL;
        rig.leftPageMat.needsUpdate = true;
      }
      if (finalR) {
        rig.rightPageMat.map = finalR;
        rig.rightPageMat.needsUpdate = true;
      }
      this.host.setProgressCurrent(wave.toProgress);
      this.activeWave = null;
      this.host.setCurrentSpread(toSpread);
      this.host.flushRetiredHiRes();
      if (!finalL || !finalR) {
        this.host.loadSpreadTextures(toSpread);
      } else {
        this.host.prefetchNeighbors(toSpread);
        if (this.host.isReadingZoom()) {
          this.host.requestHiResUpgrade(toSpread);
        }
      }
      this.host.emitState();
      return false;
    }

    return true;
  }
}
