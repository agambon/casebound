import { describe, expect, it } from 'vitest';
import { resolveBookDimensions } from '../src/lib/binding';
import {
  EXACT_LEAF_LIMIT,
  MAX_RIFFLE_LEAVES,
  clampZoomPanTarget,
  computePresetOrbit,
  computeWaveLeafCount,
  computeZoomReadingOrbit,
  damp,
  normalizeAngleDelta,
} from '../src/lib/scene-math';

describe('scene math helpers', () => {
  it('uses exact leaf counts up to 6 leaves and caps large jumps at MAX_RIFFLE_LEAVES', () => {
    for (let i = 1; i <= EXACT_LEAF_LIMIT; i++) {
      expect(computeWaveLeafCount(i)).toBe(i);
    }
    expect(computeWaveLeafCount(20)).toBeGreaterThan(EXACT_LEAF_LIMIT);
    expect(computeWaveLeafCount(20)).toBeLessThanOrEqual(20);
    expect(computeWaveLeafCount(500)).toBe(MAX_RIFFLE_LEAVES);
  });

  it('wraps target angles to the shortest signed path around 2*pi', () => {
    const start = Math.PI - 0.1;
    const target = -Math.PI + 0.1;
    const wrapped = normalizeAngleDelta(start, target);
    expect(Math.abs(wrapped - start)).toBeCloseTo(0.2, 5);
  });

  it('moves monotonically toward target under exponential damping', () => {
    const mid = damp(0, 10, 8, 0.1);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(10);
    expect(damp(0, 10, 8, 0)).toBe(0);
  });

  it('frames open spreads farther back on width-constrained viewports and pulls closer in reading mode', () => {
    const dims = resolveBookDimensions({ widthMm: 180, heightMm: 240, pageCount: 300 });
    const heroNarrow = computePresetOrbit(dims, 'hero', 0.8, 36);
    const openNarrow = computePresetOrbit(dims, 'open', 0.8, 36);
    const openWide = computePresetOrbit(dims, 'open', 1.6, 36);
    const readingWide = computePresetOrbit(dims, 'reading', 1.6, 36);
    const zoomWide = computeZoomReadingOrbit(dims, 1.6, 36);
    const zoomNarrow = computeZoomReadingOrbit(dims, 0.6, 36);

    expect(openNarrow.radius).toBeGreaterThan(heroNarrow.radius);
    expect(readingWide.radius).toBeLessThan(openWide.radius);
    expect(zoomNarrow.radius).toBeGreaterThan(zoomWide.radius);
    expect(zoomWide.theta).toBe(0);
  });

  it('recenters pan at 1x magnification and clamps pan symmetrically when magnified', () => {
    const dims = resolveBookDimensions({ widthMm: 180, heightMm: 240, pageCount: 240 });
    expect(clampZoomPanTarget(dims, 1, 5, -5)).toEqual({ targetX: 0, targetY: 0 });

    const clamped = clampZoomPanTarget(dims, 2.5, 50, -50);
    expect(clamped.targetX).toBeGreaterThan(0);
    expect(clamped.targetX).toBeLessThan(5);
    expect(clamped.targetY).toBeLessThan(0);
    expect(clamped.targetY).toBeGreaterThan(-5);
  });
});
