import * as THREE from 'three';
import type { BookConfig, ResolvedDimensions } from './types.js';
import type { RangeResolver } from './ranges.js';
import {
  createCoverGrainTexture,
  createFallbackCoverTexture,
  createGeneratedSpineTexture,
  createPageEdgeTexture,
  loadCoverTexture,
  type PageTextureCache,
} from './page-textures.js';
import {
  createHalfBlockGeometry,
  createSheetBufferGeometry,
  createSpineInnerGeometry,
  createSpineOuterGeometry,
} from './page-geometry.js';
import { POOL_SIZE } from './scene-math.js';

export interface ActiveFlip {
  active: boolean;
  /** Logical leaf index inside the active FlipWave (0 .. totalLeaves - 1). */
  leafIndex: number;
  /** Wave-relative elapsed time in seconds when this leaf launched. */
  startTime: number;
  duration: number;
  direction: 1 | -1; // 1 = forward (right->left), -1 = backward (left->right)
  /** Z-lift above resting stack when positioned on the right (t = 0). */
  rightLift: number;
  /** Z-lift above resting stack when positioned on the left (t = 1). */
  leftLift: number;
  riffle: boolean;
  castShadowEligible: boolean;
  frontMesh: THREE.Mesh;
  backMesh: THREE.Mesh;
  frontGeo: THREE.BufferGeometry;
  backGeo: THREE.BufferGeometry;
  frontMat: THREE.MeshStandardMaterial;
  backMat: THREE.MeshStandardMaterial;
}

export interface BookRig {
  spinePivot: THREE.Group;
  frontPivot: THREE.Group;
  headbandsGroup: THREE.Group;
  hingeBackMesh: THREE.Mesh | null;
  hingeFrontMesh: THREE.Mesh | null;
  rightBlock: THREE.Mesh;
  leftBlock: THREE.Mesh;
  rightBlockGeo: THREE.BufferGeometry;
  leftBlockGeo: THREE.BufferGeometry;
  rightPageMesh: THREE.Mesh;
  leftPageMesh: THREE.Mesh;
  rightPageGeo: THREE.BufferGeometry;
  leftPageGeo: THREE.BufferGeometry;
  rightPageMat: THREE.MeshStandardMaterial;
  leftPageMat: THREE.MeshStandardMaterial;
  rightHiMesh: THREE.Mesh;
  leftHiMesh: THREE.Mesh;
  rightHiMat: THREE.MeshStandardMaterial;
  leftHiMat: THREE.MeshStandardMaterial;
  flipPool: ActiveFlip[];
  dispose(): void;
}

export interface BuildBookAssemblyParams {
  bookRoot: THREE.Group;
  config: BookConfig;
  dims: ResolvedDimensions;
  resolver: RangeResolver;
  cache: PageTextureCache;
  maxAnisotropy: number;
  coverTexCache: Map<string, THREE.Texture>;
  isSceneDisposed: () => boolean;
  onRenderNeeded: () => void;
  onCoversLoaded?: () => void;
}

function normalizeCoverKey(url: string): string {
  if (typeof window === 'undefined' || !window.location?.href) return url;
  try {
    return new URL(url, window.location.href).href;
  } catch {
    return url;
  }
}

