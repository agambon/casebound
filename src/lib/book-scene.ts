import * as THREE from 'three';
import type {
  BookConfig,
  BookStateSnapshot,
  CameraPreset,
  ResolvedDimensions,
  SpreadSlot,
} from './types.js';
import { resolveBookDimensions } from './binding.js';
import { createRangeResolver, type RangeResolver } from './ranges.js';
import {
  createCoverGrainTexture,
  createFallbackCoverTexture,
  createGeneratedSpineTexture,
  createPageEdgeTexture,
  loadCoverTexture,
  PageTextureCache,
} from './page-textures.js';
import {
  createContactShadowTexture,
  createHalfBlockGeometry,
  createSheetBufferGeometry,
  createSpineInnerGeometry,
  createSpineOuterGeometry,
  createStudioEnvironment,
  updateHalfBlockGeometry,
  updateRestingPageGeometry,
  updateTurningSheetPair,
} from './page-geometry.js';

import {
  EXACT_LEAF_LIMIT,
  POOL_SIZE,
  clampZoomPanTarget,
  computePresetOrbit,
  computeWaveLeafCount,
  computeZoomReadingOrbit,
  damp,
  normalizeAngleDelta,
  type OrbitState,
} from './scene-math.js';

interface ActiveFlip {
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

interface SpreadTexPair {
  spread: SpreadSlot;
  left: THREE.Texture | null;
  right: THREE.Texture | null;
}

interface FlipWave {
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

/**
 * Self-contained Three.js PBR scene controller for a physical book object.
 * Uses render-on-demand scheduling so idle books consume zero GPU cycles.
 */
export class BookScene {
  private config: BookConfig;
  private dims: ResolvedDimensions;
  private resolver: RangeResolver;
  private cache: PageTextureCache;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly envTex: THREE.Texture;
  private readonly shadowPlane: THREE.Mesh;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;

  private bookRoot = new THREE.Group();
  private bookTiltGroup = new THREE.Group();
  private spinePivot = new THREE.Group();
  private frontPivot = new THREE.Group();

  private rightBlock!: THREE.Mesh;
  private leftBlock!: THREE.Mesh;
  private rightBlockGeo!: THREE.BufferGeometry;
  private leftBlockGeo!: THREE.BufferGeometry;
  private rightPageMesh!: THREE.Mesh;
  private leftPageMesh!: THREE.Mesh;
  private rightPageGeo!: THREE.BufferGeometry;
  private leftPageGeo!: THREE.BufferGeometry;
  private rightPageMat!: THREE.MeshStandardMaterial;
  private leftPageMat!: THREE.MeshStandardMaterial;
  private rightHiMesh!: THREE.Mesh;
  private leftHiMesh!: THREE.Mesh;
  private rightHiMat!: THREE.MeshStandardMaterial;
  private leftHiMat!: THREE.MeshStandardMaterial;
  private headbandsGroup = new THREE.Group();
  private hingeBackMesh: THREE.Mesh | null = null;
  private hingeFrontMesh: THREE.Mesh | null = null;

  private disposableGeos: THREE.BufferGeometry[] = [];
  private disposableMats: THREE.Material[] = [];
  private disposableTexs: THREE.Texture[] = [];

  private flipPool: ActiveFlip[] = [];
  private currentSpread: SpreadSlot;
  private activeWave: FlipWave | null = null;
  private pendingWaveSlots: SpreadTexPair[] | null = null;
  private loadGen = 0;
  private coverGen = 0;
  private flipGen = 0;
  private coverTexCache = new Map<string, THREE.Texture>();
  private initialCoversNotified = false;

  private isOpen = false;
  private currentView: CameraPreset = 'hero';
  private openCurrent = 0;
  private openTarget = 0;
  private progressCurrent = 0.02;
  private progressTarget = 0.02;
  private tiltCurrent = 0; // 0 = upright display pose, ~1 = tilted open reading pose
  private tiltTarget = 0;
  private flattenCurrent = 0; // 0 = natural bound page arch, 1 = flattened for reading zoom
  private flattenTarget = 0;
  private savedPreZoomState: { orbit: OrbitState; view: CameraPreset } | null = null;
  private readingZoom = false;
  private zoomBaseRadius = 4.2;
  private hiResGen = 0;
  private hiResLeftTex: THREE.Texture | null = null;
  private hiResRightTex: THREE.Texture | null = null;
  private hiResSpreadKey: string | null = null;
  private hiFadeActive = false;
  private hiFadeProgress = 0;
  private retiredHiResTexs: THREE.Texture[] = [];
  private lastEmittedFacingBack = false;
  private lastEmittedZoomFactor = 1;

  private orbitCur: OrbitState = {
    theta: -0.44,
    phi: 0.14,
    radius: 5.2,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
  };
  private orbitTgt: OrbitState = {
    theta: -0.44,
    phi: 0.14,
    radius: 5.2,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
  };

  private rafId: number | null = null;
  private lastTime = 0;
  private needsRender = true;
  private disposed = false;
  private contextLost = false;
  private reducedMotion = false;

  // Pointer interaction state.
  private activePointers = new Map<number, { x: number; y: number }>();
  private dragStart: { x: number; y: number; time: number; moved: boolean } | null = null;
  private pinchStartDist: number | null = null;
  private pinchStartRadius = 5;
  private lastClickTime = 0;
  private resizeObserver: ResizeObserver;
  private lastResizeW = 0;
  private lastResizeH = 0;
  private lastResizeDpr = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  private onChange?: (snap: BookStateSnapshot) => void;
  private onInteract?: () => void;
  private onDoubleClickOpenSpread?: () => void;
  private onRequestOpen?: () => void;
  private onBackdropTap?: () => void;
  private onCoversReady?: () => void;

  constructor(
    private readonly host: HTMLElement,
    config: BookConfig,
    callbacks: {
      onChange?: (snap: BookStateSnapshot) => void;
      onInteract?: () => void;
      onDoubleClickOpenSpread?: () => void;
      onRequestOpen?: () => void;
      onBackdropTap?: () => void;
      onCoversReady?: () => void;
    } = {},
  ) {
    this.config = config;
    this.onChange = callbacks.onChange;
    this.onInteract = callbacks.onInteract;
    this.onDoubleClickOpenSpread = callbacks.onDoubleClickOpenSpread;
    this.onRequestOpen = callbacks.onRequestOpen;
    this.onBackdropTap = callbacks.onBackdropTap;
    this.onCoversReady = callbacks.onCoversReady;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    this.dims = resolveBookDimensions(config.print);
    this.resolver = createRangeResolver(config.pages, this.dims.pageCount);
    this.currentSpread =
      config.initialPage !== undefined
        ? this.resolver.getSpread(config.initialPage)
        : this.resolver.getFirstSpread();

    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    const initDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.lastResizeW = width;
    this.lastResizeH = height;
    this.lastResizeDpr = initDpr;
    this.renderer.setPixelRatio(initDpr);
    this.renderer.setSize(width, height, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'pan-y';
    canvas.style.cursor = 'grab';
    canvas.setAttribute('aria-label', `Interactive 3D view of ${config.title}`);
    host.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.envTex = createStudioEnvironment(this.renderer);
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.58;

    this.camera = new THREE.PerspectiveCamera(32, width / height, 0.08, 45);

    // Three-point archival studio lighting balanced so dark covers shine without washing out cream paper.
    this.hemiLight = new THREE.HemisphereLight('#FFFDF8', '#D7CFC1', 0.46);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#FFF7EC', 1.04);
    this.keyLight.position.set(-2.8, 4.4, 4.8);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 16;
    const sc = 3.2;
    this.keyLight.shadow.camera.left = -sc;
    this.keyLight.shadow.camera.right = sc;
    this.keyLight.shadow.camera.top = sc;
    this.keyLight.shadow.camera.bottom = -sc;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.radius = 3.2;
    this.scene.add(this.keyLight);

    const rimLight = new THREE.DirectionalLight('#DCE8F7', 0.42);
    rimLight.position.set(3.8, 2.2, -3.5);
    this.scene.add(rimLight);

    // Soft studio contact shadow underneath the book.
    this.shadowTex = createContactShadowTexture();
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.0), shadowMat);
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.scene.add(this.shadowPlane);

    this.scene.add(this.bookTiltGroup);
    this.bookTiltGroup.add(this.bookRoot);

    this.cache = new PageTextureCache(
      this.config,
      this.resolver,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.cache.setPinPredicate((tex) => this.isTextureInUse(tex));

    this.buildBookAssembly();

    // Initial state (closed hero or started open).
    if (
      config.initialPage !== undefined ||
      config.initialView === 'open' ||
      config.initialView === 'reading'
    ) {
      this.isOpen = true;
      this.openCurrent = 1;
      this.openTarget = 1;
      this.tiltCurrent = 1;
      this.tiltTarget = 1;
      this.currentView = config.initialView === 'reading' ? 'reading' : 'open';
    } else {
      this.isOpen = false;
      this.currentView = config.initialView ?? 'hero';
    }

    this.progressCurrent = this.currentSpread.progress;
    this.progressTarget = this.currentSpread.progress;

    this.applyCameraPreset(this.currentView, true);
    this.applyBookKinematics();
    void this.loadSpreadTextures(this.currentSpread);

    this.bindEvents(canvas);
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(host);

    this.requestRender();
    this.emitState();
  }

  private clearBookAssembly(): void {
    this.bookRoot.clear();
    this.spinePivot.clear();
    this.frontPivot.clear();
    this.headbandsGroup.clear();
    this.flipPool = [];
    this.hingeBackMesh = null;
    this.hingeFrontMesh = null;

    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    for (const t of this.disposableTexs) t.dispose();
    this.disposableGeos = [];
    this.disposableMats = [];
    this.disposableTexs = [];
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.disposableGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.disposableMats.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.disposableTexs.push(t);
    return t;
  }

  private normalizeCoverKey(url: string): string {
    if (typeof window === 'undefined' || !window.location?.href) return url;
    try {
      return new URL(url, window.location.href).href;
    } catch {
      return url;
    }
  }

