import type { CameraPreset, ResolvedDimensions } from './types.js';

export interface OrbitState {
  /** Horizontal azimuth around Y in radians (0 = facing from +Z). */
  theta: number;
  /** Vertical elevation angle in radians (+ looks down from above). */
  phi: number;
  radius: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export const POOL_SIZE = 14;
export const EXACT_LEAF_LIMIT = 6;
export const MAX_RIFFLE_LEAVES = 34;

/** Maps physical leaf travel to exact turns up to 6 leaves and a capped riffle wave beyond. */
export function computeWaveLeafCount(physicalLeaves: number): number {
  const n = Math.max(1, Math.round(physicalLeaves));
  if (n <= EXACT_LEAF_LIMIT) return n;
  const scaled = Math.round(EXACT_LEAF_LIMIT + Math.sqrt(n - EXACT_LEAF_LIMIT) * 1.62);
  return Math.max(EXACT_LEAF_LIMIT + 1, Math.min(n, MAX_RIFFLE_LEAVES, scaled));
}

/** Frame-rate independent exponential damping toward `target`. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/** Returns the target angle closest to `current` modulo 2*pi so orbits never spin the long way. */
export function normalizeAngleDelta(current: number, target: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return current + d;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function fitDistance(
  height: number,
  width: number,
  fillH: number,
  fillW: number,
  aspect: number,
  fovDeg: number,
): number {
  const tanHalf = Math.tan((fovDeg * Math.PI) / 180 / 2);
  const byHeight = height / (2 * fillH * tanHalf);
  const byWidth = width / (2 * fillW * tanHalf * aspect);
  return Math.max(byHeight, byWidth);
}

/** Computes a framing orbit that keeps the full book inside the viewport at any aspect ratio. */
export function computePresetOrbit(
  dims: ResolvedDimensions,
  preset: CameraPreset,
  cameraAspect: number,
  fovDeg: number,
): OrbitState {
  const aspect = Math.max(0.45, cameraAspect);
  const closedR = fitDistance(
    dims.boardH * 1.08,
    (dims.boardW + dims.spineW) * 1.15,
    0.76,
    0.78,
    aspect,
    fovDeg,
  );
  const openW = dims.boardW * 2 + dims.spineW;
  const openR = fitDistance(dims.boardH * 1.06, openW * 1.05, 0.8, 0.88, aspect, fovDeg);

  switch (preset) {
    case 'front':
      return {
        theta: -0.06,
        phi: 0.04,
        radius: closedR * 0.96,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
      };
    case 'spine':
      return {
        theta: -Math.PI * 0.48,
        phi: 0.05,
        radius: closedR * 0.94,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
      };
    case 'back':
      return {
        theta: Math.PI - 0.08,
        phi: 0.04,
        radius: closedR * 0.96,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
      };
    case 'top':
      return {
        theta: -0.28,
        phi: 0.88,
        radius: closedR * 1.06,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
      };
    case 'open':
      return {
        theta: 0.05,
        phi: 0.22,
        radius: openR * 0.94,
        targetX: 0,
        targetY: -0.02,
        targetZ: 0.08,
      };
    case 'reading':
      return { theta: 0, phi: 0.04, radius: openR * 0.86, targetX: 0, targetY: 0, targetZ: 0.06 };
    case 'hero':
    default:
      return {
        theta: -0.48,
        phi: 0.11,
        radius: closedR * 1.06,
        targetX: -dims.spineW * 0.15,
        targetY: -0.06,
        targetZ: 0,
      };
  }
}

/** Computes the straight-on framing orbit used when elevated in 3D reading zoom. */
export function computeZoomReadingOrbit(
  dims: ResolvedDimensions,
  cameraAspect: number,
  fovDeg: number,
): OrbitState {
  const aspect = Math.max(0.45, cameraAspect);
  const openW = dims.boardW * 2 + dims.spineW;
  const isNarrow = aspect < 0.85;
  const radius = fitDistance(
    dims.boardH * 1.02,
    openW * 1.02,
    isNarrow ? 0.86 : 0.92,
    isNarrow ? 0.94 : 0.88,
    aspect,
    fovDeg,
  );
  return {
    theta: 0,
    phi: 0.01,
    radius,
    targetX: 0,
    targetY: 0,
    targetZ: 0.04,
  };
}

/** Clamps pan offsets while magnified so the spread stays within reach of the viewport. */
export function clampZoomPanTarget(
  dims: ResolvedDimensions,
  zoomFactor: number,
  targetX: number,
  targetY: number,
): { targetX: number; targetY: number } {
  if (zoomFactor <= 1.05) {
    return { targetX: 0, targetY: 0 };
  }
  const openW = dims.boardW * 2 + dims.spineW;
  const panFrac = Math.max(0, 1 - 1 / zoomFactor);
  const maxPanX = openW * 0.56 * panFrac + 0.12;
  const maxPanY = dims.boardH * 0.54 * panFrac + 0.08;
  return {
    targetX: clamp(targetX, -maxPanX, maxPanX),
    targetY: clamp(targetY, -maxPanY, maxPanY),
  };
}
