import * as THREE from 'three';
import type { BookConfig, CoverFinish, RedactedStyle, SpreadSlot } from './types.js';
import type { NormalizedRange } from './ranges.js';

export const DEFAULT_PAPER = '#FAF7F0';
export const DEFAULT_ENDPAPER = '#E8E0D0';
export const DEFAULT_ACCENT = '#A33A1F';
export const DEFAULT_COVER_BASE = '#1B3348';
export const DEFAULT_COVER_TEXT = '#F4EFE4';

const DEFAULT_PAPER_INK = '#1B2834';
const DEFAULT_PAPER_MUTED = '#59616A';

function wrapCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  startY: number,
  maxWidth: number,
  lineHeight: number,
): void {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  const offsetY = startY - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((ln, i) => ctx.fillText(ln, cx, offsetY + i * lineHeight));
}

/** Generates procedural micro-grain roughness and bump maps matching print finishes. */
export function createCoverGrainTexture(finish: CoverFinish): {
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughness: number;
  bumpScale: number;
} {
  const size = 256;
  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d')!;

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d')!;

  const rImg = rCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);

  let seed = finish === 'cloth' ? 417 : finish === 'matte' ? 193 : 89;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967295;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      let grain = rand();
      let bump: number;

      if (finish === 'cloth') {
        const warp = Math.sin(x * 1.15) * 0.5 + 0.5;
        const weft = Math.sin(y * 1.15) * 0.5 + 0.5;
        const weave = (x + y) % 2 === 0 ? warp * 0.72 + weft * 0.28 : weft * 0.72 + warp * 0.28;
        bump = weave * 0.78 + grain * 0.22;
        grain = 0.78 + weave * 0.14 + (grain - 0.5) * 0.08;
      } else if (finish === 'matte') {
        grain = 0.74 + (grain - 0.5) * 0.1;
        bump = 0.5 + (grain - 0.74) * 1.6;
      } else if (finish === 'satin') {
        grain = 0.46 + (grain - 0.5) * 0.08;
        bump = 0.5 + (rand() - 0.5) * 0.16;
      } else {
        grain = 0.18 + (grain - 0.5) * 0.05;
        bump = 0.5 + (rand() - 0.5) * 0.06;
      }

      const rv = Math.max(0, Math.min(255, Math.round(grain * 255)));
      const bv = Math.max(0, Math.min(255, Math.round(bump * 255)));
      rImg.data[i] = rv;
      rImg.data[i + 1] = rv;
      rImg.data[i + 2] = rv;
      rImg.data[i + 3] = 255;

      bImg.data[i] = bv;
      bImg.data[i + 1] = bv;
      bImg.data[i + 2] = bv;
      bImg.data[i + 3] = 255;
    }
  }

  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(finish === 'cloth' ? 5 : 3, finish === 'cloth' ? 6.5 : 4);

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.copy(roughnessMap.repeat);

  const bumpScale =
    finish === 'cloth' ? 0.0085 : finish === 'matte' ? 0.0022 : finish === 'satin' ? 0.001 : 0.0004;

  return {
    roughnessMap,
    bumpMap,
    roughness: 1.0,
    bumpScale,
  };
}