  private notifyInitialCoversReady(): void {
    if (this.initialCoversNotified || this.disposed) return;
    this.initialCoversNotified = true;
    // Draw the newly textured cover immediately before the widget fades the canvas in.
    if (!this.contextLost) {
      this.applyBookKinematics();
      this.updateCameraFromOrbit();
      this.renderer.render(this.scene, this.camera);
    }
    this.onCoversReady?.();
  }

  private buildBookAssembly(): void {
    this.clearBookAssembly();
    const d = this.dims;
    const baseColor = this.config.cover.baseColor ?? '#1B3348';
    const paperColor = this.config.theme?.paperColor ?? '#FAF7F0';
    const accentColor = this.config.theme?.accentColor ?? '#A33A1F';
    const headbandColor = this.config.theme?.headbandColor ?? accentColor;
    const finish = this.config.cover.finish ?? 'matte';
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();

    const grain = createCoverGrainTexture(finish);
    this.trackTex(grain.roughnessMap);
    this.trackTex(grain.bumpMap);

    const coverBaseMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: baseColor,
        roughness: grain.roughness,
        roughnessMap: grain.roughnessMap,
        bumpMap: grain.bumpMap,
        bumpScale: grain.bumpScale,
        metalness: 0.02,
      }),
    );

    const frontFaceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: grain.roughness,
        roughnessMap: grain.roughnessMap,
        bumpMap: grain.bumpMap,
        bumpScale: grain.bumpScale,
        metalness: 0.02,
      }),
    );

    const backFaceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: grain.roughness,
        roughnessMap: grain.roughnessMap,
        bumpMap: grain.bumpMap,
        bumpScale: grain.bumpScale,
        metalness: 0.02,
      }),
    );

    const spineFaceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: grain.roughness,
        roughnessMap: grain.roughnessMap,
        bumpMap: grain.bumpMap,
        bumpScale: grain.bumpScale,
        metalness: 0.02,
      }),
    );

    // Load cover textures with a persistent URL cache (survives updateConfig rebuilds with
    // zero reload flash) and a dedicated coverGen so page turns never abort in-flight covers.
    // Generated fallback typography is only rendered when no URL is given or loading fails.
    this.loadGen++;
    const coverToken = ++this.coverGen;
    const pendingCoverLoads: Promise<void>[] = [];

    const bindCoverFace = (
      url: string | undefined,
      mat: THREE.MeshStandardMaterial,
      makeFallback: () => THREE.CanvasTexture,
    ): void => {
      if (!url) {
        mat.color.set('#ffffff');
        mat.map = this.trackTex(makeFallback());
        mat.needsUpdate = true;
        return;
      }
      const cacheKey = this.normalizeCoverKey(url);
      const cached = this.coverTexCache.get(cacheKey);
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
        maxAniso,
      ).then((loadedTex) => {
        if (this.disposed) {
          loadedTex.dispose();
          return;
        }
        let tex = loadedTex;
        if (!usedFallback) {
          const existing = this.coverTexCache.get(cacheKey);
          if (existing) {
            loadedTex.dispose();
            tex = existing;
          } else {
            this.coverTexCache.set(cacheKey, loadedTex);
          }
        }
        if (coverToken !== this.coverGen) {
          if (usedFallback) tex.dispose();
          return;
        }
        if (usedFallback) {
          this.trackTex(tex);
        }
        mat.color.set('#ffffff');
        mat.map = tex;
        mat.needsUpdate = true;
        this.requestRender();
      });
      pendingCoverLoads.push(p);
    };

    bindCoverFace(this.config.cover.front, frontFaceMat, () =>
      createFallbackCoverTexture(this.config, 'front'),
    );
    bindCoverFace(this.config.cover.back, backFaceMat, () =>
      createFallbackCoverTexture(this.config, 'back'),
    );
    bindCoverFace(this.config.cover.spine, spineFaceMat, () =>
      createGeneratedSpineTexture(this.config, d.spineW / d.boardH),
    );

    if (!this.initialCoversNotified) {
      if (pendingCoverLoads.length === 0) {
        queueMicrotask(() => {
          if (!this.disposed && coverToken === this.coverGen) {
            this.notifyInitialCoversReady();
          }
        });
      } else {
        void Promise.all(pendingCoverLoads).then(() => {
          if (!this.disposed && coverToken === this.coverGen) {
            this.notifyInitialCoversReady();
          }
        });
      }
    }

    const frontEndpaperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.cache.getEndpaper('front'),
        roughness: 0.88,
        metalness: 0,
      }),
    );
    const backEndpaperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.cache.getEndpaper('back'),
        roughness: 0.88,
        metalness: 0,
      }),
    );

    // 1. Back cover board (anchors flat along +X, top inner face at z = 0).
    const backGeo = this.trackGeo(new THREE.BoxGeometry(d.boardW, d.boardH, d.boardT));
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
    this.bookRoot.add(backBoard);

    // Subtle casebound debossed hinge groove on back outer face.
    if (d.hasHingeGroove) {
      const grooveMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: '#090D12',
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        }),
      );
      const grooveGeo = this.trackGeo(new THREE.PlaneGeometry(0.022, d.boardH * 0.996));
      this.hingeBackMesh = new THREE.Mesh(grooveGeo, grooveMat);
      this.hingeBackMesh.position.set(0.075, 0, -d.boardT - 0.0008);
      this.hingeBackMesh.rotation.y = Math.PI;
      this.bookRoot.add(this.hingeBackMesh);
    }

    // 2. Twin-hinge spine linkage attached to back board left edge (x = 0, z = -boardT/2).
    const spineSpan = d.blockT + d.boardT;
    this.spinePivot.position.set(0, 0, -d.boardT / 2);
    this.bookRoot.add(this.spinePivot);

    const spineOuterGeo = this.trackGeo(
      createSpineOuterGeometry(d.spineW, d.boardH, d.spineShape === 'rounded'),
    );
    spineOuterGeo.translate(-d.boardT * 0.15, 0, -d.boardT / 2);
    const spineOuter = new THREE.Mesh(spineOuterGeo, spineFaceMat);
    spineOuter.castShadow = true;
    spineOuter.receiveShadow = true;
    this.spinePivot.add(spineOuter);

    const spineInnerGeo = this.trackGeo(
      createSpineInnerGeometry(spineSpan, d.boardH, Math.max(0.008, d.boardT * 0.9)),
    );
    spineInnerGeo.translate(-d.boardT * 0.15, 0, 0);
    const spineInner = new THREE.Mesh(spineInnerGeo, coverBaseMat);
    spineInner.castShadow = true;
    this.spinePivot.add(spineInner);

    // 3. Front cover board hinged at the outer edge of the spine.
    this.frontPivot.position.set(0, 0, spineSpan);
    this.spinePivot.add(this.frontPivot);

    const frontGeo = this.trackGeo(new THREE.BoxGeometry(d.boardW, d.boardH, d.boardT));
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
    this.frontPivot.add(frontBoard);

    if (d.hasHingeGroove) {
      const grooveMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: '#090D12',
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
        }),
      );
      const grooveGeo = this.trackGeo(new THREE.PlaneGeometry(0.022, d.boardH * 0.996));
      this.hingeFrontMesh = new THREE.Mesh(grooveGeo, grooveMat);
      this.hingeFrontMesh.position.set(0.075, 0, d.boardT / 2 + 0.0008);
      this.frontPivot.add(this.hingeFrontMesh);
    }

    // 4. Optional decorative cloth headbands (head & tail of casebound spine).
    if (d.headbands && d.blockT >= 0.05) {
      const hbTex = this.trackTex(this.makeHeadbandTexture(headbandColor, paperColor));
      const hbMat = this.trackMat(
        new THREE.MeshStandardMaterial({ map: hbTex, roughness: 0.92, metalness: 0 }),
      );
      const hbGeo = this.trackGeo(new THREE.CylinderGeometry(0.011, 0.011, d.blockT * 0.96, 10));
      hbGeo.rotateX(Math.PI / 2);

      const topHb = new THREE.Mesh(hbGeo, hbMat);
      topHb.position.set(0.012, d.pageH / 2 + 0.002, d.blockT / 2);
      const botHb = new THREE.Mesh(hbGeo, hbMat);
      botHb.position.set(0.012, -d.pageH / 2 - 0.002, d.blockT / 2);
      this.headbandsGroup.add(topHb, botHb);
      this.bookRoot.add(this.headbandsGroup);
    }

    // 5. Dynamic right & left paper half-blocks with optional fore-edge range markers.
    const showMarkers =
      this.config.pages.mode === 'ranges' && (this.config.pages.foreEdgeMarkers ?? true);

    const foreEdgeTex = this.trackTex(
      createPageEdgeTexture({
        paperColor,
        accentColor,
        pageCount: d.pageCount,
        ranges: this.resolver.ranges,
        showMarkers,
        axis: 'u',
      }),
    );
    const headTailTex = this.trackTex(
      createPageEdgeTexture({
        paperColor,
        accentColor,
        pageCount: d.pageCount,
        ranges: this.resolver.ranges,
        showMarkers: false,
        axis: 'v',
      }),
    );

    const foreEdgeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: foreEdgeTex,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.2,
      }),
    );
    const headTailMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: headTailTex,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.2,
      }),
    );
    const blockPlainMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: paperColor,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.16,
      }),
    );
    // Dedicated top cap tucked beneath the curved resting page: positive polygonOffset ensures
    // it never wins the depth test over the printed page at steep oblique camera angles.
    const blockTopMat = this.trackMat(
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

    this.rightBlockGeo = this.trackGeo(
      createHalfBlockGeometry(d.pageW, d.pageH, d.blockT, 'right'),
    );
    this.rightBlock = new THREE.Mesh(this.rightBlockGeo, [
      foreEdgeMat, // +X fore-edge (shows striped leaves + subtle range ticks!)
      blockPlainMat, // -X spine
      headTailMat, // +Y head
      headTailMat, // -Y tail
      blockTopMat, // +Z top surface (recessed beneath curved resting page when open)
      blockPlainMat, // -Z bottom touching endpaper
    ]);
    this.rightBlock.castShadow = true;
    this.rightBlock.receiveShadow = true;
    this.rightBlock.frustumCulled = false;
    this.bookRoot.add(this.rightBlock);

    this.leftBlockGeo = this.trackGeo(createHalfBlockGeometry(d.pageW, d.pageH, d.blockT, 'left'));
    this.leftBlock = new THREE.Mesh(this.leftBlockGeo, [
      blockPlainMat, // +X spine
      foreEdgeMat, // -X fore-edge
      headTailMat, // +Y head
      headTailMat, // -Y tail
      blockTopMat, // +Z top surface (recessed beneath curved resting page when open)
      blockPlainMat, // -Z bottom touching endpaper
    ]);
    this.leftBlock.castShadow = true;
    this.leftBlock.receiveShadow = true;
    this.leftBlock.frustumCulled = false;
    this.bookRoot.add(this.leftBlock);

    // 6. Curved top resting pages (low envMapIntensity preserves warm cream stock and dark ink contrast).
    this.rightPageGeo = this.trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right'));
    this.leftPageGeo = this.trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'left'));

    this.rightPageMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.cache.getBlankPaper(),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.14,
      }),
    );
    this.leftPageMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.cache.getBlankPaper(),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0,
        envMapIntensity: 0.14,
      }),
    );

    this.rightPageMesh = new THREE.Mesh(this.rightPageGeo, this.rightPageMat);
    this.rightPageMesh.receiveShadow = true;
    this.rightPageMesh.frustumCulled = false;
    this.leftPageMesh = new THREE.Mesh(this.leftPageGeo, this.leftPageMat);
    this.leftPageMesh.receiveShadow = true;
    this.leftPageMesh.frustumCulled = false;
    this.bookRoot.add(this.rightPageMesh, this.leftPageMesh);

    // Lightweight transparent overlays sharing exact resting BufferGeometries to crossfade
    // 1600 px hi-res textures smoothly over 900 px base textures in Zoom mode (hidden when idle).
    this.rightHiMat = this.trackMat(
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
    this.leftHiMat = this.trackMat(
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
    this.rightHiMesh = new THREE.Mesh(this.rightPageGeo, this.rightHiMat);
    this.rightHiMesh.visible = false;
    this.rightHiMesh.receiveShadow = true;
    this.rightHiMesh.frustumCulled = false;
    this.rightHiMesh.renderOrder = 2;
    this.leftHiMesh = new THREE.Mesh(this.leftPageGeo, this.leftHiMat);
    this.leftHiMesh.visible = false;
    this.leftHiMesh.receiveShadow = true;
    this.leftHiMesh.frustumCulled = false;
    this.leftHiMesh.renderOrder = 2;
    this.bookRoot.add(this.rightHiMesh, this.leftHiMesh);

    // 7. Pooled double-sided turning sheets (recycled across single turns and multi-leaf riffles).
    for (let i = 0; i < POOL_SIZE; i++) {
      const fGeo = this.trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right', false));
      const bGeo = this.trackGeo(createSheetBufferGeometry(d.pageW, d.pageH, 'right', true));
      // Mirror backGeo UVs so once rotated 180 deg onto the left side it reads left-to-right cleanly.
      const bUv = bGeo.getAttribute('uv') as THREE.BufferAttribute;
      for (let k = 0; k < bUv.count; k++) {
        bUv.setX(k, 1 - bUv.getX(k));
      }
      bUv.needsUpdate = true;

      const fMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: this.cache.getBlankPaper(),
          vertexColors: true,
          roughness: 0.96,
          metalness: 0,
          envMapIntensity: 0.14,
        }),
      );
      const bMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: this.cache.getBlankPaper(),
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
      this.bookRoot.add(fMesh, bMesh);

      this.flipPool.push({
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
  }

  private makeHeadbandTexture(accentHex: string, lightHex: string): THREE.CanvasTexture {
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

  /** Shared open-book page arch metrics used by both resting sheets and turning leaves. */
  private getOpenPageProfile(): {
    easeO: number;
    spineSpan: number;
    rightT: number;
    leftT: number;
    gutterX: number;
    gutterZ: number;
    archH: number;
    pageReveal: number;
  } {
    const d = this.dims;
    const o = Math.max(0, Math.min(1, this.openCurrent));
    const easeO = o * o * (3 - 2 * o);
    const p = Math.max(0.015, Math.min(0.985, this.progressCurrent));
    const spineSpan = d.blockT + d.boardT;

    const minSlice = Math.min(0.012, d.blockT * 0.2);
    const openRightT = Math.max(minSlice, d.blockT * (1 - p));
    const openLeftT = Math.max(minSlice, d.blockT * p);

    const isParted = easeO > 0.02;
    const rightT = isParted ? openRightT : d.blockT;
    const leftT = isParted ? openLeftT : 0.001;

    // Delay inward shift onto the flattened spine until the twin hinges lay open (> 0.45)
    // so neither half-block clips backward through the outer spine shell while opening.
    const shiftT = Math.max(0, Math.min(1, (easeO - 0.42) / 0.58));
    const spineShift = shiftT * shiftT * (3 - 2 * shiftT);
    const gutterX = -spineSpan * 0.5 * spineShift;
    const gutterZ = Math.min(rightT, leftT) * 0.42 + 0.005;
    const rawArchH = Math.min(d.pageW * 0.105, d.gutterArch * Math.max(0.085, d.blockT * 0.82));
    const archH = rawArchH * (1 - this.flattenCurrent * 0.86);
    const revT = Math.max(0, Math.min(1, (easeO - 0.35) / 0.65));
    const pageReveal = revT * revT * (3 - 2 * revT);

    return { easeO, spineSpan, rightT, leftT, gutterX, gutterZ, archH, pageReveal };
  }

  /** Updates exact twin-hinge cover angles, half-block stack heights, curved spreads, and shadow placement. */
  private applyBookKinematics(): void {
    const d = this.dims;
    const { easeO, spineSpan, rightT, leftT, gutterX, gutterZ, archH, pageReveal } =
      this.getOpenPageProfile();

    // Twin-hinge linkage: closed (0, 0) -> wide open (-pi/2, -pi/2) lying flat on table.
    const hingeTheta = easeO * (Math.PI / 2);
    this.spinePivot.rotation.y = -hingeTheta;
    this.frontPivot.rotation.y = -hingeTheta;

    // Center the whole book neatly at world X = 0 whether closed or spread open.
    const closedCenterX = -d.boardW / 2;
    const openCenterX = spineSpan / 2;
    this.bookRoot.position.x = THREE.MathUtils.lerp(closedCenterX, openCenterX, easeO);
    this.bookRoot.position.z = THREE.MathUtils.lerp(-d.blockT / 2, -d.blockT * 0.25, easeO);

    // Keep book upright when standing closed; lean back subtly when reading open for natural perspective.
    this.bookTiltGroup.rotation.x = -this.tiltCurrent * 0.22;

    // Subtle brightness calibration: closed dark covers take richer studio key, open paper stays warm and legible,
    // and zoomed reading softens shadows with extra even fill for effortless serif clarity.
    const zBlend = Math.max(0, Math.min(1, this.flattenCurrent));
    this.keyLight.intensity = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(1.36, 0.92, easeO),
      0.84,
      zBlend,
    );
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.46, 0.72, zBlend);
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(0.96, 1.02, zBlend);

    // Blend gutter crease smoothly from flat stacked paper (when nearly closed) to arched open spread.
    const rightGutterZ = THREE.MathUtils.lerp(rightT, gutterZ, pageReveal);
    const leftGutterZ = THREE.MathUtils.lerp(leftT, gutterZ, pageReveal);
    const rightOriginX = gutterX + 0.002 * (1 - easeO);

    // Deform right paper half-block resting against back cover board.
    this.rightBlock.position.set(rightOriginX, 0, 0);
    this.rightBlock.scale.set(1, 1, 1);
    updateHalfBlockGeometry(this.rightBlockGeo, {
      gutterZ: rightGutterZ,
      edgeZ: rightT,
      archHeight: archH,
      openAmount: pageReveal,
      clearance: 0.004,
    });

    // Attach left half-block + left printed page flush against the opening front cover inner face
    // so the book parts cleanly at the active spread with zero floating sheet or block sweep.
    const showLeft = easeO > 0.02;
    this.leftBlock.visible = showLeft;
    if (showLeft) {
      const twoTheta = hingeTheta * 2;
      const hx = -spineSpan * Math.sin(hingeTheta);
      const hz = -d.boardT * 0.5 + spineSpan * Math.cos(hingeTheta);
      // Inward normal pointing from front cover inner face into the book block.
      const nx = Math.sin(twoTheta);
      const nz = -Math.cos(twoTheta);
      const ix = hx + (d.boardT * 0.5 + 0.0015) * nx;
      const iz = hz + (d.boardT * 0.5 + 0.0015) * nz;
      // Slide inward onto the flattened spine in sync with rightBlock once hinges flatten.
      const shiftAmt = -gutterX; // 0 when closed -> spineSpan/2 when wide open
      const lx = ix - shiftAmt * Math.cos(twoTheta);
      const lz = iz - shiftAmt * Math.sin(twoTheta);
      const leftRotY = (1 - easeO) * Math.PI;

      this.leftBlock.position.set(lx, 0, lz);
      this.leftBlock.rotation.y = leftRotY;
      this.leftBlock.scale.set(1, 1, 1);
      updateHalfBlockGeometry(this.leftBlockGeo, {
        gutterZ: leftGutterZ,
        edgeZ: leftT,
        archHeight: archH,
        openAmount: pageReveal,
        clearance: 0.004,
      });

      this.leftPageMesh.position.set(lx, 0, lz);
      this.leftPageMesh.rotation.y = leftRotY;
      this.leftHiMesh.position.set(lx, 0, lz);
      this.leftHiMesh.rotation.y = leftRotY;
    }

    // Fade headband visibility gently inside open pose so it stays tucked at spine tips.
    this.headbandsGroup.visible = easeO < 0.72;

    // Show printed interior sheets only once the covers part open, glued straight onto each half-block.
    const pagesVisible = easeO > 0.03;
    this.rightPageMesh.visible = pagesVisible;
    this.leftPageMesh.visible = pagesVisible;
    if (!pagesVisible) {
      this.rightHiMesh.visible = false;
      this.leftHiMesh.visible = false;
    }

    if (pagesVisible) {
      updateRestingPageGeometry(this.rightPageGeo, {
        side: 'right',
        pageW: d.pageW,
        pageH: d.pageH,
        gutterX: rightOriginX,
        gutterZ: rightGutterZ + 0.002,
        edgeZ: rightT + 0.002,
        archHeight: archH,
        openAmount: pageReveal,
      });

      updateRestingPageGeometry(this.leftPageGeo, {
        side: 'left',
        pageW: d.pageW,
        pageH: d.pageH,
        gutterX: 0,
        gutterZ: leftGutterZ + 0.002,
        edgeZ: leftT + 0.002,
        archHeight: archH,
        openAmount: pageReveal,
      });
    }

    // Scale and place soft contact shadow smoothly underneath book width (fade gently inside zoomed overlay).
    const shadowW = THREE.MathUtils.lerp(d.boardW * 1.45, d.boardW * 2.55, easeO);
    const shadowD = THREE.MathUtils.lerp(Math.max(0.95, d.spineW * 3.1), 1.55, easeO);
    this.shadowPlane.scale.set(shadowW / 3.4, shadowD / 2.0, 1);
    this.shadowPlane.position.set(0, -d.boardH / 2 - 0.09, 0.04);
    const sMat = this.shadowPlane.material as THREE.MeshBasicMaterial;
    const isDark = this.config.theme?.mode === 'dark';
    sMat.opacity = THREE.MathUtils.lerp(isDark ? 0.42 : 0.72, isDark ? 0.08 : 0.14, zBlend);
  }

  private getPresetOrbit(preset: CameraPreset): OrbitState {
    return computePresetOrbit(this.dims, preset, this.camera.aspect, this.camera.fov);
  }

  private applyCameraPreset(preset: CameraPreset, instant = false): void {
    this.currentView = preset;
    const next = this.getPresetOrbit(preset);
    this.orbitTgt = {
      ...next,
      theta: instant ? next.theta : normalizeAngleDelta(this.orbitCur.theta, next.theta),
    };
    if (instant || this.reducedMotion) {
      this.orbitCur = { ...next };
      this.updateCameraFromOrbit();
    }
    this.requestRender();
  }

  private updateCameraFromOrbit(): void {
    const { theta, phi, radius, targetX, targetY, targetZ } = this.orbitCur;
    const clampedPhi = THREE.MathUtils.clamp(phi, -0.75, 1.32);
    const cosPhi = Math.cos(clampedPhi);
    this.camera.position.set(
      targetX + radius * cosPhi * Math.sin(theta),
      targetY + radius * Math.sin(clampedPhi),
      targetZ + radius * cosPhi * Math.cos(theta),
    );
    this.camera.lookAt(targetX, targetY, targetZ);
  }

  private spreadKey(sp: SpreadSlot): string {
    return `${sp.leftPage}:${sp.rightPage}:${sp.isReadable ? 1 : 0}`;
  }

  private flushRetiredHiRes(): void {
    if (this.retiredHiResTexs.length === 0) return;
    const keep: THREE.Texture[] = [];
    for (const tex of this.retiredHiResTexs) {
      if (this.isTextureInUse(tex)) {
        keep.push(tex);
      } else {
        tex.dispose();
      }
    }
    this.retiredHiResTexs = keep;
  }

  private clearHiOverlay(): void {
    this.hiFadeActive = false;
    this.hiFadeProgress = 0;
    if (this.leftHiMesh) this.leftHiMesh.visible = false;
    if (this.rightHiMesh) this.rightHiMesh.visible = false;
    if (this.leftHiMat) {
      this.leftHiMat.map = null;
      this.leftHiMat.opacity = 0;
      this.leftHiMat.needsUpdate = true;
    }
    if (this.rightHiMat) {
      this.rightHiMat.map = null;
      this.rightHiMat.opacity = 0;
      this.rightHiMat.needsUpdate = true;
    }
  }

  private stepHiFade(dt: number): boolean {
    if (!this.hiFadeActive) return false;
    this.hiFadeProgress = Math.min(1, this.hiFadeProgress + dt / 0.28);
    const p = this.hiFadeProgress;
    const eased = 1 - (1 - p) * (1 - p);

    if (this.leftHiMesh.visible) {
      this.leftHiMat.opacity = eased;
    }
    if (this.rightHiMesh.visible) {
      this.rightHiMat.opacity = eased;
    }

    if (p >= 1) {
      if (this.hiResLeftTex) {
        this.leftPageMat.map = this.hiResLeftTex;
        this.leftPageMat.needsUpdate = true;
      }
      if (this.hiResRightTex) {
        this.rightPageMat.map = this.hiResRightTex;
        this.rightPageMat.needsUpdate = true;
      }
      this.clearHiOverlay();
      this.flushRetiredHiRes();
      this.emitState();
      return false;
    }
    return true;
  }

  private retireCurrentHiRes(restoreBase: boolean): void {
    this.hiResGen++;
    const hadHi = Boolean(
      this.hiFadeActive || this.hiResLeftTex || this.hiResRightTex || this.hiResSpreadKey,
    );
    const wasCommitted = !this.hiFadeActive;
    this.clearHiOverlay();
    if (restoreBase && wasCommitted && (this.hiResLeftTex || this.hiResRightTex)) {
      const sp = this.currentSpread;
      const baseL = this.cache.peekPage(sp.leftPage, 'left', sp);
      const baseR = this.cache.peekPage(sp.rightPage, 'right', sp);
      if (baseL && this.leftPageMat) {
        this.leftPageMat.map = baseL;
        this.leftPageMat.needsUpdate = true;
      }
      if (baseR && this.rightPageMat) {
        this.rightPageMat.map = baseR;
        this.rightPageMat.needsUpdate = true;
      }
      if (!baseL || !baseR) {
        void this.loadSpreadTextures(sp);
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
    this.flushRetiredHiRes();
    if (hadHi) this.requestRender();
  }

  private requestHiResUpgrade(spread: SpreadSlot): void {
    if (this.disposed || !this.readingZoom || !this.isOpen || this.hasActiveFlip()) return;
    const key = this.spreadKey(spread);
    if (this.hiResSpreadKey === key) return;

    const gen = ++this.hiResGen;
    void Promise.all([
      this.cache.loadHiResPageTexture(spread.leftPage, 'left', spread),
      this.cache.loadHiResPageTexture(spread.rightPage, 'right', spread),
    ]).then(([hiL, hiR]) => {
      const stale =
        this.disposed ||
        !this.readingZoom ||
        !this.isOpen ||
        gen !== this.hiResGen ||
        this.hasActiveFlip() ||
        this.spreadKey(this.currentSpread) !== key;
      if (stale) {
        hiL?.dispose();
        hiR?.dispose();
        return;
      }
      if (!hiL && !hiR) {
        return;
      }
      this.clearHiOverlay();
      if (this.hiResLeftTex) this.retiredHiResTexs.push(this.hiResLeftTex);
      if (this.hiResRightTex) this.retiredHiResTexs.push(this.hiResRightTex);
      this.hiResLeftTex = hiL;
      this.hiResRightTex = hiR;
      this.hiResSpreadKey = key;

      if (this.reducedMotion || !this.leftPageMesh.visible || !this.rightPageMesh.visible) {
        if (hiL) {
          this.leftPageMat.map = hiL;
          this.leftPageMat.needsUpdate = true;
        }
        if (hiR) {
          this.rightPageMat.map = hiR;
          this.rightPageMat.needsUpdate = true;
        }
        this.flushRetiredHiRes();
        this.requestRender();
        this.emitState();
        return;
      }

      // Crossfade the 1600 px textures smoothly over the 900 px resting sheets so detail
      // resolves gently without a sudden crispness snap.
      if (hiL) {
        this.leftHiMat.map = hiL;
        this.leftHiMat.opacity = 0;
        this.leftHiMat.needsUpdate = true;
        this.leftHiMesh.visible = true;
      }
      if (hiR) {
        this.rightHiMat.map = hiR;
        this.rightHiMat.opacity = 0;
        this.rightHiMat.needsUpdate = true;
        this.rightHiMesh.visible = true;
      }
      this.hiFadeActive = true;
      this.hiFadeProgress = 0;
      this.flushRetiredHiRes();
      this.requestRender();
    });
  }

  private async loadSpreadTextures(spread: SpreadSlot): Promise<void> {
    const gen = this.loadGen;
    const [leftTex, rightTex] = await Promise.all([
      this.cache.getPageTexture(spread.leftPage, 'left', spread),
      this.cache.getPageTexture(spread.rightPage, 'right', spread),
    ]);

    if (this.disposed || gen !== this.loadGen || this.activeWave || this.pendingWaveSlots) return;
    if (
      spread.leftPage === this.currentSpread.leftPage &&
      spread.rightPage === this.currentSpread.rightPage
    ) {
      const key = this.spreadKey(spread);
      if (this.hiResSpreadKey !== key) {
        this.leftPageMat.map = leftTex;
        this.leftPageMat.needsUpdate = true;
        this.rightPageMat.map = rightTex;
        this.rightPageMat.needsUpdate = true;
        this.flushRetiredHiRes();
        this.requestRender();
        if (this.readingZoom) {
          this.requestHiResUpgrade(spread);
        }
      }
    }

    // Quietly prefetch immediate neighbor spreads for silky next/prev turns.
    const skip = this.config.pages.redactedStyle === 'skip';
    const nextSp = this.resolver.getNextSpread(spread.leftPage, skip);
    const prevSp = this.resolver.getPrevSpread(spread.leftPage, skip);
    if (nextSp) this.cache.prefetchSpread(nextSp);
    if (prevSp) this.cache.prefetchSpread(prevSp);
  }

  private hasActiveFlip(): boolean {
    return Boolean(this.activeWave) || this.flipPool.some((f) => f.active);
  }

  private isTextureInUse(tex: THREE.Texture): boolean {
    if (
      this.leftPageMat?.map === tex ||
      this.rightPageMat?.map === tex ||
      this.leftHiMat?.map === tex ||
      this.rightHiMat?.map === tex
    ) {
      return true;
    }
    for (const f of this.flipPool) {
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

  private settleActiveFlipsImmediately(commitPending: boolean): void {
    this.pendingWaveSlots = null;
    if (commitPending && this.activeWave) {
      const dest = this.activeWave.slots[this.activeWave.totalLeaves];
      const finalL =
        dest?.left ??
        this.cache.peekPage(this.activeWave.toSpread.leftPage, 'left', this.activeWave.toSpread);
      const finalR =
        dest?.right ??
        this.cache.peekPage(this.activeWave.toSpread.rightPage, 'right', this.activeWave.toSpread);
      if (finalL) {
        this.leftPageMat.map = finalL;
        this.leftPageMat.needsUpdate = true;
      }
      if (finalR) {
        this.rightPageMat.map = finalR;
        this.rightPageMat.needsUpdate = true;
      }
    }
    this.activeWave = null;
    for (const f of this.flipPool) {
      f.active = false;
      f.leafIndex = -1;
      f.frontMesh.visible = false;
      f.backMesh.visible = false;
      f.frontMesh.castShadow = false;
      f.backMesh.castShadow = false;
    }
  }

  private prefetchNeighbors(spread: SpreadSlot): void {
    const skip = this.config.pages.redactedStyle === 'skip';
    const nextSp = this.resolver.getNextSpread(spread.leftPage, skip);
    const prevSp = this.resolver.getPrevSpread(spread.leftPage, skip);
    if (nextSp) this.cache.prefetchSpread(nextSp);
    if (prevSp) this.cache.prefetchSpread(prevSp);
  }

  private hasFastImageSource(): boolean {
    const p = this.config.pages;
    return Boolean(p.pageUrlTemplate || p.pageUrls || (p.spreads && p.spreads.length > 0));
  }

  private buildWaveSpreads(
    fromSpread: SpreadSlot,
    toSpread: SpreadSlot,
    direction: 1 | -1,
    physicalLeaves: number,
    totalLeaves: number,
  ): { spreads: SpreadSlot[]; sampleSpreads: SpreadSlot[] } {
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
            ? this.resolver.getSpread(
                Math.min(this.resolver.pageCount, (cur.rightPage || cur.leftPage) + 1),
              )
            : this.resolver.getSpread(Math.max(0, (cur.leftPage || 1) - 2));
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
        ? this.resolver.getNextSpread(fromSpread.leftPage, false)
        : this.resolver.getPrevSpread(fromSpread.leftPage, false);
    if (immediate && !seenLeft.has(immediate.leftPage)) {
      sampleSpreads.push(immediate);
      seenLeft.add(immediate.leftPage);
    }

    const fromL = fromSpread.leftPage;
    const toL = toSpread.leftPage;
    const span = toL - fromL;
    for (let i = 1; i <= desiredSamples; i++) {
      const frac = i / (desiredSamples + 1);
      const probe = Math.max(1, Math.min(this.resolver.pageCount, Math.round(fromL + span * frac)));
      const sp = this.resolver.getSpread(probe);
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

  private launchFlipAnimation(
    fromSpread: SpreadSlot,
    toSpread: SpreadSlot,
    pageDelta: number,
  ): void {
    const fGen = ++this.flipGen;

    if (this.reducedMotion || this.openCurrent < 0.55) {
      this.settleActiveFlipsImmediately(false);
      this.currentSpread = toSpread;
      this.progressTarget = toSpread.progress;
      void this.loadSpreadTextures(toSpread);
      this.emitState();
      return;
    }

    const direction: 1 | -1 = pageDelta >= 0 ? 1 : -1;
    const absPages = Math.abs(pageDelta);
    const physicalLeaves = Math.max(1, Math.round(absPages / 2));
    const totalLeaves = computeWaveLeafCount(physicalLeaves);
    const isRiffle = totalLeaves > 1;

    // Cancel any earlier loadSpreadTextures call and retire active hi-res maps lazily
    // (they stay alive while leaf 0 holds startPair and dispose once the wave finishes).
    this.loadGen++;
    this.retireCurrentHiRes(false);

    // Commit any active wave's destination textures so chained flips start cleanly.
    this.settleActiveFlipsImmediately(true);

    // Update UI header/scrubber state immediately so controls respond with zero lag.
    this.currentSpread = toSpread;
    this.emitState();

    const { spreads, sampleSpreads } = this.buildWaveSpreads(
      fromSpread,
      toSpread,
      direction,
      physicalLeaves,
      totalLeaves,
    );

    const blank = this.cache.getBlankPaper();
    const startLeftTex = this.leftPageMat.map ?? blank;
    const startRightTex = this.rightPageMat.map ?? blank;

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
        left: this.cache.peekPage(sp.leftPage, 'left', sp),
        right: this.cache.peekPage(sp.rightPage, 'right', sp),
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
        this.cache.getPageTexture(pair.spread.leftPage, 'left', pair.spread),
        this.cache.getPageTexture(pair.spread.rightPage, 'right', pair.spread),
      ]).then(([l, r]) => {
        if (this.disposed) return;
        pair.left = l;
        pair.right = r;
        // Hot-swap destination face once the wave is running, or after it has ALREADY finished landing.
        // Never touch resting sheets while still in the preload window before beginWave() fires!
        if (fGen === this.flipGen && this.activeWave && pair === destPair) {
          if (this.activeWave.nextToSpawn >= this.activeWave.totalLeaves) {
            if (direction === 1) {
              this.rightPageMat.map = r;
              this.rightPageMat.needsUpdate = true;
            } else {
              this.leftPageMat.map = l;
              this.leftPageMat.needsUpdate = true;
            }
          }
          for (const slot of this.flipPool) {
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
          this.requestRender();
        } else if (
          waveStarted &&
          fGen === this.flipGen &&
          !this.activeWave &&
          this.currentSpread === toSpread &&
          pair === destPair
        ) {
          this.leftPageMat.map = l;
          this.leftPageMat.needsUpdate = true;
          this.rightPageMat.map = r;
          this.rightPageMat.needsUpdate = true;
          this.prefetchNeighbors(toSpread);
          this.requestRender();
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
      if (this.disposed || fGen !== this.flipGen || !this.isOpen) return;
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
        fromProgress: this.progressCurrent,
        toProgress: toSpread.progress,
        toSpread,
        slots: slotPairs,
      };
      this.activeWave = wave;
      this.progressTarget = toSpread.progress;

      // Spawn leaf 0 immediately on frame 0 so liftoff begins with zero blank frame.
      this.spawnWaveLeaf(wave, 0);
      this.emitState();
      this.requestRender();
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
    for (const slot of this.flipPool) {
      if (!slot.active) return slot;
    }
    // Extreme frame-spike fallback: retire oldest airborne leaf and commit its landed face first.
    let oldest = this.flipPool[0];
    for (const slot of this.flipPool) {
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
    // Search nearest already-loaded neighbor spread so a slow CDN image never flashes glaring blank paper.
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
    return this.cache.getBlankPaper();
  }

  private spawnWaveLeaf(wave: FlipWave, leafIndex: number): void {
    const slot = this.acquireFlipSlot(wave);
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
      this.rightPageMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'right');
      this.rightPageMat.needsUpdate = true;
    } else {
      slot.backMat.map = this.resolveFaceTexture(wave, leafIndex, 'left');
      slot.frontMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'right');
      // Reveal the next spread's left face right underneath the lifting leaf.
      this.leftPageMat.map = this.resolveFaceTexture(wave, leafIndex + 1, 'left');
      this.leftPageMat.needsUpdate = true;
    }
    slot.frontMat.needsUpdate = true;
    slot.backMat.needsUpdate = true;

    const d = this.dims;
    const prof = this.getOpenPageProfile();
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
    // Synchronously commit the landed leaf's visible face onto the destination resting sheet
    // BEFORE hiding this leaf so the resting stack updates live with zero 1-frame flash.
    const landedSlotIdx = slot.leafIndex + 1;
    if (wave.direction === 1) {
      this.leftPageMat.map = this.resolveFaceTexture(wave, landedSlotIdx, 'left');
      this.leftPageMat.needsUpdate = true;
    } else {
      this.rightPageMat.map = this.resolveFaceTexture(wave, landedSlotIdx, 'right');
      this.rightPageMat.needsUpdate = true;
    }
    slot.active = false;
    slot.leafIndex = -1;
    slot.frontMesh.visible = false;
    slot.backMesh.visible = false;
    slot.frontMesh.castShadow = false;
    slot.backMesh.castShadow = false;
    wave.landedCount++;
  }

  private stepFlips(dt: number): boolean {
    const wave = this.activeWave;
    if (!wave) return false;

    wave.elapsed += dt;

    // Drive left/right paper half-block thickness in lockstep with the cascading page wave.
    const wf = Math.max(0, Math.min(1, wave.elapsed / Math.max(0.01, wave.totalDuration)));
    const easedWf = wf < 0.5 ? 2 * wf * wf : 1 - Math.pow(-2 * wf + 2, 2) / 2;
    this.progressCurrent = THREE.MathUtils.lerp(wave.fromProgress, wave.toProgress, easedWf);

    // 1. Retire any leaves that finished landing (oldest first so the newest landed page stays on top).
    const finished = this.flipPool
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
          this.rightPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'right');
          this.leftPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'left');
        } else {
          this.leftPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'left');
          this.rightPageMat.map = this.resolveFaceTexture(wave, idx + 1, 'right');
        }
        this.leftPageMat.needsUpdate = true;
        this.rightPageMat.needsUpdate = true;
        wave.nextToSpawn = idx + 1;
        wave.landedCount++;
        continue;
      }
      this.spawnWaveLeaf(wave, idx);
    }

    // 3. Update geometry for all currently airborne leaves against the shared resting stack profile.
    const d = this.dims;
    const { gutterX, gutterZ, rightT, leftT, archH } = this.getOpenPageProfile();
    let anyActive = false;
    for (const slot of this.flipPool) {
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
      const dest = wave.slots[wave.totalLeaves];
      const toSpread = wave.toSpread;
      const finalL = dest?.left ?? this.cache.peekPage(toSpread.leftPage, 'left', toSpread);
      const finalR = dest?.right ?? this.cache.peekPage(toSpread.rightPage, 'right', toSpread);
      if (finalL) {
        this.leftPageMat.map = finalL;
        this.leftPageMat.needsUpdate = true;
      }
      if (finalR) {
        this.rightPageMat.map = finalR;
        this.rightPageMat.needsUpdate = true;
      }
      this.progressCurrent = wave.toProgress;
      this.activeWave = null;
      this.currentSpread = toSpread;
      this.flushRetiredHiRes();
      if (!finalL || !finalR) {
        void this.loadSpreadTextures(toSpread);
      } else {
        this.prefetchNeighbors(toSpread);
        if (this.readingZoom) {
          this.requestHiResUpgrade(toSpread);
        }
      }
      this.emitState();
      return false;
    }

    return true;
  }

  private tick = (now: number): void => {
    this.rafId = null;
    if (this.disposed || this.contextLost) return;

    const dt = this.lastTime > 0 ? Math.min(0.05, (now - this.lastTime) / 1000) : 0.016;
    this.lastTime = now;

    const lambda = this.reducedMotion ? 80 : 7.8;
    const camLambda = this.reducedMotion ? 80 : 8.5;

    this.openCurrent = damp(this.openCurrent, this.openTarget, lambda, dt);
    if (!this.activeWave) {
      this.progressCurrent = damp(this.progressCurrent, this.progressTarget, lambda * 0.9, dt);
    }
    this.tiltCurrent = damp(this.tiltCurrent, this.tiltTarget, lambda * 0.85, dt);
    this.flattenCurrent = damp(this.flattenCurrent, this.flattenTarget, lambda * 1.15, dt);

    this.orbitCur.theta = damp(this.orbitCur.theta, this.orbitTgt.theta, camLambda, dt);
    this.orbitCur.phi = damp(this.orbitCur.phi, this.orbitTgt.phi, camLambda, dt);
    this.orbitCur.radius = damp(this.orbitCur.radius, this.orbitTgt.radius, camLambda, dt);
    this.orbitCur.targetX = damp(this.orbitCur.targetX, this.orbitTgt.targetX, camLambda, dt);
    this.orbitCur.targetY = damp(this.orbitCur.targetY, this.orbitTgt.targetY, camLambda, dt);
    this.orbitCur.targetZ = damp(this.orbitCur.targetZ, this.orbitTgt.targetZ, camLambda, dt);

    const flipsActive = this.stepFlips(dt);
    const hiFadeActive = this.stepHiFade(dt);
    this.applyBookKinematics();
    this.updateCameraFromOrbit();
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;

    const eps = 0.0008;
    const settled =
      !flipsActive &&
      !hiFadeActive &&
      Math.abs(this.openCurrent - this.openTarget) < eps &&
      Math.abs(this.progressCurrent - this.progressTarget) < eps &&
      Math.abs(this.tiltCurrent - this.tiltTarget) < eps &&
      Math.abs(this.flattenCurrent - this.flattenTarget) < eps &&
      Math.abs(this.orbitCur.theta - this.orbitTgt.theta) < eps &&
      Math.abs(this.orbitCur.phi - this.orbitTgt.phi) < eps &&
      Math.abs(this.orbitCur.radius - this.orbitTgt.radius) < eps &&
      Math.abs(this.orbitCur.targetX - this.orbitTgt.targetX) < eps &&
      Math.abs(this.orbitCur.targetY - this.orbitTgt.targetY) < eps;

    if (!settled || this.needsRender) {
      this.rafId = requestAnimationFrame(this.tick);
    } else {
      // Snap cleanly to final target values and park RAF loop until next user/API event.
      this.openCurrent = this.openTarget;
      this.progressCurrent = this.progressTarget;
      this.tiltCurrent = this.tiltTarget;
      this.flattenCurrent = this.flattenTarget;
      this.orbitCur = { ...this.orbitTgt };
      this.applyBookKinematics();
      this.updateCameraFromOrbit();
      this.renderer.render(this.scene, this.camera);
      this.lastTime = 0;
    }
  };

  requestRender(): void {
    if (this.disposed || this.contextLost) return;
    this.needsRender = true;
    if (this.rafId === null) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private handleResize(reframe = true, renderImmediately = true): void {
    if (this.disposed) return;
    const rawW = this.host.clientWidth;
    const rawH = this.host.clientHeight;
    if (rawW <= 0 || rawH <= 0) return;
    const w = Math.max(1, rawW);
    const h = Math.max(1, rawH);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.lastResizeW && h === this.lastResizeH && dpr === this.lastResizeDpr) {
      return;
    }
    this.lastResizeW = w;
    this.lastResizeH = h;
    this.lastResizeDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (reframe) {
      if (this.readingZoom) {
        const prevRatio = this.getZoomFactor();
        const base = this.getZoomReadingOrbit();
        this.zoomBaseRadius = base.radius;
        this.orbitTgt.radius = base.radius / Math.max(0.88, Math.min(3.2, prevRatio));
        this.orbitCur.radius = this.orbitTgt.radius;
        this.clampZoomPan();
        if (this.getZoomFactor() <= 1.05) {
          this.orbitCur.targetX = this.orbitTgt.targetX;
          this.orbitCur.targetY = this.orbitTgt.targetY;
        }
      } else {
        const next = this.getPresetOrbit(this.currentView);
        this.orbitTgt.radius = next.radius;
        this.orbitTgt.targetX = next.targetX;
        this.orbitTgt.targetY = next.targetY;
        this.orbitTgt.targetZ = next.targetZ;
        this.orbitCur.radius = next.radius;
        this.orbitCur.targetX = next.targetX;
        this.orbitCur.targetY = next.targetY;
        this.orbitCur.targetZ = next.targetZ;
      }
    }
    // Paint synchronously inside ResizeObserver before browser composite so setSize() never flashes a cleared buffer.
    if (renderImmediately && !this.contextLost) {
      this.applyBookKinematics();
      this.updateCameraFromOrbit();
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
    } else {
      this.requestRender();
    }
  }

  private getZoomReadingOrbit(): OrbitState {
    return computeZoomReadingOrbit(this.dims, this.camera.aspect, this.camera.fov);
  }

  private getZoomFactor(): number {
    if (!this.readingZoom || this.zoomBaseRadius <= 0) return 1;
    return this.zoomBaseRadius / Math.max(0.2, this.orbitTgt.radius);
  }

  private clampZoomPan(): void {
    const clamped = clampZoomPanTarget(
      this.dims,
      this.getZoomFactor(),
      this.orbitTgt.targetX,
      this.orbitTgt.targetY,
    );
    this.orbitTgt.targetX = clamped.targetX;
    this.orbitTgt.targetY = clamped.targetY;
  }

  private syncOrbitDerivedState(): void {
    const fb = this.isFacingBack();
    const zf = Math.round(this.getZoomFactor() * 20) / 20;
    if (
      fb !== this.lastEmittedFacingBack ||
      (this.readingZoom && Math.abs(zf - this.lastEmittedZoomFactor) >= 0.05)
    ) {
      this.lastEmittedFacingBack = fb;
      this.lastEmittedZoomFactor = zf;
      this.emitState();
    }
  }

  private bindEvents(canvas: HTMLCanvasElement): void {
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      canvas.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.dragStart = { x: e.clientX, y: e.clientY, time: performance.now(), moved: false };
        canvas.style.cursor = 'grabbing';
      } else if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.pinchStartRadius = this.orbitTgt.radius;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const prev = this.activePointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (this.activePointers.size === 1 && this.dragStart) {
        const totalMove = Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y);
        if (totalMove > 5) {
          this.dragStart.moved = true;
          this.onInteract?.();
        }
        if (this.dragStart.moved) {
          if (this.readingZoom && this.getZoomFactor() > 1.08) {
            // Pan smoothly across the magnified 3D spread.
            const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
            const visH = 2 * this.orbitCur.radius * Math.tan(fovRad / 2);
            const hPx = Math.max(1, canvas.clientHeight);
            const worldPerPx = visH / hPx;
            this.orbitTgt.targetX -= dx * worldPerPx;
            this.orbitTgt.targetY += dy * worldPerPx;
            this.clampZoomPan();
          } else {
            const sens = e.pointerType === 'touch' ? 0.0085 : 0.0072;
            const scale = this.readingZoom ? 0.55 : 1;
            this.orbitTgt.theta -= dx * sens * scale;
            const phiMin = this.readingZoom ? -0.42 : -0.58;
            const phiMax = this.readingZoom ? 0.52 : 1.2;
            this.orbitTgt.phi = THREE.MathUtils.clamp(
              this.orbitTgt.phi + dy * sens * 0.72 * scale,
              phiMin,
              phiMax,
            );
            this.syncOrbitDerivedState();
          }
          this.requestRender();
        }
      } else if (
        this.activePointers.size === 2 &&
        this.pinchStartDist &&
        (this.readingZoom ||
          this.config.ui?.enableLightbox !== false ||
          this.config.ui?.enableWheelZoom === true)
      ) {
        const pts = [...this.activePointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const factor = this.pinchStartDist / Math.max(24, dist);
        const minR = this.readingZoom
          ? this.zoomBaseRadius / 3.2
          : Math.max(1.8, this.dims.pageH * 0.85);
        const maxR = this.readingZoom
          ? this.zoomBaseRadius * 1.15
          : Math.max(8.5, this.dims.pageH * 4.2);
        this.orbitTgt.radius = THREE.MathUtils.clamp(this.pinchStartRadius * factor, minR, maxR);
        if (this.readingZoom) {
          this.clampZoomPan();
          this.syncOrbitDerivedState();
        }
        this.requestRender();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.pinchStartDist = null;
      if (this.activePointers.size === 0) {
        canvas.style.cursor = 'grab';
        if (
          this.dragStart &&
          !this.dragStart.moved &&
          performance.now() - this.dragStart.time < 320
        ) {
          this.handleTap(e, canvas);
        }
        this.dragStart = null;
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!this.readingZoom && !this.config.ui?.enableWheelZoom) return;
      e.preventDefault();
      const minR = this.readingZoom
        ? this.zoomBaseRadius / 3.2
        : Math.max(1.8, this.dims.pageH * 0.85);
      const maxR = this.readingZoom
        ? this.zoomBaseRadius * 1.15
        : Math.max(8.5, this.dims.pageH * 4.2);
      const nextR = THREE.MathUtils.clamp(
        this.orbitTgt.radius * (1 + e.deltaY * 0.0011),
        minR,
        maxR,
      );
      this.orbitTgt.radius = nextR;
      if (this.readingZoom) {
        this.clampZoomPan();
        this.syncOrbitDerivedState();
      }
      this.onInteract?.();
      this.requestRender();
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };

    const onContextRestored = () => {
      this.contextLost = false;
      this.buildBookAssembly();
      void this.loadSpreadTextures(this.currentSpread);
      this.requestRender();
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    this.unbindEvents = () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
    };
  }

  private unbindEvents: () => void = () => {};

  private handleTap(e: PointerEvent, canvas: HTMLCanvasElement): void {
    const rect = canvas.getBoundingClientRect();
    this.ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const now = performance.now();
    const isDouble = now - this.lastClickTime < 340;
    this.lastClickTime = now;

    if (!this.isOpen) {
      const hits = this.raycaster.intersectObject(this.bookRoot, true);
      if (hits.length > 0) {
        this.onInteract?.();
        if (this.onRequestOpen) {
          this.onRequestOpen();
        } else {
          this.open();
        }
      }
      return;
    }

    if (this.readingZoom) {
      const bookHits = this.raycaster.intersectObject(this.bookRoot, true);
      if (bookHits.length === 0) {
        this.onBackdropTap?.();
        return;
      }
      if (isDouble) {
        if (this.getZoomFactor() > 1.25) {
          this.resetZoomFocus();
        } else {
          const hitPt = bookHits[0].point;
          this.orbitTgt.radius = this.zoomBaseRadius / 2.05;
          this.orbitTgt.theta = normalizeAngleDelta(this.orbitCur.theta, 0);
          this.orbitTgt.phi = 0.012;
          this.orbitTgt.targetX = hitPt.x * 0.65;
          this.orbitTgt.targetY = hitPt.y * 0.65;
          this.clampZoomPan();
          this.syncOrbitDerivedState();
          this.requestRender();
        }
        return;
      }
      if (this.getZoomFactor() > 1.08) {
        // Ignore single-tap edge turns while magnified so panning/reading never misfires a flip.
        return;
      }
    } else if (isDouble && this.config.ui?.enableLightbox !== false) {
      this.onDoubleClickOpenSpread?.();
      return;
    }

    // Tap outer right edge -> next spread, outer left edge -> prev spread.
    const hits = this.raycaster.intersectObjects([this.rightPageMesh, this.leftPageMesh], false);
    if (hits.length > 0) {
      const hit = hits[0];
      const u = hit.uv?.x ?? 0.5;
      if (hit.object === this.rightPageMesh && u > 0.66) {
        this.onInteract?.();
        this.next();
      } else if (hit.object === this.leftPageMesh && u < 0.34) {
        this.onInteract?.();
        this.prev();
      }
    }
  }

  // --- Public API ---

  private primeRestingSpread(target: SpreadSlot): void {
    const blank = this.cache.getBlankPaper();
    this.leftPageMat.map = this.cache.peekPage(target.leftPage, 'left', target) ?? blank;
    this.leftPageMat.needsUpdate = true;
    this.rightPageMat.map = this.cache.peekPage(target.rightPage, 'right', target) ?? blank;
    this.rightPageMat.needsUpdate = true;
  }

  open(page?: number): void {
    const target = page !== undefined ? this.resolver.getSpread(page) : this.currentSpread;
    const wasOpen = this.isOpen;
    this.isOpen = true;
    this.openTarget = 1;
    this.tiltTarget = 1;

    if (!wasOpen) {
      if (target.leftPage !== this.currentSpread.leftPage) {
        this.primeRestingSpread(target);
      }
      this.currentSpread = target;
      if (this.openCurrent < 0.04) {
        this.progressCurrent = target.progress;
      }
      this.progressTarget = target.progress;
      void this.loadSpreadTextures(target);
      this.applyCameraPreset('open');
      this.emitState();
    } else if (target.leftPage !== this.currentSpread.leftPage) {
      const delta = target.leftPage - this.currentSpread.leftPage;
      this.launchFlipAnimation(this.currentSpread, target, delta);
      if (this.currentView !== 'open' && this.currentView !== 'reading') {
        this.applyCameraPreset('open');
      }
    } else {
      this.applyCameraPreset('open');
      this.emitState();
    }
  }

  isFacingBack(): boolean {
    const twoPi = Math.PI * 2;
    let t = ((this.orbitTgt.theta % twoPi) + twoPi) % twoPi;
    if (t > Math.PI) t -= twoPi;
    return Math.abs(t) > Math.PI * 0.52;
  }

  flipCover(): void {
    if (this.disposed) return;
    const target: CameraPreset = this.isFacingBack() ? 'hero' : 'back';
    if (this.isOpen) {
      this.close(target);
      return;
    }
    this.applyCameraPreset(target);
    this.lastEmittedFacingBack = target === 'back';
    this.emitState();
  }

  close(view: CameraPreset = 'hero'): void {
    // Cancel any pending or in-flight flips and release zoomed hi-res maps before swinging shut.
    this.flipGen++;
    this.settleActiveFlipsImmediately(true);
    if (this.readingZoom) {
      this.readingZoom = false;
      this.flattenTarget = 0;
      this.savedPreZoomState = null;
      this.retireCurrentHiRes(true);
    }
    this.isOpen = false;
    this.openTarget = 0;
    this.tiltTarget = 0;
    const closedView: CameraPreset = view === 'open' || view === 'reading' ? 'hero' : view;
    this.applyCameraPreset(closedView);
    this.lastEmittedFacingBack = closedView === 'back';
    this.emitState();
  }

  goToPage(page: number, options: { instant?: boolean } = {}): void {
    const target = this.resolver.getSpread(page);
    if (!this.isOpen) {
      this.isOpen = true;
      this.openTarget = 1;
      this.tiltTarget = 1;
      if (options.instant) {
        this.openCurrent = 1;
        this.tiltCurrent = 1;
        this.progressCurrent = target.progress;
      } else if (this.openCurrent < 0.04) {
        this.progressCurrent = target.progress;
      }
      if (target.leftPage !== this.currentSpread.leftPage) {
        this.primeRestingSpread(target);
      }
      this.currentSpread = target;
      this.progressTarget = target.progress;
      void this.loadSpreadTextures(target);
      this.applyCameraPreset('open', options.instant);
      this.emitState();
      return;
    }

    if (target.leftPage === this.currentSpread.leftPage) {
      this.requestRender();
      return;
    }

    if (options.instant) {
      this.flipGen++;
      this.retireCurrentHiRes(false);
      this.settleActiveFlipsImmediately(false);
      this.currentSpread = target;
      this.progressCurrent = target.progress;
      this.progressTarget = target.progress;
      void this.loadSpreadTextures(target);
      this.emitState();
      this.requestRender();
      return;
    }

    const delta = target.leftPage - this.currentSpread.leftPage;
    this.launchFlipAnimation(this.currentSpread, target, delta);
  }

  next(): void {
    if (!this.isOpen) {
      this.open();
      return;
    }
    const skip = this.config.pages.redactedStyle === 'skip';
    const nextSp = this.resolver.getNextSpread(this.currentSpread.leftPage, skip);
    if (!nextSp) return;
    const delta = Math.max(2, nextSp.leftPage - this.currentSpread.leftPage);
    this.launchFlipAnimation(this.currentSpread, nextSp, delta);
  }

  prev(): void {
    if (!this.isOpen) {
      this.open();
      return;
    }
    const skip = this.config.pages.redactedStyle === 'skip';
    const prevSp = this.resolver.getPrevSpread(this.currentSpread.leftPage, skip);
    if (!prevSp) return;
    const delta = Math.min(-2, prevSp.leftPage - this.currentSpread.leftPage);
    this.launchFlipAnimation(this.currentSpread, prevSp, delta);
  }

  setView(view: CameraPreset): void {
    if (view === 'open' || view === 'reading') {
      if (!this.isOpen) {
        this.open();
      }
      this.applyCameraPreset(view);
      this.emitState();
    } else {
      if (
        this.isOpen &&
        (view === 'front' || view === 'back' || view === 'spine' || view === 'hero')
      ) {
        this.close(view);
      } else {
        this.applyCameraPreset(view);
        this.emitState();
      }
    }
  }

  updateConfig(nextConfig: BookConfig): void {
    this.flipGen++;
    this.retireCurrentHiRes(false);
    this.settleActiveFlipsImmediately(false);
    this.flushRetiredHiRes();
    const prevId = this.config.id ?? this.config.title;
    const nextId = nextConfig.id ?? nextConfig.title;
    const bookChanged = prevId !== nextId;

    this.config = nextConfig;
    this.dims = resolveBookDimensions(nextConfig.print);
    this.resolver = createRangeResolver(nextConfig.pages, this.dims.pageCount);

    this.cache.dispose();
    this.cache = new PageTextureCache(
      this.config,
      this.resolver,
      this.renderer.capabilities.getMaxAnisotropy(),
    );
    this.cache.setPinPredicate((tex) => this.isTextureInUse(tex));

    if (bookChanged) {
      this.currentSpread =
        nextConfig.initialPage !== undefined
          ? this.resolver.getSpread(nextConfig.initialPage)
          : this.resolver.getFirstSpread();
      if (nextConfig.initialPage !== undefined) {
        this.isOpen = true;
        this.openTarget = 1;
        this.tiltTarget = 1;
        this.currentView = 'open';
      } else {
        this.isOpen = false;
        this.openTarget = 0;
        this.tiltTarget = 0;
        this.currentView = nextConfig.initialView ?? 'hero';
      }
    } else {
      // Preserve current page when tweaking live inspector controls (binding, ranges, pageCount).
      const probe = Math.max(1, Math.min(this.dims.pageCount, this.currentSpread.leftPage || 1));
      this.currentSpread = this.resolver.getSpread(probe);
    }

    this.progressTarget = this.currentSpread.progress;
    this.buildBookAssembly();
    this.applyBookKinematics();
    this.applyCameraPreset(this.currentView, false);
    void this.loadSpreadTextures(this.currentSpread);
    this.emitState();
    this.requestRender();
  }

  getResolver(): RangeResolver {
    return this.resolver;
  }

  getCacheStats(): { cached: number; max: number } {
    return this.cache.getStats();
  }

  /**
   * Projects the currently visible 3D open spread meshes into viewport CSS pixels so the
   * flat reading overlay can glide seamlessly forward out of (and back into) the 3D book.
   */
  getOpenSpreadScreenRect(): { left: number; top: number; width: number; height: number } | null {
    if (this.disposed || this.contextLost || !this.isOpen || this.openCurrent < 0.35) {
      return null;
    }
    const hostRect = this.host.getBoundingClientRect();
    if (hostRect.width <= 0 || hostRect.height <= 0) return null;

    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const v = new THREE.Vector3();
    const meshes = [this.leftPageMesh, this.rightPageMesh];
    for (const mesh of meshes) {
      if (!mesh || !mesh.visible) continue;
      const pos = mesh.geometry.getAttribute('position');
      if (!pos || pos.count === 0) continue;
      // Sample evenly across the page mesh to capture the outer borders and curved arch apex.
      const step = Math.max(1, Math.floor(pos.count / 36));
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).project(this.camera);
        if (v.z < -1.2 || v.z > 1.2) continue;
        const sx = hostRect.left + (v.x * 0.5 + 0.5) * hostRect.width;
        const sy = hostRect.top + (-v.y * 0.5 + 0.5) * hostRect.height;
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;
    const width = maxX - minX;
    const height = maxY - minY;
    if (width < 40 || height < 40) return null;
    return { left: minX, top: minY, width, height };
  }

  /**
   * Returns the live image/canvas backing the resting left and right 3D page materials
   * so the flat zoom overlay can paint frame 0 immediately while hi-res assets decode.
   */
  getDisplayedPageSources(): {
    left: CanvasImageSource | null;
    right: CanvasImageSource | null;
  } {
    const pick = (mat: THREE.MeshStandardMaterial | undefined): CanvasImageSource | null => {
      const img = mat?.map?.image as unknown;
      if (!img) return null;
      if (
        (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) ||
        (typeof HTMLImageElement !== 'undefined' &&
          img instanceof HTMLImageElement &&
          img.complete &&
          img.naturalWidth > 0) ||
        (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap)
      ) {
        return img;
      }
      return null;
    };
    return {
      left: pick(this.leftPageMat),
      right: pick(this.rightPageMat),
    };
  }

  /**
   * Elevates the live 3D book into straight-on full-viewport reading zoom, relaxing the
   * gutter arch, brightening fill light, unlocking wheel/pinch zoom + pan, and streaming
   * high-resolution (e.g. 1600 px) page textures directly onto the resting 3D sheets.
   * When `snapFraming` is true, radius/target snap synchronously (keeping current theta/phi/arch
   * so an outer CSS FLIP transform starts at the exact inline pixel rect and orientation).
   */
  setReadingZoom(active: boolean, snapFraming = false): void {
    if (this.disposed) return;
    if (active) {
      if (!this.savedPreZoomState) {
        this.savedPreZoomState = {
          orbit: { ...this.orbitTgt },
          view: this.currentView,
        };
      }
      this.readingZoom = true;
      this.flattenTarget = 0.88;
      this.tiltTarget = 0.08;
      const reading = this.getZoomReadingOrbit();
      this.zoomBaseRadius = reading.radius;
      this.orbitTgt = {
        ...reading,
        theta: normalizeAngleDelta(this.orbitCur.theta, 0),
      };
      if (snapFraming) {
        this.orbitCur.radius = reading.radius;
        this.orbitCur.targetX = reading.targetX;
        this.orbitCur.targetY = reading.targetY;
        this.orbitCur.targetZ = reading.targetZ;
        this.updateCameraFromOrbit();
      }
      this.lastEmittedZoomFactor = 1;
      this.requestHiResUpgrade(this.currentSpread);
      this.emitState();
      this.requestRender();
    } else {
      this.readingZoom = false;
      this.flattenTarget = 0;
      this.tiltTarget = this.isOpen ? 1 : 0;
      this.retireCurrentHiRes(true);
      if (this.savedPreZoomState && this.isOpen) {
        const prev = this.savedPreZoomState;
        // Recompute inline framing radius for the current inline aspect so portrait portal zoom
        // or a mid-zoom window resize never restores a stale distant radius.
        const inlinePreset = this.getPresetOrbit(prev.view);
        this.orbitTgt = {
          theta: normalizeAngleDelta(this.orbitCur.theta, prev.orbit.theta),
          phi: prev.orbit.phi,
          radius: inlinePreset.radius,
          targetX: inlinePreset.targetX,
          targetY: inlinePreset.targetY,
          targetZ: inlinePreset.targetZ,
        };
        if (snapFraming) {
          this.orbitCur.radius = inlinePreset.radius;
          this.orbitCur.targetX = inlinePreset.targetX;
          this.orbitCur.targetY = inlinePreset.targetY;
          this.orbitCur.targetZ = inlinePreset.targetZ;
          this.updateCameraFromOrbit();
        }
        this.currentView = prev.view;
      } else if (this.isOpen) {
        this.applyCameraPreset('open', snapFraming);
      }
      this.savedPreZoomState = null;
      this.lastEmittedZoomFactor = 1;
      this.emitState();
      this.requestRender();
    }
  }

  /**
   * Begins springing the 3D book's tilt, gutter arch, and orbit angles back toward the saved
   * inline reading pose while keeping camera radius steady so a CSS FLIP exit glide smoothly
   * carries the book back into its inline slot without double-scaling.
   */
  beginExitZoomPose(): void {
    if (this.disposed || !this.readingZoom) return;
    this.flattenTarget = 0;
    this.tiltTarget = this.isOpen ? 1 : 0;
    if (this.savedPreZoomState && this.isOpen) {
      const prev = this.savedPreZoomState.orbit;
      this.orbitTgt.theta = normalizeAngleDelta(this.orbitCur.theta, prev.theta);
      this.orbitTgt.phi = prev.phi;
    }
    this.requestRender();
  }

  /** Synchronously renders one frame at the current camera and book kinematics. */
  renderNow(): void {
    if (this.disposed || this.contextLost) return;
    this.applyBookKinematics();
    this.updateCameraFromOrbit();
    this.renderer.render(this.scene, this.camera);
    this.needsRender = false;
  }

  /** Synchronously match renderer/camera aspect to host size (used right when entering/exiting portal zoom). */
  resizeNow(reframe = true, renderImmediately = true): void {
    this.handleResize(reframe, renderImmediately);
  }

  /** Step magnification inside live reading zoom (e.g. 1.35 to zoom in, 1/1.35 to zoom out). */
  adjustZoom(multiplier: number): void {
    if (!this.readingZoom || this.disposed) return;
    const minR = this.zoomBaseRadius / 3.2;
    const maxR = this.zoomBaseRadius * 1.12;
    this.orbitTgt.radius = THREE.MathUtils.clamp(this.orbitTgt.radius / multiplier, minR, maxR);
    this.clampZoomPan();
    this.syncOrbitDerivedState();
    this.requestRender();
  }

  /** Re-center and return to 1x full-spread reading framing inside live reading zoom. */
  resetZoomFocus(): void {
    if (!this.readingZoom || this.disposed) return;
    const base = this.getZoomReadingOrbit();
    this.zoomBaseRadius = base.radius;
    this.orbitTgt = {
      ...base,
      theta: normalizeAngleDelta(this.orbitCur.theta, 0),
    };
    this.syncOrbitDerivedState();
    this.requestRender();
  }

  getState(): BookStateSnapshot {
    const key = this.spreadKey(this.currentSpread);
    return {
      isOpen: this.isOpen,
      view: this.currentView,
      spread: this.currentSpread,
      dimensions: this.dims,
      mode: this.config.pages.mode,
      redactedStyle: this.config.pages.redactedStyle ?? 'editorial-card',
      isFlipping: this.hasActiveFlip(),
      webglActive: !this.contextLost,
      isZoomed: this.readingZoom,
      hiResReady: this.readingZoom && this.hiResSpreadKey === key && !this.hiFadeActive,
      zoomFactor: Math.round(this.getZoomFactor() * 100) / 100,
      facingBack: this.isFacingBack(),
    };
  }

  private emitState(): void {
    this.onChange?.(this.getState());
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindEvents();
    this.resizeObserver.disconnect();
    this.hiResLeftTex?.dispose();
    this.hiResRightTex?.dispose();
    this.hiResLeftTex = null;
    this.hiResRightTex = null;
    for (const t of this.retiredHiResTexs) t.dispose();
    this.retiredHiResTexs = [];
    for (const t of this.coverTexCache.values()) t.dispose();
    this.coverTexCache.clear();
    this.clearBookAssembly();
    this.cache.dispose();
    this.envTex.dispose();
    this.shadowTex.dispose();
    this.shadowPlane.geometry.dispose();
    (this.shadowPlane.material as THREE.Material).dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.host) {
      this.host.removeChild(this.renderer.domElement);
    }
  }
}
