// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { CaseboundBookElement, registerCaseboundElement } from '../src/lib/element';

describe('<casebound-book> custom element', () => {
  it('registers the default tag and allows custom tag aliases safely', () => {
    registerCaseboundElement();
    registerCaseboundElement();
    registerCaseboundElement('custom-book-view');

    expect(customElements.get('casebound-book')).toBe(CaseboundBookElement);
    expect(customElements.get('custom-book-view')).toBeDefined();
  });

  it('mounts a standalone cover book from declarative HTML attributes without WebGL', () => {
    registerCaseboundElement();
    const el = document.createElement('casebound-book') as CaseboundBookElement;
    el.setAttribute('title', 'Botanical Notes');
    el.setAttribute('author', 'Field Archive');
    el.setAttribute('pages', '184');
    el.setAttribute('width-mm', '152');
    el.setAttribute('height-mm', '229');
    el.setAttribute('binding', 'paperback');
    el.setAttribute('paper', 'cream-90');
    el.setAttribute('theme', 'dark');
    el.setAttribute('loading', 'lazy');
    el.setAttribute('disable-zoom', '');

    document.body.appendChild(el);

    expect(el.config?.title).toBe('Botanical Notes');
    expect(el.config?.print.pageCount).toBe(184);
    expect(el.config?.print.binding).toBe('paperback');
    expect(el.config?.theme?.mode).toBe('dark');
    expect(el.config?.ui?.lazy).toBe(true);
    expect(el.config?.ui?.enableLightbox).toBe(false);
    expect(el.controller).not.toBeNull();
    expect(el.querySelector('.cb-root')?.getAttribute('data-cb-theme')).toBe('dark');

    el.remove();
    expect(el.controller).toBeNull();
  });

  it('merges declarative attributes over an embedded JSON config script', () => {
    registerCaseboundElement();
    const el = document.createElement('casebound-book') as CaseboundBookElement;
    el.setAttribute('theme', 'dark');
    el.setAttribute('binding', 'layflat');
    el.innerHTML = `<script type="application/json">${JSON.stringify({
      title: 'Inline Config Book',
      print: { widthMm: 200, heightMm: 200, pageCount: 40, binding: 'casebound' },
      cover: { finish: 'matte' },
      pages: { mode: 'ranges', ranges: [] },
    })}</script>`;

    document.body.appendChild(el);

    expect(el.config?.title).toBe('Inline Config Book');
    expect(el.config?.print.binding).toBe('layflat');
    expect(el.config?.theme?.mode).toBe('dark');

    el.remove();
  });

  it('continues dispatching book-state events after attribute updates and supports removing attributes', () => {
    registerCaseboundElement();
    const el = document.createElement('casebound-book') as CaseboundBookElement;
    el.setAttribute('title', 'Dynamic Element Book');
    el.setAttribute('pages', '120');
    el.setAttribute('theme', 'dark');
    el.setAttribute('disable-zoom', '');

    const events: boolean[] = [];
    el.addEventListener('book-state', (e) => {
      events.push((e as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    });

    document.body.appendChild(el);
    expect(el.config?.ui?.enableLightbox).toBe(false);

    // Update attribute, then open and verify book-state still fires.
    el.setAttribute('theme', 'light');
    el.removeAttribute('disable-zoom');
    expect(el.config?.theme?.mode).toBe('light');
    expect(el.config?.ui?.enableLightbox).toBeUndefined();

    const countBeforeOpen = events.length;
    el.controller?.open();
    expect(events.length).toBeGreaterThan(countBeforeOpen);
    expect(events[events.length - 1]).toBe(true);

    el.remove();
  });

  it('preserves a config property assigned before element connection or upgrade', () => {
    registerCaseboundElement();
    const el = document.createElement('casebound-book') as CaseboundBookElement;
    Object.defineProperty(el, 'config', {
      configurable: true,
      writable: true,
      value: {
        title: 'Pre-Upgrade Book',
        print: { widthMm: 160, heightMm: 220, pageCount: 64, binding: 'paperback' },
        cover: { finish: 'matte' },
        pages: { mode: 'ranges', ranges: [] },
      },
    });

    document.body.appendChild(el);
    expect(el.config?.title).toBe('Pre-Upgrade Book');
    expect(el.controller).not.toBeNull();
    el.remove();
  });
});
