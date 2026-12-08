import type { BookConfig, ThemeMode } from '../lib';
import type { PdfBookSource } from '../lib/pdf-source';
import type { PresetId } from './presets';

export function toPortableUrl(url?: string): string | undefined {
  if (!url) return url;
  const origin = window.location.origin;
  if (origin && url.startsWith(origin + '/')) {
    return '.' + url.slice(origin.length);
  }
  return url;
}

export function portableCover(cover: BookConfig['cover']): BookConfig['cover'] {
  return {
    ...cover,
    front: toPortableUrl(cover.front),
    spine: toPortableUrl(cover.spine),
    back: toPortableUrl(cover.back),
  };
}

export function buildHtmlSnippet(
  config: BookConfig,
  presetId: PresetId,
  stageTheme: ThemeMode,
): string {
  const p = config.print;
  const c = portableCover(config.cover);
  const attrs: string[] = [];
  if (presetId === 'specimen-full') {
    attrs.push('src="/books/treasure-island/manifest.json"');
  } else {
    attrs.push(`title="${config.title.replace(/"/g, '&quot;')}"`);
    if (config.author) attrs.push(`author="${config.author.replace(/"/g, '&quot;')}"`);
    if (c.front) attrs.push(`front="${c.front}"`);
    attrs.push(`pages="${p.pageCount}"`);
    attrs.push(`width-mm="${Math.round(p.widthMm)}"`);
    attrs.push(`height-mm="${Math.round(p.heightMm)}"`);
  }
  if (p.binding) attrs.push(`binding="${p.binding}"`);
  if (p.spineShape) attrs.push(`spine-shape="${p.spineShape}"`);
  if (p.paper) attrs.push(`paper="${p.paper}"`);
  if (c.finish) attrs.push(`finish="${c.finish}"`);
  if (config.pages.mode === 'ranges') {
    attrs.push('mode="ranges"');
    if (config.pages.redactedStyle) {
      attrs.push(`redacted-style="${config.pages.redactedStyle}"`);
    }
  }
  if (stageTheme === 'dark') attrs.push('theme="dark"');

  return `<script type="module" src="https://esm.sh/casebound@0.1.0/element?deps=three@0.187.0"></script>\n<casebound-book\n  ${attrs.join('\n  ')}\n></casebound-book>`;
}

export function buildJsSnippet(
  config: BookConfig,
  presetId: PresetId,
  stageTheme: ThemeMode,
): string {
  if (presetId === 'specimen-full') {
    const overrides = {
      print: {
        binding: config.print.binding,
        spineShape: config.print.spineShape,
        paper: config.print.paper,
      },
      cover: { finish: config.cover.finish },
      mode: config.pages.mode,
      ...(config.pages.mode === 'ranges' ? { redactedStyle: config.pages.redactedStyle } : {}),
      ...(stageTheme === 'dark' ? { theme: { mode: 'dark' as const } } : {}),
    };
    return `import { createBook, loadBookManifest } from 'casebound';\n\nconst { config } = await loadBookManifest('/books/treasure-island/manifest.json', ${JSON.stringify(overrides, null, 2)});\n\nconst book = createBook(document.getElementById('book'), config);`;
  }

  const serializable = {
    title: config.title,
    author: config.author,
    print: config.print,
    cover: portableCover(config.cover),
    pages: {
      mode: config.pages.mode,
      ranges: config.pages.ranges,
      redactedStyle: config.pages.redactedStyle,
      foreEdgeMarkers: config.pages.foreEdgeMarkers,
    },
    ...(stageTheme === 'dark' ? { theme: { mode: 'dark' as const } } : {}),
  };
  return `import { createBook } from 'casebound';\n\nconst book = createBook(document.getElementById('book'), ${JSON.stringify(serializable, null, 2)});`;
}

export function buildJsonSnippet(config: BookConfig, activePdf: PdfBookSource | null): string {
  const serializable = {
    ...config,
    cover: portableCover(config.cover),
    pages: {
      ...config.pages,
      pageUrlTemplate:
        typeof config.pages.pageUrlTemplate === 'string'
          ? toPortableUrl(config.pages.pageUrlTemplate)
          : undefined,
      hiResPageUrlTemplate:
        typeof config.pages.hiResPageUrlTemplate === 'string'
          ? toPortableUrl(config.pages.hiResPageUrlTemplate)
          : undefined,
      renderPage: undefined,
      pdfSource: activePdf ? activePdf.label : undefined,
      bleedMm: activePdf ? activePdf.bleedMm : undefined,
    },
  };
  return JSON.stringify(serializable, null, 2);
}

export async function copyWithFeedback(
  btn: HTMLButtonElement,
  text: string,
  promptLabel: string,
): Promise<void> {
  const prev = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
    setTimeout(() => {
      btn.textContent = prev || 'Copy';
    }, 1600);
  } catch {
    window.prompt(promptLabel, text);
  }
}
