import { describe, expect, it } from 'vitest';
import {
  PAPER_CALIPER_MM,
  WORLD_PER_MM,
  formatMmAndInches,
  resolveBookDimensions,
} from '../src/lib/binding';

describe('resolveBookDimensions', () => {
  it('calculates casebound spine width from page count, paper caliper, glue allowance, and boards', () => {
    const dims = resolveBookDimensions({
      widthMm: 180,
      heightMm: 240,
      pageCount: 320,
      binding: 'casebound',
      paper: 'coated-130',
    });

    const expectedBlock = 160 * PAPER_CALIPER_MM['coated-130'].caliperMm + 1.1;
    const expectedSpine = expectedBlock + 2.5 * 2;
    expect(dims.spineSource).toBe('calculated');
    expect(dims.leafCount).toBe(160);
    expect(dims.blockThicknessMm).toBeCloseTo(expectedBlock, 3);
    expect(dims.spineMm).toBeCloseTo(expectedSpine, 3);
    expect(dims.boardWidthMm).toBe(183);
    expect(dims.boardHeightMm).toBe(246);
    expect(dims.headbands).toBe(true);
    expect(dims.hasHingeGroove).toBe(true);
    expect(dims.pageW).toBeCloseTo(180 * WORLD_PER_MM, 6);
  });

  it('honors an explicit printer spine width override over paper caliper calculation', () => {
    const dims = resolveBookDimensions({
      widthMm: 190,
      heightMm: 250,
      pageCount: 400,
      binding: 'casebound',
      spineMm: 34.25,
    });

    expect(dims.spineSource).toBe('explicit');
    expect(dims.spineMm).toBe(34.25);
    expect(dims.blockThicknessMm).toBeCloseTo(34.25 - 5.0, 3);
  });

  it('rounds odd page counts up to an even leaf pair and clamps tiny counts to 4', () => {
    const odd = resolveBookDimensions({ widthMm: 150, heightMm: 220, pageCount: 25 });
    const tiny = resolveBookDimensions({ widthMm: 150, heightMm: 220, pageCount: 1 });

    expect(odd.pageCount).toBe(26);
    expect(odd.leafCount).toBe(13);
    expect(tiny.pageCount).toBe(4);
    expect(tiny.leafCount).toBe(2);
  });

  it('gives trade paperbacks flush boards with zero overhang and no headbands', () => {
    const dims = resolveBookDimensions({
      widthMm: 152,
      heightMm: 229,
      pageCount: 200,
      binding: 'paperback',
    });

    expect(dims.boardOverhangXMm).toBe(0);
    expect(dims.boardOverhangYMm).toBe(0);
    expect(dims.boardWidthMm).toBe(152);
    expect(dims.boardHeightMm).toBe(229);
    expect(dims.headbands).toBe(false);
    expect(dims.hasHingeGroove).toBe(false);
  });

  it('keeps saddle-stitch booklet spines slim when no explicit spine override is given', () => {
    const dims = resolveBookDimensions({
      widthMm: 148,
      heightMm: 210,
      pageCount: 240,
      binding: 'saddle-stitch',
    });

    expect(dims.spineMm).toBeLessThanOrEqual(9.5);
    expect(dims.spineShape).toBe('rounded');
  });

  it('formats millimeter values with inches to two decimal places', () => {
    expect(formatMmAndInches(25.4)).toBe('25.4 mm (1.00 in)');
  });
});
