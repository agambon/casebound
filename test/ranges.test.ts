import { describe, expect, it } from 'vitest';
import {
  createRangeResolver,
  formatPageRanges,
  hasFullPageSource,
  parsePageRanges,
} from '../src/lib/ranges';

describe('page range utilities', () => {
  it('parses, clamps, sorts, and merges overlapping or adjacent ranges', () => {
    const parsed = parsePageRanges('46-47, 1-3, 4 to 6, 999, 12-10', 100);
    expect(parsed).toEqual([
      { start: 1, end: 6 },
      { start: 10, end: 12 },
      { start: 46, end: 47 },
      { start: 100, end: 100 },
    ]);
    expect(formatPageRanges(parsed)).toBe('1-6, 10-12, 46-47, 100');
  });

  it('detects whether a page configuration supplies full-book content', () => {
    expect(hasFullPageSource({ mode: 'full', pageUrlTemplate: 'p{page:3}.webp' }, 100)).toBe(true);
    expect(hasFullPageSource({ mode: 'full', renderPage: () => null }, 100)).toBe(true);
    expect(hasFullPageSource({ mode: 'ranges', pageUrls: { 1: 'a.webp', 2: 'b.webp' } }, 100)).toBe(
      false,
    );
    expect(
      hasFullPageSource(
        { mode: 'full', pageUrls: { 1: '1.webp', 2: '2.webp', 3: '3.webp', 4: '4.webp' } },
        4,
      ),
    ).toBe(true);
  });
});

describe('createRangeResolver', () => {
  it('preserves full page count while reporting omitted gap bounds and nearest readable neighbors', () => {
    const resolver = createRangeResolver(
      {
        mode: 'ranges',
        ranges: [
          { start: 6, end: 7, label: 'Opening spread' },
          { start: 46, end: 47, label: 'Midpoint spread' },
        ],
      },
      100,
    );

    expect(resolver.pageCount).toBe(100);
    expect(resolver.getReadablePageCount()).toBe(4);
    expect(resolver.getFirstSpread().leftPage).toBe(6);

    const gapSpread = resolver.getSpread(20);
    expect(gapSpread.isReadable).toBe(false);
    expect(gapSpread.gap).toEqual({
      start: 8,
      end: 45,
      omittedCount: 38,
      prevReadablePage: 6,
      prevLabel: 'Opening spread',
      nextReadablePage: 46,
      nextLabel: 'Midpoint spread',
    });
  });

  it('skips directly between readable spreads when skipOmitted is enabled', () => {
    const resolver = createRangeResolver(
      {
        mode: 'ranges',
        ranges: [
          { start: 6, end: 7 },
          { start: 46, end: 47 },
        ],
      },
      100,
    );

    const first = resolver.getSpread(6);
    const next = resolver.getNextSpread(first.leftPage, true);
    expect(next?.leftPage).toBe(46);
    expect(next?.rightPage).toBe(47);

    const back = resolver.getPrevSpread(next!.leftPage, true);
    expect(back?.leftPage).toBe(6);
    expect(resolver.getNextSpread(next!.leftPage, true)).toBeNull();
  });

  it('steps through every spread sequentially in full mode', () => {
    const resolver = createRangeResolver({ mode: 'full' }, 10);
    const s1 = resolver.getSpread(1);
    expect(s1.leftPage).toBe(0);
    expect(s1.rightPage).toBe(1);

    const s2 = resolver.getNextSpread(s1.leftPage, false);
    expect(s2?.leftPage).toBe(2);
    expect(s2?.rightPage).toBe(3);

    const end = resolver.getSpread(10);
    expect(end.leftPage).toBe(10);
    expect(end.rightPage).toBe(0);
    expect(resolver.getNextSpread(end.leftPage, false)).toBeNull();
  });
});
