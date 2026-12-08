import type { ContentMode, PageRange, PagesConfig, SpreadAsset, SpreadSlot } from './types.js';

export interface NormalizedRange {
  start: number;
  end: number;
  label?: string;
  folio?: string;
}

export interface RangeResolver {
  readonly mode: ContentMode;
  readonly pageCount: number;
  readonly ranges: readonly NormalizedRange[];
  readonly spreadsByLeftPage: ReadonlyMap<number, SpreadAsset>;
  isPageReadable(page: number): boolean;
  /** Align any 1-based page number to the left page of its facing spread (even page: 0, 2, 4, ...). */
  alignLeftPage(page: number): number;
  /** Describe the facing spread containing `page`. */
  getSpread(page: number): SpreadSlot;
  /** First readable spread (or page 1 in full mode). */
  getFirstSpread(): SpreadSlot;
  /** Adjacent spread forward, honoring skipOmitted mode. */
  getNextSpread(currentLeftPage: number, skipOmitted: boolean): SpreadSlot | null;
  /** Adjacent spread backward, honoring skipOmitted mode. */
  getPrevSpread(currentLeftPage: number, skipOmitted: boolean): SpreadSlot | null;
  /** Total count of readable individual pages. */
  getReadablePageCount(): number;
}

function clampPage(page: number, pageCount: number): number {
  return Math.max(1, Math.min(pageCount, Math.round(page)));
}

/**
 * Parses a human-entered page range string (for example `"6-7, 18-23, 46-47, 100"`)
 * into sorted, clamped `PageRange` intervals. Invalid tokens are ignored.
 */
export function parsePageRanges(spec: string, pageCount: number): PageRange[] {
  const safeMax = Math.max(1, Math.round(pageCount));
  const out: PageRange[] = [];
  for (const rawToken of spec.split(/[,;\n]+/)) {
    const token = rawToken.trim();
    if (!token) continue;
    const match = token.match(/^(\d+)\s*(?:(?:-|to)\s*(\d+))?$/i);
    if (!match) continue;
    const a = Number(match[1]);
    const b = match[2] !== undefined ? Number(match[2]) : a;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) continue;
    out.push({
      start: clampPage(Math.min(a, b), safeMax),
      end: clampPage(Math.max(a, b), safeMax),
    });
  }
  return mergeRanges(out, safeMax);
}

/** Formats normalized ranges back to a compact comma-separated string (`"6-7, 18-23"`). */
export function formatPageRanges(ranges: readonly PageRange[]): string {
  return ranges
    .map((r) => (r.start === r.end ? String(r.start) : `${r.start}-${r.end}`))
    .join(', ');
}

/** Returns true when `pages` supplies a full-book provider (PDF/custom renderer or URL template). */
export function hasFullPageSource(pages: PagesConfig, pageCount: number): boolean {
  if (pages.renderPage || pages.pageUrlTemplate) return true;
  if (pageCount <= 0) return false;
  const covered = new Set<number>();
  if (pages.spreads) {
    for (const sp of pages.spreads) {
      if (sp.leftPage >= 1 && sp.leftPage <= pageCount) covered.add(sp.leftPage);
      if (sp.rightPage >= 1 && sp.rightPage <= pageCount) covered.add(sp.rightPage);
    }
  }
  if (pages.pageUrls) {
    for (const key of Object.keys(pages.pageUrls)) {
      const p = Number(key);
      if (Number.isFinite(p) && p >= 1 && p <= pageCount) covered.add(p);
    }
  }
  return covered.size >= pageCount;
}

