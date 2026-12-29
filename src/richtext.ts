// PR descriptions and comments are Markdown-ish text from Bitbucket. The
// sandboxed page loads only images from declared origins or data URLs;
// Bitbucket-hosted images need the access token, so those go through the
// service as data URLs. Links still open through the host.

import { box, clear, el } from './dom.ts';

type ImageSize = { width?: number; height?: number };

type Token =
  | { kind: 'text'; text: string }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'image'; alt: string; src: string; size: ImageSize };

const TOKEN = /(!?)\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)(?:\{([^}]*)\})?/g;

const parseSize = (raw?: string): ImageSize => {
  if (!raw) return {};
  const size: ImageSize = {};
  for (const part of raw.split(/[,\s]+/)) {
    const [key, value] = part.split('=');
    if (!key || !value) continue;
    const number = Number.parseInt(value, 10);
    if (!Number.isFinite(number) || number <= 0 || number > 2000) continue;
    if (key === 'width') size.width = number;
    if (key === 'height') size.height = number;
  }
  return size;
};

const parse = (text: string): Token[] => {
  const tokens: Token[] = [];
  let last = 0;
  TOKEN.lastIndex = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ kind: 'text', text: text.slice(last, index) });
    const marker = match[1] ?? '';
    const label = (match[2] ?? '').trim();
    const href = match[3] ?? '';
    const size = parseSize(match[4]);
    if (marker === '!') tokens.push({ kind: 'image', alt: label, src: href, size });
    else tokens.push({ kind: 'link', label: label || href, href });
    last = index + match[0].length;
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) });
  return tokens;
};

const makeLink = (label: string, href: string, className?: string) => {
  const link = el('a', className, label);
  link.href = href;
  link.rel = 'noopener noreferrer';
  link.target = '_blank';
  link.dataset.bbLink = 'true';
  return link;
};

export type RichTextOptions = {
  text: string;
  onOpenUrl: (url: string) => void;
  loadImage: (url: string) => Promise<string>;
};

export const mountRichText = (parent: HTMLElement, options: RichTextOptions) => {
  const node = box(parent, 'bb-richtext');
  let current = options;
  let generation = 0;

  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLAnchorElement) || target.dataset.bbLink !== 'true') return;
    event.preventDefault();
    current.onOpenUrl(target.href);
  };

  const paint = () => {
    const mine = ++generation;
    clear(node);
    for (const token of parse(current.text)) {
      if (token.kind === 'text') {
        node.append(document.createTextNode(token.text));
        continue;
      }
      if (token.kind === 'link') {
        node.append(makeLink(token.label, token.href));
        continue;
      }
      const image = el('img');
      image.alt = token.alt;
      image.loading = 'eager';
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.hidden = true;
      if (token.size.width) image.style.width = `${token.size.width}px`;
      if (token.size.height) image.style.height = `${token.size.height}px`;
      if (token.size.width || token.size.height) image.classList.add('bb-image-inline');
      const fallback = makeLink(token.alt || token.src, token.src, 'bb-image-fallback');
      fallback.hidden = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fail = () => {
        if (timer !== undefined) clearTimeout(timer);
        if (mine !== generation) return;
        image.remove();
        fallback.hidden = false;
      };
      image.addEventListener(
        'load',
        () => {
          if (timer !== undefined) clearTimeout(timer);
          if (mine === generation) image.hidden = false;
        },
        { once: true },
      );
      image.addEventListener('error', fail, { once: true });
      node.append(image, fallback);
      timer = setTimeout(fail, 8_000);
      void Promise.resolve()
        .then(() => current.loadImage(token.src))
        .then((source) => {
          if (mine !== generation) return;
          image.src = source;
        })
        .catch(fail);
    }
  };

  node.addEventListener('click', onClick);
  paint();

  return {
    update: (next: Partial<RichTextOptions>) => {
      current = { ...current, ...next };
      paint();
    },
    dispose: () => {
      generation += 1;
      node.removeEventListener('click', onClick);
      node.remove();
    },
  };
};
