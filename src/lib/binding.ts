import type {
  BindingType,
  PaperPreset,
  PrintSpec,
  ResolvedDimensions,
  SpineShape,
} from './types.js';

/** 1 Three.js world unit = 100 mm (keeps shadow frustums and near/far planes well-conditioned). */
export const WORLD_PER_MM = 0.01;

/**
 * Standard average single-leaf (2 page sides) calipers in millimeters
 * across common offset coated, uncoated, book wove, and layflat board stocks.
 */
export const PAPER_CALIPER_MM: Record<
  PaperPreset,
  { caliperMm: number; label: string; ppi: number }
> = {
  'coated-115': { caliperMm: 0.104, label: '115 gsm matte coated', ppi: 488 },
  'coated-130': { caliperMm: 0.116, label: '130 gsm silk coated', ppi: 438 },
  'coated-150': { caliperMm: 0.132, label: '150 gsm art coated', ppi: 385 },
  'uncoated-80': { caliperMm: 0.105, label: '80 gsm uncoated white', ppi: 484 },
  'uncoated-100': { caliperMm: 0.128, label: '100 gsm uncoated white', ppi: 397 },
  'cream-90': { caliperMm: 0.124, label: '90 gsm cream book wove', ppi: 410 },
  'board-350': { caliperMm: 0.44, label: '350 gsm layflat board', ppi: 115 },
};

interface BindingDefaults {
  boardThicknessMm: number;
  overhangXMm: number;
  overhangYMm: number;
  spineAllowanceMm: number;
  gutterArch: number;
  headbands: boolean;
  hasHingeGroove: boolean;
  defaultSpineShape: SpineShape;
  defaultPaper: PaperPreset;
}

const BINDING_DEFAULTS: Record<BindingType, BindingDefaults> = {
  casebound: {
    boardThicknessMm: 2.5,
    overhangXMm: 3.0,
    overhangYMm: 3.0,
    spineAllowanceMm: 1.1, // Glue, mull, and endpapers
    gutterArch: 0.28,
    headbands: true,
    hasHingeGroove: true,
    defaultSpineShape: 'flat',
    defaultPaper: 'coated-115',
  },
  paperback: {
    boardThicknessMm: 0.32,
    overhangXMm: 0.0,
    overhangYMm: 0.0,
    spineAllowanceMm: 0.35, // PUR/EVA adhesive layer
    gutterArch: 0.38,
    headbands: false,
    hasHingeGroove: false,
    defaultSpineShape: 'flat',
    defaultPaper: 'cream-90',
  },
  'saddle-stitch': {
    boardThicknessMm: 0.28,
    overhangXMm: 0.0,
    overhangYMm: 0.0,
    spineAllowanceMm: 0.1,
    gutterArch: 0.14,
    headbands: false,
    hasHingeGroove: false,
    defaultSpineShape: 'rounded',
    defaultPaper: 'coated-130',
  },
  layflat: {
    boardThicknessMm: 2.8,
    overhangXMm: 2.5,
    overhangYMm: 2.5,
    spineAllowanceMm: 1.4,
    gutterArch: 0.04,
    headbands: true,
    hasHingeGroove: true,
    defaultSpineShape: 'flat',
    defaultPaper: 'board-350',
  },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Computes exact physical and normalized Three.js world dimensions from real print specs.
 * Honors an explicit `spineMm` override (e.g. a printer's exact CasePPC template measurement),
 * otherwise derives spine width from page count, paper leaf caliper, glue allowance, and board thickness.
 */
export function resolveBookDimensions(spec: PrintSpec): ResolvedDimensions {
  const binding: BindingType = spec.binding ?? 'casebound';
  const defaults = BINDING_DEFAULTS[binding];
  const widthMm = clamp(spec.widthMm, 60, 420);
  const heightMm = clamp(spec.heightMm, 60, 480);
  const rawPages = Math.max(4, Math.round(spec.pageCount));
  const pageCount = rawPages % 2 === 0 ? rawPages : rawPages + 1;
  const leafCount = pageCount / 2;

  const paperKey = spec.paper ?? defaults.defaultPaper;
  const paperCaliperMm = clamp(
    spec.paperCaliperMm ?? PAPER_CALIPER_MM[paperKey].caliperMm,
    0.04,
    1.5,
  );

  const boardThicknessMm = clamp(spec.boardThicknessMm ?? defaults.boardThicknessMm, 0.15, 5.0);

  const overhangXMm =
    spec.boardOverhangMm !== undefined ? clamp(spec.boardOverhangMm, 0, 8) : defaults.overhangXMm;
  const overhangYMm =
    spec.boardOverhangMm !== undefined ? clamp(spec.boardOverhangMm, 0, 8) : defaults.overhangYMm;

  let spineMm: number;
  let blockThicknessMm: number;
  let spineSource: 'explicit' | 'calculated';

  if (spec.spineMm !== undefined && spec.spineMm > 0) {
    spineSource = 'explicit';
    spineMm = clamp(spec.spineMm, boardThicknessMm * 2 + 1.0, 120);
    blockThicknessMm = Math.max(1.0, spineMm - boardThicknessMm * 2);
  } else {
    spineSource = 'calculated';
    const rawBlock = leafCount * paperCaliperMm + defaults.spineAllowanceMm;
    blockThicknessMm = clamp(rawBlock, 1.0, 110);
    spineMm = blockThicknessMm + boardThicknessMm * 2;
  }

  // Saddle-stitch staples thin booklets; keep visual spine naturally slim.
  if (binding === 'saddle-stitch' && spec.spineMm === undefined) {
    spineMm = Math.min(spineMm, 9.5);
    blockThicknessMm = Math.max(0.8, spineMm - boardThicknessMm * 2);
  }

  const boardWidthMm = widthMm + overhangXMm;
  const boardHeightMm = heightMm + overhangYMm * 2;
  const spineShape: SpineShape = spec.spineShape ?? defaults.defaultSpineShape;
  const headbands = spec.headbands ?? defaults.headbands;

  // Scale gutter arch modestly with physical block thickness so thin books open flatter.
  const thicknessFactor = clamp(0.45 + blockThicknessMm / 42, 0.45, 1.25);
  const gutterArch = defaults.gutterArch * thicknessFactor;

  return {
    worldPerMm: WORLD_PER_MM,
    widthMm,
    heightMm,
    pageCount,
    leafCount,
    spineMm: Number(spineMm.toFixed(3)),
    spineSource,
    paperCaliperMm,
    blockThicknessMm: Number(blockThicknessMm.toFixed(3)),
    boardThicknessMm,
    boardOverhangXMm: overhangXMm,
    boardOverhangYMm: overhangYMm,
    boardWidthMm,
    boardHeightMm,
    binding,
    spineShape,
    headbands,
    pageW: widthMm * WORLD_PER_MM,
    pageH: heightMm * WORLD_PER_MM,
    blockT: blockThicknessMm * WORLD_PER_MM,
    boardT: boardThicknessMm * WORLD_PER_MM,
    boardW: boardWidthMm * WORLD_PER_MM,
    boardH: boardHeightMm * WORLD_PER_MM,
    spineW: spineMm * WORLD_PER_MM,
    overhangX: overhangXMm * WORLD_PER_MM,
    overhangY: overhangYMm * WORLD_PER_MM,
    gutterArch,
    hasHingeGroove: defaults.hasHingeGroove,
  };
}

export function formatMmAndInches(mm: number): string {
  const inches = mm / 25.4;
  return `${mm.toFixed(1)} mm (${inches.toFixed(2)} in)`;
}
