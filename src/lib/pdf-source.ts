import type { PageRenderFn } from './types.js';

export type PdfInput = string | URL | File | Blob | ArrayBuffer | Uint8Array;

export type PdfLayoutMode = 'auto' | 'single' | 'spreads';

export interface PdfSourceOptions {
  /**
   * URL pointing to `pdf.worker.min.mjs`.
   * In Vite apps, pass `import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'`.
   */
  workerSrc?: string;
  /**
   * Press bleed margin (in millimeters) present on all four edges of each PDF page.
   * Cropped away cleanly during rendering and subtracted from `widthMm` / `heightMm`.
   * Example: pass `3` for a 197 x 254 mm PDF whose trimmed size is 191 x 248 mm.
   * Default: `0`.
   */
  bleedMm?: number;
  /**
   * How PDF pages map to logical book pages:
   * - `'single'`: 1 PDF page = 1 book page (standard interior print PDF).
   * - `'spreads'`: splits double-wide PDF pages into left and right halves.
   * - `'auto'`: treats PDFs with > 64 pages as `'single'` (avoids upfront range reads);
   *   for smaller PDFs, automatically splits double-wide facing spreads when detected.
   * Default: `'auto'`.
   */
  layout?: PdfLayoutMode;
  /** Byte chunk size for HTTP `Range` / `File.slice()` streaming. Default: `262144` (256 KB). */
  rangeChunkSize?: number;
  /** Background paper fill used behind transparent PDF regions. Default: `'#FAF7F0'`. */
  paperBackground?: string;
  /** Optional explicit max canvas pixel width per rendered single page. Default: `1800`. */
  maxRenderWidth?: number;
  /** Optional callback invoked when rendering a PDF page fails. */
  onError?: (page: number, error: unknown) => void;
}

export interface PdfBookSource {
  /** Logical book page count derived directly from the supplied PDF. */
  readonly pageCount: number;
  /** Raw page count in the PDF document before any spread splitting. */
  readonly pdfPageCount: number;
  /** Trimmed single-page width in millimeters (`rawWidthMm - bleedMm * 2`). */
  widthMm: number;
  /** Trimmed single-page height in millimeters (`rawHeightMm - bleedMm * 2`). */
  heightMm: number;
  /** Uncropped PDF single-page width in millimeters. */
  readonly rawWidthMm: number;
  /** Uncropped PDF single-page height in millimeters. */
  readonly rawHeightMm: number;
  /** Active bleed trim margin in millimeters on all four edges. */
  bleedMm: number;
  /** Resolved page mapping mode. */
  readonly layout: 'single' | 'spreads';
  /** Document title read from PDF metadata, if present. */
  readonly title?: string;
  /** Document author read from PDF metadata, if present. */
  readonly author?: string;
  /** Source display label (filename or URL basename). */
  readonly label: string;
  /** Update bleed crop margin (mm) and recompute trimmed `widthMm` / `heightMm`. */
  setBleedMm(mm: number): { widthMm: number; heightMm: number };
  /** Lazy per-page canvas renderer compatible with `PagesConfig.renderPage`. */
  readonly renderPage: PageRenderFn;
  /** Release the underlying `pdf.js` document, worker handles, and pending tasks. */
  dispose(): Promise<void>;
}

interface PageSliceRef {
  pdfPage: number;
  half: 'full' | 'left' | 'right';
}

const PT_TO_MM = 25.4 / 72;
const MM_TO_PT = 72 / 25.4;

function labelFromInput(input: PdfInput): string {
  if (typeof File !== 'undefined' && input instanceof File && input.name) {
    return input.name;
  }
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return `Local PDF (${(input.size / 1e6).toFixed(1)} MB)`;
  }
  if (typeof input === 'string' || input instanceof URL) {
    const raw = String(input).split('?')[0].split('#')[0];
    const parts = raw.split('/');
    return decodeURIComponent(parts[parts.length - 1] || raw);
  }
  return 'In-memory PDF';
}

/**
 * Loads a real PDF lazily via `pdfjs-dist` so page count, trim dimensions, and rendered
 * interior pages always come directly from the supplied document.
 *
 * Large PDFs (including 400+ MB 600-page press files) stay lightweight:
 * - `File` / `Blob` inputs read strictly requested byte slices via `File.slice()`.
 * - URL inputs use `disableAutoFetch: true` and `disableStream: true` so servers supporting
 *   HTTP `Range` (`206 Partial Content`) transfer only the xref table and visible pages.
 */
