import * as THREE from 'three';
import type { BookConfig, RedactedStyle, SpreadSlot } from './types.js';
import type { RangeResolver } from './ranges.js';
import {
  DEFAULT_ACCENT,
  DEFAULT_ENDPAPER,
  DEFAULT_PAPER,
  createEndpaperTexture,
  createRedactedPageCanvas,
} from './procedural-textures.js';

export {
  createCoverGrainTexture,
  createEndpaperTexture,
  createFallbackCoverTexture,
  createGeneratedSpineTexture,
  createPageEdgeTexture,
  createRedactedPageCanvas,
} from './procedural-textures.js';

interface CachedEntry {
  texture: THREE.Texture;
  lastUsed: number;
}

function formatUrlTemplate(template: string, page: number): string {
  return template.replace(/\{page(?::(\d+))?\}/g, (_m, padStr: string | undefined) => {
    const pad = padStr ? Number(padStr) : 0;
    return pad > 0 ? String(page).padStart(pad, '0') : String(page);
  });
}

function configureColorTexture(tex: THREE.Texture, maxAnisotropy: number): THREE.Texture {
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(16, maxAnisotropy);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

function sliceSpreadHalf(
  img: HTMLImageElement,
  isLeftHalf: boolean,
  maxWidth: number,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const halfW = Math.max(1, Math.floor(img.naturalWidth / 2));
  const targetW = Math.min(maxWidth, halfW);
  const targetH = Math.max(1, Math.round((img.naturalHeight / halfW) * targetW));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, isLeftHalf ? 0 : halfW, 0, halfW, img.naturalHeight, 0, 0, targetW, targetH);
  return configureColorTexture(
    new THREE.CanvasTexture(canvas),
    maxAnisotropy,
  ) as THREE.CanvasTexture;
}

async function textureFromRenderOutput(
  output: HTMLCanvasElement | ImageBitmap | string | null,
  maxAnisotropy: number,
): Promise<THREE.Texture | null> {
  if (typeof output === 'string') {
    const img = await loadImageElement(output);
    return configureColorTexture(new THREE.Texture(img), maxAnisotropy);
  }
  if (output instanceof HTMLCanvasElement) {
    return configureColorTexture(new THREE.CanvasTexture(output), maxAnisotropy);
  }
  if (typeof ImageBitmap !== 'undefined' && output instanceof ImageBitmap) {
    return configureColorTexture(new THREE.Texture(output), maxAnisotropy);
  }
  return null;
}

/**
 * Pin-guarded LRU GPU texture cache for interior book pages.
 * Evicts and disposes unpinned least-recently-used textures once `maxEntries` is exceeded.
 */
export class PageTextureCache {
  private readonly cache = new Map<string, CachedEntry>();
  private readonly inflight = new Map<string, Promise<THREE.Texture>>();
  private readonly spreadImages = new Map<string, Promise<HTMLImageElement>>();
  private readonly maxEntries: number;
  private readonly maxAnisotropy: number;
  private tick = 0;
  private disposed = false;
  private blankPaperTex: THREE.CanvasTexture;
  private endpaperFrontTex: THREE.CanvasTexture;
  private endpaperBackTex: THREE.CanvasTexture;
  private isPinned?: (tex: THREE.Texture) => boolean;

  constructor(
    private readonly config: BookConfig,
    private readonly resolver: RangeResolver,
    maxAnisotropy: number,
  ) {
    this.maxEntries = Math.max(6, config.pages.maxCachedTextures ?? 14);
    this.maxAnisotropy = maxAnisotropy;

    const paper = config.theme?.paperColor ?? DEFAULT_PAPER;
    const endpaper = config.theme?.endpaperColor ?? DEFAULT_ENDPAPER;
    const accent = config.theme?.accentColor ?? DEFAULT_ACCENT;

    this.blankPaperTex = this.makeBlankPaper(paper);
    this.endpaperFrontTex = createEndpaperTexture(endpaper, accent, 'front');
    this.endpaperBackTex = createEndpaperTexture(endpaper, accent, 'back');
  }

  setPinPredicate(fn: ((tex: THREE.Texture) => boolean) | undefined): void {
    this.isPinned = fn;
  }

  getBlankPaper(): THREE.Texture {
    return this.blankPaperTex;
  }

  getEndpaper(side: 'front' | 'back'): THREE.Texture {
    return side === 'front' ? this.endpaperFrontTex : this.endpaperBackTex;
  }