function mergeRanges(raw: PageRange[], pageCount: number): NormalizedRange[] {
  const cleaned = raw
    .map((r) => ({
      start: clampPage(Math.min(r.start, r.end), pageCount),
      end: clampPage(Math.max(r.start, r.end), pageCount),
      label: r.label,
      folio: r.folio,
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: NormalizedRange[] = [];
  for (const item of cleaned) {
    const prev = merged[merged.length - 1];
    if (prev && item.start <= prev.end + 1 && !item.label && !prev.label) {
      prev.end = Math.max(prev.end, item.end);
    } else if (prev && item.start <= prev.end) {
      prev.end = Math.max(prev.end, item.end);
      if (!prev.label && item.label) prev.label = item.label;
      if (!prev.folio && item.folio) prev.folio = item.folio;
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

function inferRangesFromConfig(config: PagesConfig, pageCount: number): NormalizedRange[] {
  const raw: PageRange[] = [];
  if (config.spreads) {
    for (const sp of config.spreads) {
      raw.push({
        start: sp.leftPage,
        end: sp.rightPage,
        label: sp.title,
        folio: sp.folio,
      });
    }
  }
  if (config.pageUrls) {
    for (const key of Object.keys(config.pageUrls)) {
      const p = Number(key);
      if (Number.isFinite(p) && p >= 1 && p <= pageCount) {
        raw.push({ start: p, end: p });
      }
    }
  }
  return mergeRanges(raw, pageCount);
}

/**
 * Resolves full-book and defined-range visibility while preserving exact 1..pageCount
 * physical positions so the 3D paper half-blocks always reflect the real book thickness.
 */
export function createRangeResolver(config: PagesConfig, pageCount: number): RangeResolver {
  const safeCount = Math.max(2, pageCount % 2 === 0 ? pageCount : pageCount + 1);
  const mode = config.mode;

  const spreadsByLeftPage = new Map<number, SpreadAsset>();
  if (config.spreads) {
    for (const sp of config.spreads) {
      // Standard book spreads pair verso (even) on left, recto (odd) on right.
      // Store under declared leftPage and aligned even leftPage for reliable lookup.
      spreadsByLeftPage.set(sp.leftPage, sp);
    }
  }

  const ranges: NormalizedRange[] =
    mode === 'full'
      ? [{ start: 1, end: safeCount, label: 'Complete book' }]
      : config.ranges && config.ranges.length > 0
        ? mergeRanges(config.ranges, safeCount)
        : inferRangesFromConfig(config, safeCount);

  function isPageReadable(page: number): boolean {
    if (page < 1 || page > safeCount) return false;
    if (mode === 'full') return true;
    for (const r of ranges) {
      if (page >= r.start && page <= r.end) return true;
      if (r.start > page) break;
    }
    return false;
  }

  function findRangeForPage(page: number): NormalizedRange | undefined {
    for (const r of ranges) {
      if (page >= r.start && page <= r.end) return r;
      if (r.start > page) break;
    }
    return undefined;
  }

  function alignLeftPage(page: number): number {
    const p = clampPage(page, safeCount);
    // Match an explicit spread asset even if its leftPage is odd or even.
    for (const sp of spreadsByLeftPage.values()) {
      if (p === sp.leftPage || p === sp.rightPage) return sp.leftPage;
    }
    // Page 1 sits on the right side opposite the front endpaper (leftPage = 0).
    if (p <= 1) return 0;
    // Standard book pairing: even page on left (verso), odd page on right (recto).
    return p % 2 === 0 ? p : p - 1;
  }

  function findGapInfo(leftPage: number, rightPage: number): SpreadSlot['gap'] {
    const probe = Math.max(1, leftPage > 0 ? leftPage : rightPage);
    let prevRange: NormalizedRange | null = null;
    let nextRange: NormalizedRange | null = null;

    for (const r of ranges) {
      if (r.end < probe) {
        prevRange = r;
      } else if (r.start > probe) {
        nextRange = r;
        break;
      }
    }

    const gapStart = prevRange ? prevRange.end + 1 : 1;
    const gapEnd = nextRange ? nextRange.start - 1 : safeCount;
    const omittedCount = Math.max(1, gapEnd - gapStart + 1);

    return {
      start: gapStart,
      end: gapEnd,
      omittedCount,
      prevReadablePage: prevRange ? prevRange.start : null,
      prevLabel: prevRange?.label,
      nextReadablePage: nextRange ? nextRange.start : null,
      nextLabel: nextRange?.label,
    };
  }

  function getSpread(page: number): SpreadSlot {
    const leftPage = page === 0 ? 0 : alignLeftPage(page);
    const asset = spreadsByLeftPage.get(leftPage);
    const rightPage = asset
      ? asset.rightPage
      : leftPage === 0
        ? 1
        : Math.min(safeCount + 1, leftPage + 1);

    const hasValidLeft = leftPage >= 1 && leftPage <= safeCount;
    const hasValidRight = rightPage >= 1 && rightPage <= safeCount;

    const leftReadable = hasValidLeft && isPageReadable(leftPage);
    const rightReadable = hasValidRight && isPageReadable(rightPage);
    const isReadable = leftReadable || rightReadable;

    const midPage = leftPage === 0 ? 1 : hasValidRight ? (leftPage + rightPage) / 2 : leftPage;
    const progress = Math.max(0.015, Math.min(0.985, midPage / safeCount));

    const matchedRange = findRangeForPage(hasValidLeft ? leftPage : rightPage);

    let folio: string;
    if (asset?.folio) {
      folio = asset.folio;
    } else if (matchedRange?.folio && matchedRange.end - matchedRange.start <= 1) {
      folio = matchedRange.folio;
    } else if (leftPage === 0) {
      folio = 'p. 1';
    } else if (!hasValidRight) {
      folio = `p. ${leftPage}`;
    } else {
      folio = `pp. ${leftPage} to ${rightPage}`;
    }

    return {
      leftPage,
      rightPage: hasValidRight ? rightPage : 0,
      leftReadable,
      rightReadable,
      isReadable,
      progress,
      folio,
      title: asset?.title ?? matchedRange?.label,
      section: asset?.section,
      asset,
      gap: isReadable ? undefined : findGapInfo(leftPage, rightPage),
    };
  }

  function getFirstSpread(): SpreadSlot {
    if (mode === 'ranges' && ranges.length > 0) {
      return getSpread(ranges[0].start);
    }
    return getSpread(1);
  }

  function getNextSpread(currentLeftPage: number, skipOmitted: boolean): SpreadSlot | null {
    const cur = getSpread(currentLeftPage);
    const curEnd = cur.rightPage > 0 ? cur.rightPage : cur.leftPage;
    if (curEnd >= safeCount) return null;

    if (mode === 'full') {
      return getSpread(curEnd + 1);
    }

    // If currently inside a readable range, advance to next spread inside it if present.
    const candidate = curEnd + 1;
    if (isPageReadable(candidate) || isPageReadable(candidate + 1)) {
      return getSpread(candidate);
    }

    // Otherwise we are entering (or sitting inside) an omitted gap.
    if (!cur.isReadable) {
      // Currently viewing a redacted interleaf -> jump cleanly to the start of the next readable range.
      if (cur.gap?.nextReadablePage) {
        return getSpread(cur.gap.nextReadablePage);
      }
      return null;
    }

    const nextRange = ranges.find((r) => r.start > curEnd);
    if (skipOmitted) {
      return nextRange ? getSpread(nextRange.start) : null;
    }

    // Show the redacted interleaf sheet representing the gap midpoint so thickness feels honest.
    const gapEnd = nextRange ? nextRange.start - 1 : safeCount;
    const gapMid = Math.floor((candidate + gapEnd) / 2);
    return getSpread(gapMid);
  }

  function getPrevSpread(currentLeftPage: number, skipOmitted: boolean): SpreadSlot | null {
    const cur = getSpread(currentLeftPage);
    const curStart = cur.leftPage > 0 ? cur.leftPage : 1;
    if (curStart <= 1 && cur.leftPage === 0) return null;

    if (mode === 'full') {
      if (curStart <= 2) return getSpread(0);
      return getSpread(curStart - 2);
    }

    const candidate = curStart - 1;
    if (
      candidate >= 1 &&
      (isPageReadable(candidate) || isPageReadable(Math.max(1, candidate - 1)))
    ) {
      return getSpread(candidate);
    }

    if (!cur.isReadable) {
      if (cur.gap?.prevReadablePage) {
        // Land on the last spread of the preceding readable range.
        const prevRange = [...ranges].reverse().find((r) => r.end < curStart);
        return getSpread(prevRange ? prevRange.end : cur.gap.prevReadablePage);
      }
      return null;
    }

    const prevRange = [...ranges].reverse().find((r) => r.end < curStart);
    if (!prevRange) {
      if (skipOmitted || curStart <= 1) return null;
      const gapMid = Math.max(1, Math.floor((1 + candidate) / 2));
      return getSpread(gapMid);
    }

    if (skipOmitted) {
      return getSpread(prevRange.end);
    }

    const gapStart = prevRange.end + 1;
    const gapMid = Math.floor((gapStart + candidate) / 2);
    return getSpread(gapMid);
  }

  function getReadablePageCount(): number {
    if (mode === 'full') return safeCount;
    return ranges.reduce((sum, r) => sum + (r.end - r.start + 1), 0);
  }

  return {
    mode,
    pageCount: safeCount,
    ranges,
    spreadsByLeftPage,
    isPageReadable,
    alignLeftPage,
    getSpread,
    getFirstSpread,
    getNextSpread,
    getPrevSpread,
    getReadablePageCount,
  };
}
