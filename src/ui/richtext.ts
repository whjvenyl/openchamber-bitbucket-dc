// PR descriptions and comments are Markdown from Bitbucket. Render the common
// Markdown constructs to DOM, keep raw HTML off, and handle images through the
// same-origin service or declared origins.

import MarkdownIt from 'markdown-it';
import { box, clear, el } from './dom.ts';

type ImageSize = { width?: number; height?: number };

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

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

markdown.use((instance) => {
  instance.core.ruler.push('bb_image_size', (state) => {
    for (const block of state.tokens) {
      if (block.type !== 'inline' || !block.children) continue;
      const children = block.children;
      for (let index = 0; index < children.length; index += 1) {
        const token = children[index];
        if (!token || token.type !== 'image') continue;
        const next = children[index + 1];
        if (!next || next.type !== 'text') continue;
        const match = /^\{([^}]*)\}/.exec(next.content);
        if (!match) continue;
        const size = parseSize(match[1]);
        if (!size.width && !size.height) continue;
        const meta = (token.meta ?? {}) as { bbSize?: ImageSize };
        token.meta = { ...meta, bbSize: size };
        next.content = next.content.slice(match[0].length);
      }
    }
  });
  const original = instance.renderer.rules.image;
  instance.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const size = token?.meta ? (token.meta as { bbSize?: ImageSize }).bbSize : undefined;
    if (token && size) {
      const declarations: string[] = [];
      if (size.width) declarations.push(`width:${size.width}px`);
      if (size.height) declarations.push(`height:${size.height}px`);
      if (declarations.length > 0) {
        const existing = token.attrGet('style');
        token.attrSet('style', `${existing ? `${existing};` : ''}${declarations.join(';')}`);
        token.attrJoin('class', 'bb-image-inline');
      }
    }
    if (original) return original(tokens, index, options, env, self);
    return token ? self.renderToken(tokens, index, options) : '';
  };
});

export const renderMarkdown = (text: string) => markdown.render(text);

const EMOJI: Record<string, string> = {
  exclamation: '❗',
  warning: '⚠️',
  calendar: '📅',
  traffic_light: '🚦',
  recycle: '♻️',
  ghost: '👻',
  construction_worker: '👷',
  white_check_mark: '✅',
  x: '❌',
  heavy_check_mark: '✔️',
  memo: '📝',
  rocket: '🚀',
  bug: '🐛',
  sparkles: '✨',
  fire: '🔥',
  information_source: 'ℹ️',
  bulb: '💡',
  lock: '🔒',
  tada: '🎉',
  arrow_right: '➡️',
  arrow_left: '⬅️',
  question: '❓',
  no_entry: '⛔',
  new: '🆕',
  package: '📦',
  wrench: '🔧',
  art: '🎨',
  zap: '⚡',
  boom: '💥',
  thumbsup: '👍',
  thumbsdown: '👎',
  construction: '🚧',
};

const EMOJI_PATTERN = /:([a-z0-9_+-]+):/g;

export const resolveUrl = (raw: string, baseUrl?: string) => {
  try {
    const url = new URL(raw, baseUrl);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch {
    // not a usable URL
  }
  return undefined;
};

const replaceEmoji = (root: HTMLElement) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    if (node.parentElement?.closest('code, pre')) continue;
    const value = node.nodeValue ?? '';
    const next = value.replace(EMOJI_PATTERN, (match, name: string) => EMOJI[name.toLowerCase()] ?? match);
    if (next !== value) node.nodeValue = next;
  }
};

const prepareLinks = (root: HTMLElement, baseUrl?: string) => {
  for (const link of Array.from(root.querySelectorAll('a'))) {
    const href = resolveUrl(link.getAttribute('href') ?? '', baseUrl);
    if (!href) {
      const parent = link.parentNode;
      if (parent) {
        while (link.firstChild) parent.insertBefore(link.firstChild, link);
        link.remove();
      }
      continue;
    }
    link.href = href;
    link.rel = 'noopener noreferrer';
    link.target = '_blank';
    link.dataset.bbLink = 'true';
  }
};

const hydrateImages = (root: HTMLElement, loadImage: (url: string) => Promise<string>, baseUrl?: string) => {
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const raw = img.getAttribute('src') ?? '';
    const source = resolveUrl(raw, baseUrl) ?? (raw.startsWith('data:image/') ? raw : undefined);
    if (!source) {
      img.replaceWith(document.createTextNode(img.getAttribute('alt') ?? ''));
      continue;
    }
    img.removeAttribute('src');
    img.hidden = true;
    img.loading = 'eager';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    const alt = img.getAttribute('alt') ?? '';
    const insideLink = img.closest('a') !== null;
    const fallback = insideLink
      ? el('span', 'bb-image-fallback', alt || source)
      : (() => {
          const link = el('a', 'bb-image-fallback', alt || source);
          link.href = source;
          link.rel = 'noopener noreferrer';
          link.target = '_blank';
          link.dataset.bbLink = 'true';
          return link;
        })();
    fallback.hidden = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fail = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (!img.isConnected) return;
      img.remove();
      fallback.hidden = false;
    };
    img.addEventListener(
      'load',
      () => {
        if (timer !== undefined) clearTimeout(timer);
        if (img.isConnected) img.hidden = false;
      },
      { once: true },
    );
    img.addEventListener('error', fail, { once: true });
    img.after(fallback);
    timer = setTimeout(fail, 12_000);
    void Promise.resolve()
      .then(() => loadImage(source))
      .then((resolved) => {
        if (img.isConnected) img.src = resolved;
      })
      .catch(fail);
  }
};

const wrapTables = (root: HTMLElement) => {
  for (const table of Array.from(root.querySelectorAll('table'))) {
    const wrapper = el('div', 'bb-table-wrap');
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
};

export type RichTextOptions = {
  text: string;
  onOpenUrl: (url: string) => void;
  loadImage: (url: string) => Promise<string>;
  baseUrl?: string;
};

export const mountRichText = (parent: HTMLElement, options: RichTextOptions) => {
  const node = box(parent, 'bb-richtext');
  let current = options;
  let generation = 0;

  const onClick = (event: MouseEvent) => {
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!(anchor instanceof HTMLAnchorElement) || anchor.dataset.bbLink !== 'true') return;
    event.preventDefault();
    current.onOpenUrl(anchor.href);
  };

  const paint = () => {
    const mine = ++generation;
    clear(node);
    node.innerHTML = renderMarkdown(current.text);
    wrapTables(node);
    replaceEmoji(node);
    prepareLinks(node, current.baseUrl);
    hydrateImages(node, current.loadImage, current.baseUrl);
    if (mine !== generation) return;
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
