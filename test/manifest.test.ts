import { describe, expect, it } from 'vitest';
import { resolveManifestToConfig, type BookManifest } from '../src/lib/manifest';

const SAMPLE_MANIFEST: BookManifest = {
  version: 1,
  id: 'atlas-specimen',
  title: 'Atlas Specimen',
  author: 'Natural History Press',
  print: {
    widthMm: 180,
    heightMm: 240,
    pageCount: 24,
    binding: 'casebound',
    paper: 'coated-130',
  },
  cover: {
    front: 'cover-front.webp',
    spine: 'cover-spine.webp',
    back: 'cover-back.webp',
    finish: 'cloth',
  },
  pages: {
    mode: 'full',
    pageWidthPx: 820,
    hiResWidthPx: 1440,
    pageUrlTemplate: 'pages/p{page:3}.webp',
    hiResPageUrlTemplate: 'hi/p{page:3}.webp',
  },
};

describe('resolveManifestToConfig', () => {
  it('resolves relative cover paths and preserves zero-padded template placeholders', () => {
    const config = resolveManifestToConfig(
      SAMPLE_MANIFEST,
      'https://cdn.example.com/books/atlas/manifest.json',
    );

    expect(config.cover.front).toBe('https://cdn.example.com/books/atlas/cover-front.webp');
    expect(config.cover.spine).toBe('https://cdn.example.com/books/atlas/cover-spine.webp');
    expect(config.pages.pageUrlTemplate).toBe(
      'https://cdn.example.com/books/atlas/pages/p{page:3}.webp',
    );
    expect(config.pages.hiResPageUrlTemplate).toBe(
      'https://cdn.example.com/books/atlas/hi/p{page:3}.webp',
    );
    expect(config.pages.hiResRenderWidth).toBe(1440);
  });

  it('resolves sparse pageUrls and hiResPageUrls maps against the manifest URL', () => {
    const sparse: BookManifest = {
      ...SAMPLE_MANIFEST,
      pages: {
        mode: 'ranges',
        ranges: [{ start: 6, end: 7 }],
        pageUrls: { '6': 'pages/p006.webp', '7': 'pages/p007.webp' },
        hiResPageUrls: { '6': 'hi/p006.webp', '7': 'https://other.example/p007.webp' },
      },
    };

    const config = resolveManifestToConfig(sparse, 'https://cdn.example.com/demo/manifest.json');
    expect(config.pages.pageUrls?.[6]).toBe('https://cdn.example.com/demo/pages/p006.webp');
    expect(config.pages.hiResPageUrls?.[6]).toBe('https://cdn.example.com/demo/hi/p006.webp');
    expect(config.pages.hiResPageUrls?.[7]).toBe('https://other.example/p007.webp');
  });

  it('applies caller overrides without mutating the source manifest', () => {
    const config = resolveManifestToConfig(
      SAMPLE_MANIFEST,
      'https://cdn.example.com/books/atlas/manifest.json',
      {
        mode: 'ranges',
        print: { binding: 'paperback' },
        theme: { mode: 'dark' },
        ui: { enableLightbox: false },
      },
    );

    expect(config.pages.mode).toBe('ranges');
    expect(config.print.binding).toBe('paperback');
    expect(config.theme?.mode).toBe('dark');
    expect(config.ui?.enableLightbox).toBe(false);
    expect(SAMPLE_MANIFEST.print.binding).toBe('casebound');
  });

  it('rejects unsupported manifest versions and invalid page counts', () => {
    expect(() =>
      resolveManifestToConfig(
        { ...SAMPLE_MANIFEST, version: 2 as unknown as 1 },
        'https://cdn.example.com/manifest.json',
      ),
    ).toThrow(/version/i);

    expect(() =>
      resolveManifestToConfig(
        { ...SAMPLE_MANIFEST, print: { ...SAMPLE_MANIFEST.print, pageCount: 1 } },
        'https://cdn.example.com/manifest.json',
      ),
    ).toThrow(/pageCount/i);

    expect(() =>
      resolveManifestToConfig(
        { ...SAMPLE_MANIFEST, pages: undefined as unknown as BookManifest['pages'] },
        'https://cdn.example.com/manifest.json',
      ),
    ).toThrow(/pages/i);
  });
});
