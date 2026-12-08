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
import { PageTextureCache } from './page-textures.js';
import {
  createContactShadowTexture,
  createStudioEnvironment,
  updateHalfBlockGeometry,
  updateRestingPageGeometry,
} from './page-geometry.js';
import {
  clampZoomPanTarget,
  computePresetOrbit,
  computeZoomReadingOrbit,
  damp,
  normalizeAngleDelta,
  type OrbitState,
} from './scene-math.js';
import { buildBookAssembly, type BookRig } from './book-assembly.js';
import { HiResOverlayController } from './hi-res-overlay.js';
import { FlipWaveController, type OpenPageProfile } from './flip-wave.js';
import { bindSceneInput } from './scene-input.js';

/**
 * Self-contained Three.js PBR scene controller for a physical book object.
 * Uses render-on-demand scheduling so idle books do not keep an animation loop running.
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

  private readonly bookRoot = new THREE.Group();
  private readonly bookTiltGroup = new THREE.Group();
  private rig!: BookRig;

  private readonly hiRes: HiResOverlayController;
  private readonly flips: FlipWaveController;

  private currentSpread: SpreadSlot;
  private loadGen = 0;
  private readonly coverTexCache = new Map<string, THREE.Texture>();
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
  private precompileTimer: number | null = null;
  private lastTime = 0;
  private needsRender = true;
  private disposed = false;
  private contextLost = false;
  private readonly reducedMotion: boolean;

  private readonly resizeObserver: ResizeObserver;
  private readonly unbindEvents: () => void;
  private lastResizeW = 0;
  private lastResizeH = 0;
  private lastResizeDpr = 0;

  private readonly onChange?: (snap: BookStateSnapshot) => void;
  private readonly onInteract?: () => void;
  private readonly onDoubleClickOpenSpread?: () => void;
  private readonly onRequestOpen?: () => void;
  private readonly onBackdropTap?: () => void;
  private readonly onCoversReady?: () => void;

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

    this.hiRes = new HiResOverlayController({
      isDisposed: () => this.disposed,
      isReadingZoom: () => this.readingZoom,
      isOpen: () => this.isOpen,
      isReducedMotion: () => this.reducedMotion,
      hasActiveFlip: () => this.flips.hasActiveFlip(),
      getCurrentSpread: () => this.currentSpread,
      getCache: () => this.cache,
      getRig: () => this.rig,
      isTextureInUse: (tex) => this.isTextureInUse(tex),
      reloadSpreadTextures: (spread) => {
        void this.loadSpreadTextures(spread);
      },
      requestRender: () => this.requestRender(),
      emitState: () => this.emitState(),
    });

    this.flips = new FlipWaveController({
      isDisposed: () => this.disposed,
      isOpen: () => this.isOpen,
      isReducedMotion: () => this.reducedMotion,
      isReadingZoom: () => this.readingZoom,
      getOpenCurrent: () => this.openCurrent,
      getProgressCurrent: () => this.progressCurrent,
      setProgressCurrent: (progress) => {
        this.progressCurrent = progress;
      },
      setProgressTarget: (progress) => {
        this.progressTarget = progress;
      },
      getCurrentSpread: () => this.currentSpread,
      setCurrentSpread: (spread) => {
        this.currentSpread = spread;
      },
      getConfig: () => this.config,
      getDims: () => this.dims,
      getResolver: () => this.resolver,
      getCache: () => this.cache,
      getRig: () => this.rig,
      getOpenPageProfile: () => this.getOpenPageProfile(),
      invalidateSpreadLoads: () => {
        this.loadGen++;
      },
      retireHiResForFlip: () => this.hiRes.retire(false),
      flushRetiredHiRes: () => this.hiRes.flushRetired(),
      loadSpreadTextures: (spread) => {
        void this.loadSpreadTextures(spread);
      },
      prefetchNeighbors: (spread) => this.prefetchNeighbors(spread),
      requestHiResUpgrade: (spread) => this.hiRes.requestUpgrade(spread),
      emitState: () => this.emitState(),
      requestRender: () => this.requestRender(),
    });

    this.rebuildAssembly();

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

    this.unbindEvents = bindSceneInput(canvas, {
      getCamera: () => this.camera,
      getBookRoot: () => this.bookRoot,
      getPageMeshes: () => ({ left: this.rig.leftPageMesh, right: this.rig.rightPageMesh }),
      getDims: () => this.dims,
      getConfig: () => this.config,
      isOpen: () => this.isOpen,
      isReadingZoom: () => this.readingZoom,
      getZoomBaseRadius: () => this.zoomBaseRadius,
      getZoomFactor: () => this.getZoomFactor(),
      getOrbitCur: () => this.orbitCur,
      getOrbitTgt: () => this.orbitTgt,
      clampZoomPan: () => this.clampZoomPan(),
      syncOrbitDerivedState: () => this.syncOrbitDerivedState(),
      resetZoomFocus: () => this.resetZoomFocus(),
      requestOpen: () => {
        if (this.onRequestOpen) {
          this.onRequestOpen();
        } else {
          this.open();
        }
      },
      next: () => this.next(),
      prev: () => this.prev(),
      onInteract: () => this.onInteract?.(),
      onBackdropTap: () => this.onBackdropTap?.(),
      onDoubleClickOpenSpread: () => this.onDoubleClickOpenSpread?.(),
      onContextLost: () => {
        this.contextLost = true;
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
      },
      onContextRestored: () => {
        this.contextLost = false;
        this.rebuildAssembly();
        void this.loadSpreadTextures(this.currentSpread);
        this.requestRender();
      },
      requestRender: () => this.requestRender(),
    });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(host);

    this.requestRender();
    this.emitState();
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
    this.scheduleShaderPrecompile();
  }

  private scheduleShaderPrecompile(): void {
    // Pre-compile hidden interior & turning-sheet PBR shaders while idle so the first open/turn
    // runs without a synchronous shader compilation hitch.
    if (this.disposed || this.contextLost || typeof window === 'undefined') return;
    if (this.precompileTimer !== null) window.clearTimeout(this.precompileTimer);
    this.precompileTimer = window.setTimeout(() => {
      this.precompileTimer = null;
      this.precompileHiddenShaders();
    }, 60);
  }

  private precompileHiddenShaders(): void {
    if (this.disposed || this.contextLost || !this.rig) return;
    const rig = this.rig;
    const prevLeftBlock = rig.leftBlock.visible;
    const prevRightPage = rig.rightPageMesh.visible;
    const prevLeftPage = rig.leftPageMesh.visible;
    const prevRightHi = rig.rightHiMesh.visible;
    const prevLeftHi = rig.leftHiMesh.visible;
    const prevLeftHiMap = rig.leftHiMat.map;
    const prevRightHiMap = rig.rightHiMat.map;
    const slot0 = rig.flipPool[0];
    const prevFlipF = slot0?.frontMesh.visible ?? false;
    const prevFlipB = slot0?.backMesh.visible ?? false;

    const blank = this.cache.getBlankPaper();
    rig.leftBlock.visible = true;
    rig.rightPageMesh.visible = true;
    rig.leftPageMesh.visible = true;
    rig.rightHiMesh.visible = true;
    rig.leftHiMesh.visible = true;
    if (!rig.leftHiMat.map) rig.leftHiMat.map = blank;
    if (!rig.rightHiMat.map) rig.rightHiMat.map = blank;
    if (slot0) {
      slot0.frontMesh.visible = true;
      slot0.backMesh.visible = true;
    }

    this.renderer.compile(this.scene, this.camera);

    rig.leftBlock.visible = prevLeftBlock;
    rig.rightPageMesh.visible = prevRightPage;
    rig.leftPageMesh.visible = prevLeftPage;
    rig.rightHiMesh.visible = prevRightHi;
    rig.leftHiMesh.visible = prevLeftHi;
    rig.leftHiMat.map = prevLeftHiMap;
    rig.rightHiMat.map = prevRightHiMap;
    if (slot0) {
      slot0.frontMesh.visible = prevFlipF;
      slot0.backMesh.visible = prevFlipB;
    }
  }

  private rebuildAssembly(): void {
    this.rig?.dispose();
    this.loadGen++;
    this.rig = buildBookAssembly({
      bookRoot: this.bookRoot,
      config: this.config,
      dims: this.dims,
      resolver: this.resolver,
      cache: this.cache,
      maxAnisotropy: this.renderer.capabilities.getMaxAnisotropy(),
      coverTexCache: this.coverTexCache,
      isSceneDisposed: () => this.disposed,
      onRenderNeeded: () => this.requestRender(),
      onCoversLoaded: this.initialCoversNotified
        ? undefined
        : () => this.notifyInitialCoversReady(),
    });
  }

  /** Shared open-book page arch metrics used by both resting sheets and turning leaves. */
  private getOpenPageProfile(): OpenPageProfile {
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
    const rig = this.rig;
    const { easeO, spineSpan, rightT, leftT, gutterX, gutterZ, archH, pageReveal } =
      this.getOpenPageProfile();

    // Twin-hinge linkage: closed (0, 0) -> wide open (-pi/2, -pi/2) lying flat on table.
    const hingeTheta = easeO * (Math.PI / 2);
    rig.spinePivot.rotation.y = -hingeTheta;
    rig.frontPivot.rotation.y = -hingeTheta;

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
    rig.rightBlock.position.set(rightOriginX, 0, 0);
    rig.rightBlock.scale.set(1, 1, 1);
    updateHalfBlockGeometry(rig.rightBlockGeo, {
      gutterZ: rightGutterZ,
      edgeZ: rightT,
      archHeight: archH,
      openAmount: pageReveal,
      clearance: 0.004,
    });

    // Attach left half-block + left printed page flush against the opening front cover inner face
    // so the book parts cleanly at the active spread without floating sheets or block sweep.
    const showLeft = easeO > 0.02;
    rig.leftBlock.visible = showLeft;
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

      rig.leftBlock.position.set(lx, 0, lz);
      rig.leftBlock.rotation.y = leftRotY;
      rig.leftBlock.scale.set(1, 1, 1);
      updateHalfBlockGeometry(rig.leftBlockGeo, {
        gutterZ: leftGutterZ,
        edgeZ: leftT,
        archHeight: archH,
        openAmount: pageReveal,
        clearance: 0.004,
      });

      rig.leftPageMesh.position.set(lx, 0, lz);
      rig.leftPageMesh.rotation.y = leftRotY;
      rig.leftHiMesh.position.set(lx, 0, lz);
      rig.leftHiMesh.rotation.y = leftRotY;
    }

    // Fade headband visibility gently inside open pose so it stays tucked at spine tips.
    rig.headbandsGroup.visible = easeO < 0.72;

    // Show printed interior sheets only once the covers part open, glued straight onto each half-block.
    const pagesVisible = easeO > 0.03;
    rig.rightPageMesh.visible = pagesVisible;
    rig.leftPageMesh.visible = pagesVisible;
    if (!pagesVisible) {
      rig.rightHiMesh.visible = false;
      rig.leftHiMesh.visible = false;
    }

    if (pagesVisible) {
      updateRestingPageGeometry(rig.rightPageGeo, {
        side: 'right',
        pageW: d.pageW,
        pageH: d.pageH,
        gutterX: rightOriginX,
        gutterZ: rightGutterZ + 0.002,
        edgeZ: rightT + 0.002,
        archHeight: archH,
        openAmount: pageReveal,
      });

      updateRestingPageGeometry(rig.leftPageGeo, {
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

  private async loadSpreadTextures(spread: SpreadSlot): Promise<void> {
    const gen = this.loadGen;
    const [leftTex, rightTex] = await Promise.all([
      this.cache.getPageTexture(spread.leftPage, 'left', spread),
      this.cache.getPageTexture(spread.rightPage, 'right', spread),
    ]);

    if (this.disposed || gen !== this.loadGen || this.flips.hasPendingOrActive()) return;
    if (
      spread.leftPage === this.currentSpread.leftPage &&
      spread.rightPage === this.currentSpread.rightPage
    ) {
      if (!this.hiRes.hasSpread(spread)) {
        this.rig.leftPageMat.map = leftTex;
        this.rig.leftPageMat.needsUpdate = true;
        this.rig.rightPageMat.map = rightTex;
        this.rig.rightPageMat.needsUpdate = true;
        // Pre-upload textures onto the GPU while the book may still be closed so opening never stalls.
        if (!this.contextLost) {
          this.renderer.initTexture(leftTex);
          this.renderer.initTexture(rightTex);
        }
        this.hiRes.flushRetired();
        this.requestRender();
        if (this.readingZoom) {
          this.hiRes.requestUpgrade(spread);
        }
      }
    }

    // Quietly prefetch immediate neighbor spreads once any open/close swing has settled.
    if (Math.abs(this.openCurrent - this.openTarget) > 0.05 && typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (!this.disposed && gen === this.loadGen) this.prefetchNeighbors(spread);
      }, 550);
    } else {
      this.prefetchNeighbors(spread);
    }
  }

  private isTextureInUse(tex: THREE.Texture): boolean {
    if (!this.rig) return false;
    if (
      this.rig.leftPageMat.map === tex ||
      this.rig.rightPageMat.map === tex ||
      this.rig.leftHiMat.map === tex ||
      this.rig.rightHiMat.map === tex
    ) {
      return true;
    }
    return this.flips.isTextureInUse(tex);
  }

  private prefetchNeighbors(spread: SpreadSlot): void {
    const skip = this.config.pages.redactedStyle === 'skip';
    const nextSp = this.resolver.getNextSpread(spread.leftPage, skip);
    const prevSp = this.resolver.getPrevSpread(spread.leftPage, skip);
    if (nextSp) this.cache.prefetchSpread(nextSp);
    if (prevSp) this.cache.prefetchSpread(prevSp);
  }

  private tick = (now: number): void => {
    this.rafId = null;
    if (this.disposed || this.contextLost) return;

    const dt = this.lastTime > 0 ? Math.min(0.05, (now - this.lastTime) / 1000) : 0.016;
    this.lastTime = now;

    const lambda = this.reducedMotion ? 80 : 7.8;
    const openLambda = this.reducedMotion ? 80 : 4.8;
    const isHingeMoving = Math.abs(this.openCurrent - this.openTarget) > 0.015;
    const camLambda = this.reducedMotion ? 80 : isHingeMoving ? 5.6 : 8.5;

    this.openCurrent = damp(this.openCurrent, this.openTarget, openLambda, dt);
    if (!this.flips.isWaveActive()) {
      this.progressCurrent = damp(this.progressCurrent, this.progressTarget, lambda * 0.9, dt);
    }
    this.tiltCurrent = damp(this.tiltCurrent, this.tiltTarget, openLambda * 1.05, dt);
    this.flattenCurrent = damp(this.flattenCurrent, this.flattenTarget, lambda * 1.15, dt);

    this.orbitCur.theta = damp(this.orbitCur.theta, this.orbitTgt.theta, camLambda, dt);
    this.orbitCur.phi = damp(this.orbitCur.phi, this.orbitTgt.phi, camLambda, dt);
    this.orbitCur.radius = damp(this.orbitCur.radius, this.orbitTgt.radius, camLambda, dt);
    this.orbitCur.targetX = damp(this.orbitCur.targetX, this.orbitTgt.targetX, camLambda, dt);
    this.orbitCur.targetY = damp(this.orbitCur.targetY, this.orbitTgt.targetY, camLambda, dt);
    this.orbitCur.targetZ = damp(this.orbitCur.targetZ, this.orbitTgt.targetZ, camLambda, dt);

    const flipsActive = this.flips.step(dt);
    const hiFadeActive = this.hiRes.stepFade(dt);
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
        const isHingeMoving = Math.abs(this.openCurrent - this.openTarget) > 0.015;
        this.orbitTgt.radius = next.radius;
        this.orbitTgt.targetX = next.targetX;
        this.orbitTgt.targetY = next.targetY;
        this.orbitTgt.targetZ = next.targetZ;
        if (!isHingeMoving) {
          this.orbitCur.radius = next.radius;
          this.orbitCur.targetX = next.targetX;
          this.orbitCur.targetY = next.targetY;
          this.orbitCur.targetZ = next.targetZ;
        }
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

  // --- Public API ---

  private primeRestingSpread(target: SpreadSlot): void {
    const blank = this.cache.getBlankPaper();
    this.rig.leftPageMat.map = this.cache.peekPage(target.leftPage, 'left', target) ?? blank;
    this.rig.leftPageMat.needsUpdate = true;
    this.rig.rightPageMat.map = this.cache.peekPage(target.rightPage, 'right', target) ?? blank;
    this.rig.rightPageMat.needsUpdate = true;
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
      this.flips.launch(this.currentSpread, target, delta);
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
    this.flips.cancelAndSettle(true);
    if (this.readingZoom) {
      this.readingZoom = false;
      this.flattenTarget = 0;
      this.savedPreZoomState = null;
      this.hiRes.retire(true);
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
      this.flips.cancelAndSettle(false);
      this.hiRes.retire(false);
      this.currentSpread = target;
      this.progressCurrent = target.progress;
      this.progressTarget = target.progress;
      void this.loadSpreadTextures(target);
      this.emitState();
      this.requestRender();
      return;
    }

    const delta = target.leftPage - this.currentSpread.leftPage;
    this.flips.launch(this.currentSpread, target, delta);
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
    this.flips.launch(this.currentSpread, nextSp, delta);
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
    this.flips.launch(this.currentSpread, prevSp, delta);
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
    this.flips.cancelAndSettle(false);
    this.hiRes.retire(false);
    this.hiRes.flushRetired();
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
    this.rebuildAssembly();
    this.applyBookKinematics();
    this.applyCameraPreset(this.currentView, false);
    void this.loadSpreadTextures(this.currentSpread);
    this.scheduleShaderPrecompile();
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
   * reading zoom transition can measure exact start and end bounds.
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
    const meshes = [this.rig.leftPageMesh, this.rig.rightPageMesh];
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
   * Returns the live image/canvas backing the resting left and right 3D page materials.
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
      left: pick(this.rig.leftPageMat),
      right: pick(this.rig.rightPageMat),
    };
  }

  /**
   * Elevates the live 3D book into straight-on full-viewport reading zoom, relaxing the
   * gutter arch, brightening fill light, unlocking wheel/pinch zoom + pan, and streaming
   * high-resolution page textures directly onto the resting 3D sheets.
   * When `snapFraming` is true, radius/target snap synchronously (keeping current theta/phi/arch
   * so an outer CSS transform starts at the exact inline pixel rect and orientation).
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
      this.hiRes.requestUpgrade(this.currentSpread);
      this.emitState();
      this.requestRender();
    } else {
      this.readingZoom = false;
      this.flattenTarget = 0;
      this.tiltTarget = this.isOpen ? 1 : 0;
      this.hiRes.retire(true);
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
   * inline reading pose while keeping camera radius steady so the exit transition smoothly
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
    return {
      isOpen: this.isOpen,
      view: this.currentView,
      spread: this.currentSpread,
      dimensions: this.dims,
      mode: this.config.pages.mode,
      redactedStyle: this.config.pages.redactedStyle ?? 'editorial-card',
      isFlipping: this.flips.hasActiveFlip(),
      webglActive: !this.contextLost,
      isZoomed: this.readingZoom,
      hiResReady: this.readingZoom && this.hiRes.isReadyFor(this.currentSpread),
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
    if (this.precompileTimer !== null) {
      window.clearTimeout(this.precompileTimer);
      this.precompileTimer = null;
    }
    this.unbindEvents();
    this.resizeObserver.disconnect();
    this.hiRes.dispose();
    for (const t of this.coverTexCache.values()) t.dispose();
    this.coverTexCache.clear();
    this.rig.dispose();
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