/** Generates striped paper-block edge textures with optional fore-edge range markers. */
export function createPageEdgeTexture(options: {
  paperColor: string;
  accentColor: string;
  pageCount: number;
  ranges: readonly NormalizedRange[];
  showMarkers: boolean;
  axis: 'u' | 'v';
  startFrac?: number;
  endFrac?: number;
}): THREE.CanvasTexture {
  const { paperColor, accentColor, pageCount, ranges, showMarkers, axis } = options;
  const startFrac = options.startFrac ?? 0;
  const endFrac = options.endFrac ?? 1;

  const w = axis === 'u' ? 512 : 64;
  const h = axis === 'u' ? 64 : 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const base = new THREE.Color(paperColor);
  const accent = new THREE.Color(accentColor);
  const darkBase = base.clone().multiplyScalar(0.84);
  const midBase = base.clone().multiplyScalar(0.93);

  const len = axis === 'u' ? w : h;
  const span = Math.max(0.001, endFrac - startFrac);

  let seed = 9187;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967295;
  };

  for (let i = 0; i < len; i++) {
    const localT = i / (len - 1);
    const bookFrac = startFrac + localT * span;
    const approxPage = Math.max(1, Math.min(pageCount, Math.round(bookFrac * pageCount)));

    const sigWave = Math.sin(bookFrac * Math.max(8, pageCount / 16) * Math.PI * 2) * 0.5 + 0.5;
    const leafNoise = Math.sin(bookFrac * Math.min(pageCount, 320) * Math.PI) * 0.5 + 0.5;
    const jitter = (rand() - 0.5) * 0.08;
    const mix = Math.max(0, Math.min(1, leafNoise * 0.55 + sigWave * 0.25 + jitter));

    const c = darkBase.clone().lerp(midBase, mix).lerp(base, 0.25);

    if (showMarkers) {
      // Pad thin 2-page spans to ~1.1% of stack thickness so ticks remain legible on 600+ page books.
      const minPadPages = Math.max(0.5, pageCount * 0.0055);
      let inside = false;
      for (const r of ranges) {
        if (approxPage >= r.start - minPadPages && approxPage <= r.end + minPadPages) {
          inside = true;
          break;
        }
      }
      if (inside) {
        c.lerp(accent, 0.72);
      }
    }

    ctx.fillStyle = `#${c.getHexString()}`;
    if (axis === 'u') {
      ctx.fillRect(i, 0, 1, h);
    } else {
      ctx.fillRect(0, i, w, 1);
    }
  }

  const rimGrad =
    axis === 'u' ? ctx.createLinearGradient(0, 0, w, 0) : ctx.createLinearGradient(0, 0, 0, h);
  rimGrad.addColorStop(0, 'rgba(20, 18, 15, 0.14)');
  rimGrad.addColorStop(0.06, 'rgba(20, 18, 15, 0)');
  rimGrad.addColorStop(0.94, 'rgba(20, 18, 15, 0)');
  rimGrad.addColorStop(1, 'rgba(20, 18, 15, 0.14)');
  ctx.fillStyle = rimGrad;
  ctx.fillRect(0, 0, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Generates vertical spine typography when no dedicated spine image is supplied. */
export function createGeneratedSpineTexture(
  config: BookConfig,
  spineAspectRatio: number,
): THREE.CanvasTexture {
  const height = 1024;
  const width = Math.max(84, Math.min(360, Math.round(height * Math.max(0.06, spineAspectRatio))));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const bg = config.cover.baseColor ?? DEFAULT_COVER_BASE;
  const ink = config.cover.textColor ?? DEFAULT_COVER_TEXT;
  const accent = config.cover.accentColor ?? config.theme?.accentColor ?? DEFAULT_ACCENT;
  const displayFont = config.theme?.displayFont ?? 'Georgia, serif';
  const uiFont = config.theme?.uiFont ?? 'system-ui, sans-serif';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, 'rgba(0,0,0,0.22)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.06)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.03)');
  grad.addColorStop(0.82, 'rgba(0,0,0,0.08)');
  grad.addColorStop(1, 'rgba(0,0,0,0.24)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.85;
  ctx.fillRect(width * 0.2, 62, width * 0.6, 5);
  ctx.fillRect(width * 0.2, height - 67, width * 0.6, 5);
  ctx.globalAlpha = 1;

  // Top-to-bottom reading orientation standard on US/UK print spines.
  ctx.save();
  ctx.translate(width / 2, height * 0.44);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxTitleW = height * 0.56;
  let fontSize = Math.min(width * 0.44, 42);
  ctx.font = `700 ${fontSize}px ${displayFont}`;
  while (ctx.measureText(config.title).width > maxTitleW && fontSize > 16) {
    fontSize -= 2;
    ctx.font = `700 ${fontSize}px ${displayFont}`;
  }
  ctx.fillText(config.title, 0, 0);
  ctx.restore();

  if (config.author && width >= 92) {
    ctx.save();
    ctx.translate(width / 2, height * 0.82);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.82;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const aSize = Math.min(width * 0.22, 18);
    ctx.font = `600 ${aSize}px ${uiFont}`;
    ctx.fillText(config.author.toUpperCase(), 0, 0);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Generates a typographic front or back cover texture when cover artwork is omitted. */
export function createFallbackCoverTexture(
  config: BookConfig,
  side: 'front' | 'back',
): THREE.CanvasTexture {
  const w = 768;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const bg = config.cover.baseColor ?? DEFAULT_COVER_BASE;
  const ink = config.cover.textColor ?? DEFAULT_COVER_TEXT;
  const accent = config.cover.accentColor ?? config.theme?.accentColor ?? DEFAULT_ACCENT;
  const displayFont = config.theme?.displayFont ?? 'Georgia, serif';
  const uiFont = config.theme?.uiFont ?? 'system-ui, sans-serif';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.25;
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 48, w - 96, h - 96);
  ctx.globalAlpha = 1;

  if (side === 'front') {
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.font = `700 62px ${displayFont}`;
    wrapCenteredText(ctx, config.title, w / 2, 330, w - 160, 74);

    ctx.fillStyle = accent;
    ctx.fillRect(w / 2 - 44, 510, 88, 5);

    if (config.subtitle) {
      ctx.fillStyle = ink;
      ctx.globalAlpha = 0.82;
      ctx.font = `italic 28px ${displayFont}`;
      wrapCenteredText(ctx, config.subtitle, w / 2, 575, w - 180, 38);
      ctx.globalAlpha = 1;
    }

    if (config.author) {
      ctx.fillStyle = ink;
      ctx.globalAlpha = 0.9;
      ctx.font = `600 22px ${uiFont}`;
      ctx.fillText(config.author.toUpperCase(), w / 2, h - 110);
      ctx.globalAlpha = 1;
    }
  } else {
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.45;
    ctx.textAlign = 'center';
    ctx.font = `600 18px ${uiFont}`;
    ctx.fillText(config.title.toUpperCase(), w / 2, h / 2 - 14);
    ctx.font = `400 16px ${uiFont}`;
    ctx.fillText(`${config.print.pageCount} pages`, w / 2, h / 2 + 20);
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Generates a laid-paper endpaper texture for the inner faces of the cover boards. */
export function createEndpaperTexture(
  colorHex: string,
  accentHex: string,
  side: 'front' | 'back',
): THREE.CanvasTexture {
  const w = 512;
  const h = 680;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = colorHex;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(27, 40, 52, 0.025)';
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }

  const isLeft = side === 'front';
  const gx0 = isLeft ? w : 0;
  const gx1 = isLeft ? w - 68 : 68;
  const g = ctx.createLinearGradient(gx0, 0, gx1, 0);
  g.addColorStop(0, 'rgba(20, 18, 15, 0.22)');
  g.addColorStop(0.4, 'rgba(20, 18, 15, 0.06)');
  g.addColorStop(1, 'rgba(20, 18, 15, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = accentHex;
  ctx.globalAlpha = 0.14;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(22, 22, w - 44, h - 44);
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Generates an editorial interleaf sheet canvas for omitted pages in 'ranges' mode. */
export function createRedactedPageCanvas(options: {
  side: 'left' | 'right';
  style: RedactedStyle;
  spread: SpreadSlot;
  config: BookConfig;
  width?: number;
  height?: number;
}): HTMLCanvasElement {
  const { side, style, spread, config } = options;
  const w = options.width ?? 820;
  const h = options.height ?? Math.round(w * (config.print.heightMm / config.print.widthMm));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const paper = config.theme?.paperColor ?? DEFAULT_PAPER;
  const accent = config.theme?.accentColor ?? DEFAULT_ACCENT;
  // Physical paper stays light even when outer chrome uses dark mode; keep page ink dark for contrast.
  const isDarkUi = config.theme?.mode === 'dark';
  const ink = isDarkUi ? DEFAULT_PAPER_INK : (config.theme?.uiText ?? DEFAULT_PAPER_INK);
  const muted = isDarkUi ? DEFAULT_PAPER_MUTED : (config.theme?.uiMuted ?? DEFAULT_PAPER_MUTED);
  const displayFont = config.theme?.displayFont ?? 'Georgia, serif';
  const serifFont = config.theme?.serifFont ?? 'Georgia, serif';
  const uiFont = config.theme?.uiFont ?? 'system-ui, sans-serif';
  const labelText = config.pages.redactedLabel ?? 'Omitted from preview';

  const stock = new THREE.Color(paper).multiplyScalar(0.945);
  ctx.fillStyle = `#${stock.getHexString()}`;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(27, 40, 52, 0.024)';
  for (let y = 0; y < h; y += 5) {
    ctx.fillRect(0, y, w, 1);
  }

  const pageNum = side === 'left' ? spread.leftPage : spread.rightPage;
  const gap = spread.gap;
  const marginX = Math.round(w * 0.1);
  const marginTop = Math.round(h * 0.075);

  ctx.fillStyle = muted;
  ctx.globalAlpha = 0.78;
  ctx.font = `600 ${Math.round(w * 0.0165)}px ${uiFont}`;
  ctx.textAlign = side === 'left' ? 'left' : 'right';
  ctx.fillText(config.title.toUpperCase(), side === 'left' ? marginX : w - marginX, marginTop);
  if (pageNum > 0) {
    ctx.fillText(
      String(pageNum),
      side === 'left' ? marginX : w - marginX,
      h - Math.round(h * 0.05),
    );
  }
  ctx.globalAlpha = 1;

  if (style === 'ghost-lines' || style === 'redacted-bars') {
    const isBars = style === 'redacted-bars';
    const colGap = Math.round(w * 0.04);
    const colW = Math.floor((w - marginX * 2 - colGap) / 2);

    let yStart = marginTop + Math.round(h * 0.065);
    if (side === 'left') {
      ctx.fillStyle = isBars ? ink : muted;
      ctx.globalAlpha = isBars ? 0.34 : 0.22;
      ctx.fillRect(marginX, yStart, Math.round(w * 0.48), Math.round(h * 0.026));
      ctx.globalAlpha = isBars ? 0.24 : 0.14;
      ctx.fillRect(
        marginX,
        yStart + Math.round(h * 0.044),
        Math.round(w * 0.72),
        Math.round(h * 0.011),
      );
      ctx.fillRect(
        marginX,
        yStart + Math.round(h * 0.064),
        Math.round(w * 0.58),
        Math.round(h * 0.011),
      );

      const boxY = yStart + Math.round(h * 0.11);
      const boxH = Math.round(h * 0.25);
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(marginX + w * 0.08, boxY, w - marginX * 2 - w * 0.16, boxH);
      ctx.fillStyle = muted;
      ctx.globalAlpha = isBars ? 0.14 : 0.085;
      ctx.fillRect(marginX + w * 0.08, boxY, w - marginX * 2 - w * 0.16, boxH);
      yStart = boxY + boxH + Math.round(h * 0.055);
    } else {
      const boxH = Math.round(h * 0.26);
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(marginX, yStart, w - marginX * 2, boxH);
      ctx.fillStyle = muted;
      ctx.globalAlpha = isBars ? 0.14 : 0.085;
      ctx.fillRect(marginX, yStart, w - marginX * 2, boxH);
      yStart += boxH + Math.round(h * 0.06);
    }

    let s = (pageNum + 17) * 7919;
    const nextR = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967295;
    };

    const lineH = Math.round(h * 0.0088);
    const step = Math.round(h * 0.0195);
    const bottomLimit = h - Math.round(h * 0.11);

    for (let col = 0; col < 2; col++) {
      const cx = marginX + col * (colW + colGap);
      let cy = yStart;
      let lineInPara = 0;
      while (cy < bottomLimit) {
        const endPara = lineInPara >= 4 && nextR() > 0.55;
        const frac = endPara ? 0.42 + nextR() * 0.36 : 0.86 + nextR() * 0.14;
        ctx.fillStyle = isBars ? ink : muted;
        ctx.globalAlpha = isBars ? 0.28 : 0.16;
        ctx.fillRect(cx, cy, Math.round(colW * frac), lineH);
        cy += endPara ? Math.round(step * 1.65) : step;
        lineInPara = endPara ? 0 : lineInPara + 1;
      }
    }
    ctx.globalAlpha = 1;

    if (side === 'right' && gap) {
      const cw = Math.round(w * 0.68);
      const ch = Math.round(h * 0.22);
      const cx = Math.round((w - cw) / 2);
      const cy = Math.round(h * 0.51);

      ctx.fillStyle = paper;
      ctx.globalAlpha = 0.97;
      ctx.fillRect(cx, cy, cw, ch);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.68;
      ctx.lineWidth = 2;
      ctx.strokeRect(cx, cy, cw, ch);
      ctx.globalAlpha = 1;

      ctx.textAlign = 'center';
      ctx.fillStyle = accent;
      ctx.font = `700 ${Math.round(w * 0.019)}px ${uiFont}`;
      ctx.fillText(labelText.toUpperCase(), w / 2, cy + ch * 0.3);

      ctx.fillStyle = ink;
      ctx.font = `700 ${Math.round(w * 0.036)}px ${displayFont}`;
      ctx.fillText(`Pages ${gap.start} to ${gap.end}`, w / 2, cy + ch * 0.57);

      ctx.fillStyle = muted;
      ctx.font = `italic ${Math.round(w * 0.022)}px ${serifFont}`;
      ctx.fillText(
        `${gap.omittedCount} ${gap.omittedCount === 1 ? 'page' : 'pages'} reserved for full edition`,
        w / 2,
        cy + ch * 0.79,
      );
    }
    return canvas;
  }

  // Default: 'editorial-card' galley interleaf with hairline double rule.
  const framePadX = Math.round(w * 0.1);
  const framePadY = Math.round(h * 0.11);
  ctx.strokeStyle = muted;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 1.6;
  ctx.strokeRect(framePadX, framePadY, w - framePadX * 2, h - framePadY * 2);
  ctx.globalAlpha = 0.22;
  ctx.strokeRect(framePadX + 8, framePadY + 8, w - (framePadX + 8) * 2, h - (framePadY + 8) * 2);
  ctx.globalAlpha = 1;

  if (side === 'left') {
    ctx.save();
    ctx.beginPath();
    ctx.rect(framePadX + 12, framePadY + 12, w - (framePadX + 12) * 2, h - (framePadY + 12) * 2);
    ctx.clip();
    ctx.strokeStyle = muted;
    ctx.globalAlpha = 0.095;
    ctx.lineWidth = 1.1;
    const step = 22;
    for (let x = -h; x < w + h; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, framePadY);
      ctx.lineTo(x + h, framePadY + h);
      ctx.stroke();
    }
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.8;
    ctx.font = `700 ${Math.round(w * 0.019)}px ${uiFont}`;
    ctx.fillText('SAMPLE EDITION PROOF', w / 2, h * 0.46);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(w / 2 - 32, h * 0.49, 64, 2.5);
    ctx.fillStyle = muted;
    ctx.globalAlpha = 0.92;
    ctx.font = `italic ${Math.round(w * 0.024)}px ${serifFont}`;
    const note = gap
      ? `Full book thickness preserved (${config.print.pageCount} pp total)`
      : 'Selected preview spread';
    ctx.fillText(note, w / 2, h * 0.538);
    ctx.globalAlpha = 1;
  } else {
    const startP = gap ? gap.start : pageNum;
    const endP = gap ? gap.end : pageNum;
    const countP = gap ? gap.omittedCount : 1;

    ctx.textAlign = 'center';
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(w * 0.02)}px ${uiFont}`;
    ctx.fillText(labelText.toUpperCase(), w / 2, h * 0.37);

    ctx.fillStyle = accent;
    ctx.fillRect(w / 2 - 32, h * 0.398, 64, 2.5);

    ctx.fillStyle = ink;
    ctx.font = `700 ${Math.round(w * 0.048)}px ${displayFont}`;
    const spanLabel = startP === endP ? `Page ${startP}` : `Pages ${startP} to ${endP}`;
    ctx.fillText(spanLabel, w / 2, h * 0.47);

    ctx.fillStyle = muted;
    ctx.font = `italic ${Math.round(w * 0.026)}px ${serifFont}`;
    ctx.fillText(
      `${countP} ${countP === 1 ? 'page' : 'pages'} held from this preview`,
      w / 2,
      h * 0.518,
    );

    if (gap?.nextReadablePage || gap?.prevReadablePage) {
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(w * 0.25, h * 0.58);
      ctx.lineTo(w * 0.75, h * 0.58);
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.font = `600 ${Math.round(w * 0.021)}px ${uiFont}`;
      ctx.fillStyle = muted;
      let yCue = h * 0.635;
      if (gap.prevReadablePage) {
        const lbl = gap.prevLabel ? `: ${gap.prevLabel}` : '';
        ctx.fillText(`Previous sample: p. ${gap.prevReadablePage}${lbl}`, w / 2, yCue);
        yCue += h * 0.038;
      }
      if (gap.nextReadablePage) {
        const lbl = gap.nextLabel ? `: ${gap.nextLabel}` : '';
        ctx.fillStyle = ink;
        ctx.fillText(`Next sample: p. ${gap.nextReadablePage}${lbl}`, w / 2, yCue);
      }
    }
  }

  return canvas;
}