  private makeBlankPaper(hex: string): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = 'rgba(27,40,52,0.018)';
    for (let y = 0; y < 64; y += 4) ctx.fillRect(0, y, 64, 1);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  /** Synchronously returns a resident GPU texture, or null if not yet cached. */
  peekPage(page: number, side: 'left' | 'right', spread: SpreadSlot): THREE.Texture | null {
    if (page === 0) return side === 'left' ? this.endpaperFrontTex : this.endpaperBackTex;
    const key = this.cacheKey(page, side, spread);
    const hit = this.cache.get(key);
    if (!hit) return null;
    hit.lastUsed = ++this.tick;
    return hit.texture;
  }

  async getPageTexture(
    page: number,
    side: 'left' | 'right',
    spread: SpreadSlot,
  ): Promise<THREE.Texture> {
    if (this.disposed) return this.blankPaperTex;
    if (page <= 0 || page > this.resolver.pageCount) {
      return side === 'left' ? this.endpaperFrontTex : this.endpaperBackTex;
    }

    const key = this.cacheKey(page, side, spread);
    const existing = this.cache.get(key);
    if (existing) {
      existing.lastUsed = ++this.tick;
      return existing.texture;
    }

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const promise = this.buildPageTexture(page, side, spread)
      .then((tex) => {
        this.inflight.delete(key);
        if (this.disposed) {
          if (tex !== this.blankPaperTex) tex.dispose();
          return this.blankPaperTex;
        }
        this.store(key, tex);
        return tex;
      })
      .catch(() => {
        this.inflight.delete(key);
        return this.blankPaperTex;
      });

    this.inflight.set(key, promise);
    return promise;
  }

  /** Prefetches both sides of an adjacent spread so the next turn displays immediately. */
  prefetchSpread(spread: SpreadSlot): void {
    if (this.disposed) return;
    if (spread.leftPage > 0) void this.getPageTexture(spread.leftPage, 'left', spread);
    if (spread.rightPage > 0) void this.getPageTexture(spread.rightPage, 'right', spread);
  }

  private cacheKey(page: number, side: 'left' | 'right', spread: SpreadSlot): string {
    const readable = side === 'left' ? spread.leftReadable : spread.rightReadable;
    if (!readable) {
      const style = this.config.pages.redactedStyle ?? 'editorial-card';
      const gs = spread.gap ? `${spread.gap.start}-${spread.gap.end}` : String(page);
      return `redacted:${style}:${side}:${gs}`;
    }
    return `page:${page}:${side}`;
  }

  private async buildPageTexture(
    page: number,
    side: 'left' | 'right',
    spread: SpreadSlot,
  ): Promise<THREE.Texture> {
    const readable = side === 'left' ? spread.leftReadable : spread.rightReadable;
    if (!readable) {
      const style: RedactedStyle =
        this.config.pages.redactedStyle === 'skip'
          ? 'editorial-card'
          : (this.config.pages.redactedStyle ?? 'editorial-card');
      const canvas = createRedactedPageCanvas({ side, style, spread, config: this.config });
      return configureColorTexture(new THREE.CanvasTexture(canvas), this.maxAnisotropy);
    }

    if (spread.asset && (page === spread.asset.leftPage || page === spread.asset.rightPage)) {
      const img = await this.getSpreadImage(spread.asset.url);
      return sliceSpreadHalf(img, page === spread.asset.leftPage, 1024, this.maxAnisotropy);
    }

    const explicitUrl = this.config.pages.pageUrls?.[page];
    if (explicitUrl) {
      const img = await loadImageElement(explicitUrl);
      return configureColorTexture(new THREE.Texture(img), this.maxAnisotropy);
    }

    const tpl = this.config.pages.pageUrlTemplate;
    if (tpl) {
      const url = typeof tpl === 'function' ? tpl(page) : formatUrlTemplate(tpl, page);
      const img = await loadImageElement(url);
      return configureColorTexture(new THREE.Texture(img), this.maxAnisotropy);
    }

    if (this.config.pages.renderPage) {
      const targetW = 920;
      const targetH = Math.round(
        targetW * (this.config.print.heightMm / this.config.print.widthMm),
      );
      const out = await this.config.pages.renderPage(page, targetW, targetH);
      return (await textureFromRenderOutput(out, this.maxAnisotropy)) ?? this.blankPaperTex;
    }

    const honestConfig: BookConfig = {
      ...this.config,
      pages: {
        ...this.config.pages,
        redactedLabel: this.config.pages.redactedLabel ?? 'Page not supplied',
      },
    };
    const canvas = createRedactedPageCanvas({
      side,
      style: 'editorial-card',
      spread,
      config: honestConfig,
    });
    return configureColorTexture(new THREE.CanvasTexture(canvas), this.maxAnisotropy);
  }