function makeHeadbandTexture(accentHex: string, lightHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 16;
  const ctx = c.getContext('2d')!;
  for (let x = 0; x < 64; x += 8) {
    ctx.fillStyle = (x / 8) % 2 === 0 ? accentHex : lightHex;
    ctx.fillRect(x, 0, 8, 16);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.repeat.set(3, 1);
  return t;
}

/**
 * Constructs the full physical book mesh hierarchy (twin-hinge boards, rounded/flat spine,
 * headbands, left/right paper half-blocks, curved resting sheets, hi-res crossfade overlays,
 * and pooled double-sided turning sheets) and tracks all GPU resources for deterministic disposal.
 */
export function buildBookAssembly(params: BuildBookAssemblyParams): BookRig {
  const {
    bookRoot,
    config,
    dims: d,
    resolver,
    cache,
    maxAnisotropy,
    coverTexCache,
    isSceneDisposed,
    onRenderNeeded,
    onCoversLoaded,
  } = params;

  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  const disposableTexs: THREE.Texture[] = [];
  let rigDisposed = false;

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposableGeos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposableMats.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposableTexs.push(t);
    return t;
  };

  const spinePivot = new THREE.Group();
  const frontPivot = new THREE.Group();
  const headbandsGroup = new THREE.Group();
  let hingeBackMesh: THREE.Mesh | null = null;
  let hingeFrontMesh: THREE.Mesh | null = null;
  const flipPool: ActiveFlip[] = [];

  const baseColor = config.cover.baseColor ?? '#1B3348';
  const paperColor = config.theme?.paperColor ?? '#FAF7F0';
  const accentColor = config.theme?.accentColor ?? '#A33A1F';
  const headbandColor = config.theme?.headbandColor ?? accentColor;
  const finish = config.cover.finish ?? 'matte';

  const grain = createCoverGrainTexture(finish);
  trackTex(grain.roughnessMap);
  trackTex(grain.bumpMap);

  const coverBaseMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: grain.roughness,
      roughnessMap: grain.roughnessMap,
      bumpMap: grain.bumpMap,
      bumpScale: grain.bumpScale,
      metalness: 0.02,
    }),
  );

  const frontFaceMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: grain.roughness,
      roughnessMap: grain.roughnessMap,
      bumpMap: grain.bumpMap,
      bumpScale: grain.bumpScale,
      metalness: 0.02,
    }),
  );

  const backFaceMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: grain.roughness,
      roughnessMap: grain.roughnessMap,
      bumpMap: grain.bumpMap,
      bumpScale: grain.bumpScale,
      metalness: 0.02,
    }),
  );

  const spineFaceMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: grain.roughness,
      roughnessMap: grain.roughnessMap,
      bumpMap: grain.bumpMap,
      bumpScale: grain.bumpScale,
      metalness: 0.02,
    }),
  );

  // Load cover textures with a persistent URL cache (survives updateConfig rebuilds without
  // reload flash). Generated fallback typography renders only when no URL is given or loading fails.
  const pendingCoverLoads: Promise<void>[] = [];

  const bindCoverFace = (
    url: string | undefined,
    mat: THREE.MeshStandardMaterial,
    makeFallback: () => THREE.CanvasTexture,
  ): void => {
    if (!url) {
      mat.color.set('#ffffff');
      mat.map = trackTex(makeFallback());
      mat.needsUpdate = true;
      return;
    }
    const cacheKey = normalizeCoverKey(url);
    const cached = coverTexCache.get(cacheKey);
    if (cached) {
      mat.color.set('#ffffff');
      mat.map = cached;
      mat.needsUpdate = true;
      return;
    }
    mat.color.set(baseColor);
    mat.map = null;
    mat.needsUpdate = true;
    let usedFallback = false;
    const p = loadCoverTexture(
      url,
      () => {
        usedFallback = true;
        return makeFallback();
      },
      maxAnisotropy,
    ).then((loadedTex) => {
      if (isSceneDisposed()) {
        loadedTex.dispose();
        return;
      }
      let tex = loadedTex;
      if (!usedFallback) {
        const existing = coverTexCache.get(cacheKey);
        if (existing) {
          loadedTex.dispose();
          tex = existing;
        } else {
          coverTexCache.set(cacheKey, loadedTex);
        }
      }
      if (rigDisposed) {
        if (usedFallback) tex.dispose();
        return;
      }
      if (usedFallback) {
        trackTex(tex);
      }
      mat.color.set('#ffffff');
      mat.map = tex;
      mat.needsUpdate = true;
      onRenderNeeded();
    });
    pendingCoverLoads.push(p);
  };

  bindCoverFace(config.cover.front, frontFaceMat, () =>
    createFallbackCoverTexture(config, 'front'),
  );
  bindCoverFace(config.cover.back, backFaceMat, () => createFallbackCoverTexture(config, 'back'));
  bindCoverFace(config.cover.spine, spineFaceMat, () =>
    createGeneratedSpineTexture(config, d.spineW / d.boardH),
  );

  if (onCoversLoaded) {
    if (pendingCoverLoads.length === 0) {
      queueMicrotask(() => {
        if (!isSceneDisposed() && !rigDisposed) {
          onCoversLoaded();
        }
      });
    } else {
      void Promise.all(pendingCoverLoads).then(() => {
        if (!isSceneDisposed() && !rigDisposed) {
          onCoversLoaded();
        }
      });
    }
  }

  const frontEndpaperMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: cache.getEndpaper('front'),
      roughness: 0.88,
      metalness: 0,
    }),
  );
  const backEndpaperMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: cache.getEndpaper('back'),
      roughness: 0.88,
      metalness: 0,
    }),
  );

  // 1. Back cover board (anchors flat along +X, top inner face at z = 0).
  const backGeo = trackGeo(new THREE.BoxGeometry(d.boardW, d.boardH, d.boardT));
  backGeo.translate(d.boardW / 2, 0, -d.boardT / 2);
  const backBoard = new THREE.Mesh(backGeo, [
    coverBaseMat, // +X fore-edge
    coverBaseMat, // -X spine
    coverBaseMat, // +Y head
    coverBaseMat, // -Y tail
    backEndpaperMat, // +Z inner face
    backFaceMat, // -Z outer back cover
  ]);
  backBoard.castShadow = true;
  backBoard.receiveShadow = true;
  bookRoot.add(backBoard);

  // Subtle casebound debossed hinge groove on back outer face.
  if (d.hasHingeGroove) {
    const grooveMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: '#090D12',
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );
    const grooveGeo = trackGeo(new THREE.PlaneGeometry(0.022, d.boardH * 0.996));
    hingeBackMesh = new THREE.Mesh(grooveGeo, grooveMat);
    hingeBackMesh.position.set(0.075, 0, -d.boardT - 0.0008);
    hingeBackMesh.rotation.y = Math.PI;
    bookRoot.add(hingeBackMesh);
  }

  // 2. Twin-hinge spine linkage attached to back board left edge (x = 0, z = -boardT/2).
  const spineSpan = d.blockT + d.boardT;
  spinePivot.position.set(0, 0, -d.boardT / 2);
  bookRoot.add(spinePivot);

  const spineOuterGeo = trackGeo(
    createSpineOuterGeometry(d.spineW, d.boardH, d.spineShape === 'rounded'),
  );
  spineOuterGeo.translate(-d.boardT * 0.15, 0, -d.boardT / 2);
  const spineOuter = new THREE.Mesh(spineOuterGeo, spineFaceMat);
  spineOuter.castShadow = true;
  spineOuter.receiveShadow = true;
  spinePivot.add(spineOuter);

  const spineInnerGeo = trackGeo(
    createSpineInnerGeometry(spineSpan, d.boardH, Math.max(0.008, d.boardT * 0.9)),
  );
  spineInnerGeo.translate(-d.boardT * 0.15, 0, 0);
  const spineInner = new THREE.Mesh(spineInnerGeo, coverBaseMat);
  spineInner.castShadow = true;
  spinePivot.add(spineInner);

  // 3. Front cover board hinged at the outer edge of the spine.
  frontPivot.position.set(0, 0, spineSpan);
  spinePivot.add(frontPivot);

  const frontGeo = trackGeo(new THREE.BoxGeometry(d.boardW, d.boardH, d.boardT));
  frontGeo.translate(d.boardW / 2, 0, 0);
  const frontBoard = new THREE.Mesh(frontGeo, [
    coverBaseMat, // +X fore-edge
    coverBaseMat, // -X spine
    coverBaseMat, // +Y head
    coverBaseMat, // -Y tail
    frontFaceMat, // +Z outer front cover
    frontEndpaperMat, // -Z inner front endpaper
  ]);
  frontBoard.castShadow = true;
  frontBoard.receiveShadow = true;
  frontPivot.add(frontBoard);

  if (d.hasHingeGroove) {
    const grooveMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: '#090D12',
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );
    const grooveGeo = trackGeo(new THREE.PlaneGeometry(0.022, d.boardH * 0.996));
    hingeFrontMesh = new THREE.Mesh(grooveGeo, grooveMat);
    hingeFrontMesh.position.set(0.075, 0, d.boardT / 2 + 0.0008);
    frontPivot.add(hingeFrontMesh);
  }

  // 4. Optional decorative cloth headbands (head & tail of casebound spine).
  if (d.headbands && d.blockT >= 0.05) {
    const hbTex = trackTex(makeHeadbandTexture(headbandColor, paperColor));
    const hbMat = trackMat(
      new THREE.MeshStandardMaterial({ map: hbTex, roughness: 0.92, metalness: 0 }),
    );
    const hbGeo = trackGeo(new THREE.CylinderGeometry(0.011, 0.011, d.blockT * 0.96, 10));
    hbGeo.rotateX(Math.PI / 2);

    const topHb = new THREE.Mesh(hbGeo, hbMat);
    topHb.position.set(0.012, d.pageH / 2 + 0.002, d.blockT / 2);
    const botHb = new THREE.Mesh(hbGeo, hbMat);
    botHb.position.set(0.012, -d.pageH / 2 - 0.002, d.blockT / 2);
    headbandsGroup.add(topHb, botHb);
    bookRoot.add(headbandsGroup);
  }

  // 5. Dynamic right & left paper half-blocks with optional fore-edge range markers.
  const showMarkers = config.pages.mode === 'ranges' && (config.pages.foreEdgeMarkers ?? true);

  const foreEdgeTex = trackTex(
    createPageEdgeTexture({
      paperColor,
      accentColor,
      pageCount: d.pageCount,
      ranges: resolver.ranges,
      showMarkers,
      axis: 'u',
    }),
  );
  const headTailTex = trackTex(
    createPageEdgeTexture({
      paperColor,
      accentColor,
      pageCount: d.pageCount,
      ranges: resolver.ranges,
      showMarkers: false,
      axis: 'v',
    }),
  );

  const foreEdgeMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: foreEdgeTex,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.2,
    }),
  );
  const headTailMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: headTailTex,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.2,
    }),
  );
  const blockPlainMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: paperColor,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.16,
    }),
  );
  // Dedicated top cap tucked beneath the curved resting page: positive polygonOffset ensures
  // it never wins the depth test over the printed page at steep oblique camera angles.
  const blockTopMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: paperColor,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.16,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    }),
  );

  const rightBlockGeo = trackGeo(createHalfBlockGeometry(d.pageW, d.pageH, d.blockT, 'right'));
  const rightBlock = new THREE.Mesh(rightBlockGeo, [
    foreEdgeMat, // +X fore-edge (striped leaves + subtle range ticks)
    blockPlainMat, // -X spine
    headTailMat, // +Y head
    headTailMat, // -Y tail
    blockTopMat, // +Z top surface (recessed beneath curved resting page when open)
    blockPlainMat, // -Z bottom touching endpaper
  ]);
  rightBlock.castShadow = true;
  rightBlock.receiveShadow = true;
  rightBlock.frustumCulled = false;
  bookRoot.add(rightBlock);

  const leftBlockGeo = trackGeo(createHalfBlockGeometry(d.pageW, d.pageH, d.blockT, 'left'));
  const leftBlock = new THREE.Mesh(leftBlockGeo, [
    blockPlainMat, // +X spine
    foreEdgeMat, // -X fore-edge
    headTailMat, // +Y head
    headTailMat, // -Y tail
    blockTopMat, // +Z top surface (recessed beneath curved resting page when open)
    blockPlainMat, // -Z bottom touching endpaper
  ]);
  leftBlock.castShadow = true;
  leftBlock.receiveShadow = true;
  leftBlock.frustumCulled = false;
  bookRoot.add(leftBlock);

  // 6. Curved top resting pages (low envMapIntensity preserves warm cream stock and dark ink contrast).
  const rightPageGeo = trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right'));
  const leftPageGeo = trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'left'));

  const rightPageMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: cache.getBlankPaper(),
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.14,
    }),
  );
  const leftPageMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: cache.getBlankPaper(),
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.14,
    }),
  );

  const rightPageMesh = new THREE.Mesh(rightPageGeo, rightPageMat);
  rightPageMesh.receiveShadow = true;
  rightPageMesh.frustumCulled = false;
  const leftPageMesh = new THREE.Mesh(leftPageGeo, leftPageMat);
  leftPageMesh.receiveShadow = true;
  leftPageMesh.frustumCulled = false;
  bookRoot.add(rightPageMesh, leftPageMesh);

  // Lightweight transparent overlays sharing exact resting BufferGeometries to crossfade
  // hi-res textures smoothly over base textures in reading zoom (hidden when idle).
  const rightHiMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: null,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.14,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  const leftHiMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: null,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      envMapIntensity: 0.14,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  const rightHiMesh = new THREE.Mesh(rightPageGeo, rightHiMat);
  rightHiMesh.visible = false;
  rightHiMesh.receiveShadow = true;
  rightHiMesh.frustumCulled = false;
  rightHiMesh.renderOrder = 2;
  const leftHiMesh = new THREE.Mesh(leftPageGeo, leftHiMat);
  leftHiMesh.visible = false;
  leftHiMesh.receiveShadow = true;
  leftHiMesh.frustumCulled = false;
  leftHiMesh.renderOrder = 2;
  bookRoot.add(rightHiMesh, leftHiMesh);

  // 7. Pooled double-sided turning sheets (recycled across single turns and multi-leaf riffles).
  for (let i = 0; i < POOL_SIZE; i++) {
    const fGeo = trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right', false));
    const bGeo = trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right', true));
    // Mirror backGeo UVs so once rotated 180 deg onto the left side it reads left-to-right cleanly.
    const bUv = bGeo.getAttribute('uv') as THREE.BufferAttribute;
    for (let k = 0; k < bUv.count; k++) {
      bUv.setX(k, 1 - bUv.getX(k));
    }
    bUv.needsUpdate = true;

    const fMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: cache.getBlankPaper(),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.14,
      }),
    );
    const bMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: cache.getBlankPaper(),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.14,
      }),
    );

    const fMesh = new THREE.Mesh(fGeo, fMat);
    const bMesh = new THREE.Mesh(bGeo, bMat);
    fMesh.visible = false;
    bMesh.visible = false;
    fMesh.castShadow = true;
    bMesh.castShadow = true;
    fMesh.frustumCulled = false;
    bMesh.frustumCulled = false;
    bookRoot.add(fMesh, bMesh);

    flipPool.push({
      active: false,
      leafIndex: -1,
      startTime: 0,
      duration: 0.46,
      direction: 1,
      rightLift: 0.006,
      leftLift: 0.006,
      riffle: false,
      castShadowEligible: true,
      frontMesh: fMesh,
      backMesh: bMesh,
      frontGeo: fGeo,
      backGeo: bGeo,
      frontMat: fMat,
      backMat: bMat,
    });
  }

  return {
    spinePivot,
    frontPivot,
    headbandsGroup,
    hingeBackMesh,
    hingeFrontMesh,
    rightBlock,
    leftBlock,
    rightBlockGeo,
    leftBlockGeo,
    rightPageMesh,
    leftPageMesh,
    rightPageGeo,
    leftPageGeo,
    rightPageMat,
    leftPageMat,
    rightHiMesh,
    leftHiMesh,
    rightHiMat,
    leftHiMat,
    flipPool,
    dispose() {
      rigDisposed = true;
      bookRoot.clear();
      spinePivot.clear();
      frontPivot.clear();
      headbandsGroup.clear();
      flipPool.length = 0;
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
      for (const t of disposableTexs) t.dispose();
      disposableGeos.length = 0;
      disposableMats.length = 0;
      disposableTexs.length = 0;
    },
  };
}