export async function createPdfPageSource(
  input: PdfInput,
  options: PdfSourceOptions = {},
): Promise<PdfBookSource> {
  const pdfjs = await import('pdfjs-dist');
  if (options.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = options.workerSrc;
  }

  const rangeChunkSize = Math.max(16384, options.rangeChunkSize ?? 262144);
  const paperBg = options.paperBackground ?? '#FAF7F0';
  const maxRenderWidth = Math.max(480, options.maxRenderWidth ?? 1800);
  const requestedLayout = options.layout ?? 'auto';

  let transportAborted = false;
  const activeAbortControllers = new Set<AbortController>();
  let loadingTask: ReturnType<typeof pdfjs.getDocument>;

  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    const blob = input;
    class BlobRangeTransport extends pdfjs.PDFDataRangeTransport {
      override requestDataRange(begin: number, end: number): void {
        if (transportAborted) return;
        const safeEnd = Math.min(blob.size, end);
        void blob
          .slice(begin, safeEnd)
          .arrayBuffer()
          .then((buf) => {
            if (!transportAborted) {
              this.onDataRange(begin, new Uint8Array(buf));
            }
          })
          .catch(() => {
            if (!transportAborted) {
              this.onDataRange(begin, new Uint8Array(0));
            }
          });
      }
      override abort(): void {
        transportAborted = true;
      }
    }

    const transport = new BlobRangeTransport(blob.size, null);
    loadingTask = pdfjs.getDocument({
      range: transport,
      rangeChunkSize,
      disableAutoFetch: true,
      disableStream: true,
    });
  } else if (typeof input === 'string' || input instanceof URL) {
    const urlStr = String(input);
    // Probe with HEAD first so range-capable servers never trigger an un-ranged full-file GET.
    let rangedLength = 0;
    try {
      const head = await fetch(urlStr, { method: 'HEAD' });
      const accepts = (head.headers.get('accept-ranges') ?? '').toLowerCase();
      const len = Number(head.headers.get('content-length') ?? '0');
      if (head.ok && accepts.includes('bytes') && Number.isFinite(len) && len > 0) {
        rangedLength = len;
      }
    } catch {
      // Fall through to pdf.js default URL loader (e.g. if server blocks HEAD or CORS hides headers).
    }

    if (rangedLength > 0) {
      class HttpRangeTransport extends pdfjs.PDFDataRangeTransport {
        override requestDataRange(begin: number, end: number): void {
          if (transportAborted) return;
          const safeEndInclusive = Math.min(rangedLength - 1, Math.max(begin, end - 1));
          const ac = new AbortController();
          activeAbortControllers.add(ac);
          void fetch(urlStr, {
            headers: { Range: `bytes=${begin}-${safeEndInclusive}` },
            signal: ac.signal,
          })
            .then((res) => {
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              return res.arrayBuffer();
            })
            .then((buf) => {
              if (!transportAborted) {
                this.onDataRange(begin, new Uint8Array(buf));
              }
            })
            .catch(() => {
              if (!transportAborted) {
                this.onDataRange(begin, new Uint8Array(0));
              }
            })
            .finally(() => {
              activeAbortControllers.delete(ac);
            });
        }
        override abort(): void {
          transportAborted = true;
          for (const ac of activeAbortControllers) ac.abort();
          activeAbortControllers.clear();
        }
      }

      const transport = new HttpRangeTransport(rangedLength, null);
      loadingTask = pdfjs.getDocument({
        range: transport,
        rangeChunkSize,
        disableAutoFetch: true,
        disableStream: true,
      });
    } else {
      loadingTask = pdfjs.getDocument({
        url: urlStr,
        rangeChunkSize,
        disableAutoFetch: true,
        disableStream: true,
      });
    }
  } else if (input instanceof Uint8Array) {
    loadingTask = pdfjs.getDocument({ data: input });
  } else if (input instanceof ArrayBuffer) {
    loadingTask = pdfjs.getDocument({ data: new Uint8Array(input) });
  } else {
    throw new Error('Unsupported PDF input type.');
  }

  const pdfDoc = await loadingTask.promise;
  const pdfPageCount = pdfDoc.numPages;
  if (pdfPageCount < 1) {
    await loadingTask.destroy();
    throw new Error('The supplied PDF contains zero pages.');
  }

  // Read page 1 dimensions (and optional metadata).
  const firstPage = await pdfDoc.getPage(1);
  const firstVp = firstPage.getViewport({ scale: 1 });
  let baseWidthPt = firstVp.width;
  let baseHeightPt = firstVp.height;
  firstPage.cleanup();

  let docTitle: string | undefined;
  let docAuthor: string | undefined;
  try {
    const meta = await pdfDoc.getMetadata();
    const info = meta.info as Record<string, unknown> | undefined;
    if (info && typeof info.Title === 'string' && info.Title.trim()) {
      docTitle = info.Title.trim();
    }
    if (info && typeof info.Author === 'string' && info.Author.trim()) {
      docAuthor = info.Author.trim();
    }
  } catch {
    // Metadata is optional; ignore malformed info dictionaries.
  }

  // Determine whether to map 1:1 (single pages) or split double-wide spreads.
  let sliceMap: PageSliceRef[] | null = null;
  let detectedLayout: 'single' | 'spreads' = 'single';

  const shouldInspectSpreads =
    requestedLayout === 'spreads' || (requestedLayout === 'auto' && pdfPageCount <= 64);

  if (shouldInspectSpreads) {
    let hasDoubleWide = false;
    const widths: Array<{ w: number; h: number }> = [{ w: firstVp.width, h: firstVp.height }];
    for (let i = 2; i <= pdfPageCount; i++) {
      const p = await pdfDoc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      widths.push({ w: vp.width, h: vp.height });
      p.cleanup();
    }

    const minW = Math.min(...widths.map((d) => d.w));
    for (const d of widths) {
      const isDoubleOfSmallest = Math.abs(d.w / minW - 2) < 0.14;
      const isWideSpread = requestedLayout === 'spreads' && d.w > d.h * 1.25;
      if (isDoubleOfSmallest || isWideSpread) {
        hasDoubleWide = true;
        break;
      }
    }

    if (hasDoubleWide) {
      detectedLayout = 'spreads';
      sliceMap = [];
      let singleW = minW;
      let singleH = widths[0].h;
      for (let i = 0; i < widths.length; i++) {
        const d = widths[i];
        const splitThis =
          Math.abs(d.w / minW - 2) < 0.14 || (requestedLayout === 'spreads' && d.w > d.h * 1.25);
        if (splitThis) {
          sliceMap.push({ pdfPage: i + 1, half: 'left' });
          sliceMap.push({ pdfPage: i + 1, half: 'right' });
          singleW = d.w / 2;
          singleH = d.h;
        } else {
          sliceMap.push({ pdfPage: i + 1, half: 'full' });
          singleW = d.w;
          singleH = d.h;
        }
      }
      baseWidthPt = singleW;
      baseHeightPt = singleH;
    }
  }

  const rawWidthMm = Number((baseWidthPt * PT_TO_MM).toFixed(2));
  const rawHeightMm = Number((baseHeightPt * PT_TO_MM).toFixed(2));

  function computeTrim(bleed: number): { bleedMm: number; widthMm: number; heightMm: number } {
    const maxSafeBleed = Math.max(0, Math.min(rawWidthMm, rawHeightMm) * 0.2);
    const clamped = Math.max(0, Math.min(maxSafeBleed, Number.isFinite(bleed) ? bleed : 0));
    return {
      bleedMm: Number(clamped.toFixed(2)),
      widthMm: Number(Math.max(10, rawWidthMm - clamped * 2).toFixed(2)),
      heightMm: Number(Math.max(10, rawHeightMm - clamped * 2).toFixed(2)),
    };
  }

  const initialTrim = computeTrim(options.bleedMm ?? 0);
  const logicalPageCount = sliceMap ? sliceMap.length : pdfPageCount;

  let disposed = false;
  const inflight = new Map<string, Promise<HTMLCanvasElement | null>>();

  // Bounded LIFO concurrency queue (2 concurrent renders = one open facing spread).
  // Prioritizes the newest requested page and drops stale intermediate jobs during fast scrubbing.
  let activeRenders = 0;
  const waitQueue: Array<(proceed: boolean) => void> = [];
  const acquireSlot = async (): Promise<boolean> => {
    if (activeRenders < 2) {
      activeRenders++;
      return true;
    }
    while (waitQueue.length >= 8) {
      const oldest = waitQueue.shift();
      oldest?.(false);
    }
    const ok = await new Promise<boolean>((resolve) => waitQueue.push(resolve));
    if (ok) activeRenders++;
    return ok;
  };
  const releaseSlot = (): void => {
    activeRenders = Math.max(0, activeRenders - 1);
    const next = waitQueue.pop();
    if (next) next(true);
  };

  async function renderSlice(
    logicalPage: number,
    requestedW: number,
  ): Promise<HTMLCanvasElement | null> {
    if (disposed || logicalPage < 1 || logicalPage > logicalPageCount) return null;

    const ref: PageSliceRef = sliceMap
      ? sliceMap[logicalPage - 1]
      : { pdfPage: logicalPage, half: 'full' };

    const targetW = Math.max(320, Math.min(maxRenderWidth, Math.round(requestedW)));
    const bleedMm = source.bleedMm;
    const key = `${ref.pdfPage}:${ref.half}:${targetW}:${bleedMm}`;

    const pending = inflight.get(key);
    if (pending) return pending;

    const job = (async (): Promise<HTMLCanvasElement | null> => {
      const acquired = await acquireSlot();
      if (!acquired) {
        inflight.delete(key);
        return null;
      }
      try {
        if (disposed) return null;
        const page = await pdfDoc.getPage(ref.pdfPage);
        if (disposed) {
          page.cleanup();
          return null;
        }

        const vp1 = page.getViewport({ scale: 1 });
        const bleedPt = bleedMm * MM_TO_PT;
        const fullTrimWpt = Math.max(10, vp1.width - bleedPt * 2);
        const fullTrimHpt = Math.max(10, vp1.height - bleedPt * 2);

        const sliceWpt = ref.half === 'full' ? fullTrimWpt : fullTrimWpt / 2;
        const offsetXpt = ref.half === 'right' ? bleedPt + fullTrimWpt / 2 : bleedPt;
        const offsetYpt = bleedPt;

        const scale = targetW / sliceWpt;
        const outW = Math.max(1, Math.round(sliceWpt * scale));
        const outH = Math.max(1, Math.round(fullTrimHpt * scale));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = paperBg;
          ctx.fillRect(0, 0, outW, outH);
        }

        const viewport = page.getViewport({ scale });
        const needsShift = offsetXpt !== 0 || offsetYpt !== 0;
        const renderTask = page.render({
          canvas,
          viewport,
          background: paperBg,
          transform: needsShift ? [1, 0, 0, 1, -offsetXpt * scale, -offsetYpt * scale] : undefined,
        });

        await renderTask.promise;
        page.cleanup();
        return disposed ? null : canvas;
      } catch (err) {
        if (!disposed) {
          options.onError?.(ref.pdfPage, err);
        }
        return null;
      } finally {
        releaseSlot();
        inflight.delete(key);
      }
    })();

    inflight.set(key, job);
    return job;
  }

  const source: PdfBookSource = {
    pageCount: logicalPageCount,
    pdfPageCount,
    widthMm: initialTrim.widthMm,
    heightMm: initialTrim.heightMm,
    rawWidthMm,
    rawHeightMm,
    bleedMm: initialTrim.bleedMm,
    layout: detectedLayout,
    title: docTitle,
    author: docAuthor,
    label: labelFromInput(input),
    setBleedMm(mm: number) {
      const next = computeTrim(mm);
      source.bleedMm = next.bleedMm;
      source.widthMm = next.widthMm;
      source.heightMm = next.heightMm;
      return { widthMm: next.widthMm, heightMm: next.heightMm };
    },
    renderPage: (page, width) => renderSlice(page, width),
    async dispose() {
      if (disposed) return;
      disposed = true;
      transportAborted = true;
      for (const ac of activeAbortControllers) ac.abort();
      activeAbortControllers.clear();
      while (waitQueue.length > 0) {
        waitQueue.shift()?.(false);
      }
      inflight.clear();
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore teardown races if worker already exited.
      }
    },
  };

  return source;
}