  private getSpreadImage(url: string): Promise<HTMLImageElement> {
    let p = this.spreadImages.get(url);
    if (!p) {
      p = loadImageElement(url).catch((err) => {
        this.spreadImages.delete(url);
        throw err;
      });
      this.spreadImages.set(url, p);
      if (this.spreadImages.size > 12) {
        const oldest = this.spreadImages.keys().next().value;
        if (oldest && oldest !== url) this.spreadImages.delete(oldest);
      }
    }
    return p;
  }

  private store(key: string, texture: THREE.Texture): void {
    if (texture === this.blankPaperTex) return;
    this.cache.set(key, { texture, lastUsed: ++this.tick });

    while (this.cache.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestTick = Infinity;
      for (const [k, entry] of this.cache.entries()) {
        if (k === key) continue;
        if (this.isPinned?.(entry.texture)) continue;
        if (entry.lastUsed < oldestTick) {
          oldestTick = entry.lastUsed;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const victim = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      victim?.texture.dispose();
    }
  }

  /**
   * Loads an uncached high-resolution texture for a readable page during 3D reading zoom.
   * The caller owns and disposes the returned texture.
   */
  async loadHiResPageTexture(
    page: number,
    side: 'left' | 'right',
    spread: SpreadSlot,
  ): Promise<THREE.Texture | null> {
    if (this.disposed || page < 1 || page > this.resolver.pageCount) return null;
    const readable = side === 'left' ? spread.leftReadable : spread.rightReadable;
    if (!readable) return null;

    try {
      if (spread.asset?.hiResUrl) {
        const img = await loadImageElement(spread.asset.hiResUrl);
        if (this.disposed) return null;
        return sliceSpreadHalf(img, side === 'left', 1800, this.maxAnisotropy);
      }

      const explicitHi = this.config.pages.hiResPageUrls?.[page];
      if (explicitHi) {
        const img = await loadImageElement(explicitHi);
        if (this.disposed) return null;
        return configureColorTexture(new THREE.Texture(img), this.maxAnisotropy);
      }

      const hiTpl = this.config.pages.hiResPageUrlTemplate;
      if (hiTpl) {
        const url = typeof hiTpl === 'function' ? hiTpl(page) : formatUrlTemplate(hiTpl, page);
        const img = await loadImageElement(url);
        if (this.disposed) return null;
        return configureColorTexture(new THREE.Texture(img), this.maxAnisotropy);
      }

      if (this.config.pages.renderPage) {
        const targetW = Math.max(
          1024,
          Math.min(2200, Math.round(this.config.pages.hiResRenderWidth ?? 1600)),
        );
        const targetH = Math.round(
          targetW * (this.config.print.heightMm / this.config.print.widthMm),
        );
        const out = await this.config.pages.renderPage(page, targetW, targetH);
        if (this.disposed) return null;
        const tex = await textureFromRenderOutput(out, this.maxAnisotropy);
        if (this.disposed) {
          tex?.dispose();
          return null;
        }
        return tex;
      }
    } catch {
      return null;
    }

    return null;
  }

  getStats(): { cached: number; max: number } {
    return { cached: this.cache.size, max: this.maxEntries };
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.cache.values()) {
      entry.texture.dispose();
    }
    this.cache.clear();
    this.inflight.clear();
    this.spreadImages.clear();
    this.blankPaperTex.dispose();
    this.endpaperFrontTex.dispose();
    this.endpaperBackTex.dispose();
  }
}

export async function loadCoverTexture(
  url: string | undefined,
  fallback: () => THREE.CanvasTexture,
  maxAnisotropy: number,
): Promise<THREE.Texture> {
  if (!url) {
    return configureColorTexture(fallback(), maxAnisotropy);
  }
  try {
    const img = await loadImageElement(url);
    return configureColorTexture(new THREE.Texture(img), maxAnisotropy);
  } catch {
    return configureColorTexture(fallback(), maxAnisotropy);
  }
}
