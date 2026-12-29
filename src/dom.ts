// Small DOM helpers and the page's own styles. Controls come from the SDK kit;
// this only lays them out and draws text, diff and comment blocks in host colours.

import { t } from './i18n/index.ts';

const STYLE = `
:root { color-scheme: light dark; }
html, body { margin: 0; background: var(--oc-bg); color: var(--oc-fg); font-family: var(--oc-font); font-size: 13px; }
* { box-sizing: border-box; }
.bb-stack { display: flex; flex-direction: column; gap: 8px; }
.bb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bb-action-group { display: inline-flex; align-items: center; gap: 4px; }
.bb-build-copy { display: inline-flex; opacity: 0; transition: opacity .12s ease; }
.bb-build-row:hover .bb-build-copy, .bb-build-row:focus-within .bb-build-copy { opacity: 1; }
@media (hover: none) { .bb-build-copy { opacity: 1; } }
.bb-back-arrow { display: inline-flex; inline-size: 1.2em; block-size: 1.05em; margin-inline-end: .35em; vertical-align: middle; transform: translateY(-0.1em); }
.bb-back-arrow svg { display: block; inline-size: 100%; block-size: 100%; }
.bb-grow { flex: 1 1 auto; min-width: 0; }
.bb-muted { color: var(--oc-muted); }
.bb-small { font-size: 12px; }
.bb-title { font-weight: 600; cursor: pointer; overflow-wrap: anywhere; }
.bb-title:hover { text-decoration: underline; }
.bb-ext { flex: none; border: 0; padding: 0; background: none; color: var(--oc-muted); cursor: pointer; font: inherit; font-size: 11px; line-height: 1; }
.bb-ext:hover { color: var(--oc-primary-text); }
.bb-ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bb-meta { display: flex; flex-wrap: wrap; column-gap: 8px; row-gap: 0; }
.bb-h { font-weight: 600; margin: 4px 0 0; }
.bb-mono { font-family: var(--oc-mono); direction: ltr; unicode-bidi: isolate; }
.bb-card { background: var(--oc-muted-surface); border-radius: var(--oc-radius); padding: 8px 10px; }
.bb-pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.bb-diff { direction: ltr; text-align: left; font-family: var(--oc-mono); font-size: 12px; line-height: 1.45; background: var(--oc-muted-surface); border-radius: var(--oc-radius); overflow-x: auto; padding: 6px 0; }
.bb-diff div { white-space: pre; padding: 0 10px; min-height: 1.45em; }
.bb-diff .add { background: color-mix(in srgb, var(--oc-success) 16%, transparent); }
.bb-diff .del { background: color-mix(in srgb, var(--oc-error) 16%, transparent); }
.bb-diff .hunk { color: var(--oc-info-text); }
.bb-diff .target { outline: 1px solid var(--oc-primary); background: color-mix(in srgb, var(--oc-primary) 16%, transparent); }
.bb-diff .line { position: relative; display: flex; align-items: baseline; white-space: pre; padding: 0 10px; }
.bb-diff .ln { flex: 0 0 3.2em; text-align: right; padding-right: 8px; color: var(--oc-muted); user-select: none; font-size: 11px; }
.bb-diff .sign { flex: 0 0 1.1em; text-align: center; user-select: none; }
.bb-diff .code { flex: 1 1 auto; min-width: 0; }
.bb-diff .line.bb-line { cursor: pointer; }
.bb-diff .line.bb-line:hover { background: var(--oc-subtle); }
.bb-diff .line.composing { outline: 1px solid var(--oc-primary); background: color-mix(in srgb, var(--oc-primary) 16%, transparent); }
.bb-diff .line.has-comments { box-shadow: inset 2px 0 var(--oc-info); }
.bb-diff .bb-line-marker { position: sticky; inset-inline-end: 0; z-index: 1; flex: none; align-self: center; min-width: 17px; height: 16px; margin-left: 8px; padding: 0 4px; border: 1px solid color-mix(in srgb, var(--oc-info) 38%, transparent); border-radius: 8px; background: var(--oc-bg); color: var(--oc-info-text); font-family: var(--oc-font); font-size: 10px; font-weight: 600; line-height: 16px; text-align: center; cursor: pointer; }
.bb-diff .bb-line-marker:hover { background: var(--oc-info); border-color: var(--oc-info); color: var(--oc-bg); }
.bb-diff .bb-inline-composer, .bb-diff .bb-inline-thread { font-family: var(--oc-font); font-size: 13px; white-space: normal; padding: 8px 10px; background: var(--oc-bg); border-top: 1px solid var(--oc-border); border-bottom: 1px solid var(--oc-border); }
.bb-diff .bb-inline-composer * { white-space: normal; }
.bb-diff .bb-inline-composer div, .bb-diff .bb-inline-thread div { padding: 0; min-height: 0; }
.bb-diff .bb-inline-thread div { white-space: normal; }
.bb-diff .bb-inline-thread .oc-sdk-text { white-space: pre-wrap; }
.bb-diff .bb-inline-composer .bb-card, .bb-diff .bb-inline-thread .bb-card { padding: 8px 10px; }
.bb-thread + .bb-thread { margin-top: 6px; border-top: 1px solid var(--oc-border); }
.bb-thread-reply { margin-top: 4px; margin-left: 12px; padding-left: 8px; border-left: 2px solid var(--oc-border); }
.bb-diff .bb-inline-thread .bb-thread + .bb-thread { padding-top: 6px; }
.bb-diff .bb-inline-thread .bb-thread-reply { padding-left: 8px; }
.bb-diff .bb-inline-thread .bb-thread-reply .bb-thread-reply { padding-left: 8px; margin-left: 8px; }
.bb-thread-reply-box { margin-top: 6px; }
.bb-snippet { margin: 2px 0 4px; }
.bb-diff .file { font-weight: 600; color: var(--oc-fg); background: var(--oc-subtle); margin-top: 6px; padding-top: 2px; padding-bottom: 2px; }
.bb-tree { max-height: 36vh; overflow: auto; overscroll-behavior: contain; scroll-padding: 4px; scrollbar-width: thin; background: var(--oc-muted-surface); border-radius: var(--oc-radius); padding: 4px 6px; }
.bb-tree-head { padding: 0 2px; }
.bb-tree details { margin: 0; }
.bb-tree summary { list-style: none; }
.bb-tree summary::-webkit-details-marker { display: none; }
.bb-tree-row { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; padding: 2px 6px; border: 0; border-radius: 4px; background: none; color: inherit; font-family: inherit; font-size: 12px; line-height: 1.3; text-align: start; cursor: pointer; }
.bb-tree-row:hover { background: var(--oc-subtle); }
.bb-tree-row:focus-visible { outline: 2px solid var(--oc-primary); outline-offset: -1px; }
.bb-tree-dir-row { color: var(--oc-muted); }
.bb-chevron { flex: none; width: 0; height: 0; margin: 0 3px 0 1px; border-left: 4px solid currentColor; border-top: 3.5px solid transparent; border-bottom: 3.5px solid transparent; transition: transform .12s ease; }
.bb-tree-dir[open] > summary .bb-chevron { transform: rotate(90deg); }
.bb-tree-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bb-tree-count { flex: none; color: var(--oc-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.bb-tree-mark { flex: none; width: 11px; text-align: center; font-size: 10px; font-weight: 600; line-height: 1; }
.bb-tree-stats { flex: none; display: flex; gap: 4px; font-size: 11px; font-variant-numeric: tabular-nums; }
.bb-tree-comments { flex: none; min-width: 16px; padding: 0 4px; border-radius: 8px; background: color-mix(in srgb, var(--oc-info) 18%, transparent); color: var(--oc-info-text); font-size: 10px; font-weight: 600; line-height: 16px; text-align: center; }
.bb-tree-add { color: var(--oc-success-text); }
.bb-tree-del { color: var(--oc-error-text); }
.bb-tree-file.selected { background: var(--oc-subtle); box-shadow: inset 2px 0 var(--oc-primary); }
.bb-tree-file.selected .bb-tree-name { color: var(--oc-fg); }
.bb-comment { border-left: 2px solid var(--oc-border); padding: 2px 0 2px 10px; }
.bb-comment.reply { margin-left: 16px; }
.bb-link { color: var(--oc-primary-text); cursor: pointer; }
.bb-link:hover { text-decoration: underline; }
.bb-richtext { overflow-wrap: anywhere; }
.bb-richtext > :first-child { margin-top: 0; }
.bb-richtext > :last-child { margin-bottom: 0; }
.bb-richtext p { margin: 0 0 8px; }
.bb-richtext h1, .bb-richtext h2, .bb-richtext h3, .bb-richtext h4, .bb-richtext h5, .bb-richtext h6 { font-weight: 600; line-height: 1.3; margin: 12px 0 6px; }
.bb-richtext h1 { font-size: 18px; }
.bb-richtext h2 { font-size: 16px; }
.bb-richtext h3 { font-size: 14px; }
.bb-richtext h4, .bb-richtext h5, .bb-richtext h6 { font-size: 13px; }
.bb-richtext ul, .bb-richtext ol { margin: 6px 0; padding-left: 20px; }
.bb-richtext li { margin: 2px 0; }
.bb-richtext blockquote { margin: 8px 0; padding: 2px 0 2px 10px; border-left: 3px solid var(--oc-border); color: var(--oc-muted); }
.bb-richtext blockquote p:last-child { margin-bottom: 0; }
.bb-richtext code { font-family: var(--oc-mono); font-size: 12px; background: var(--oc-muted-surface); border-radius: 4px; padding: 1px 4px; }
.bb-richtext pre { margin: 8px 0; padding: 8px 10px; background: var(--oc-muted-surface); border-radius: var(--oc-radius); overflow-x: auto; }
.bb-richtext pre code { background: none; padding: 0; white-space: pre; }
.bb-richtext hr { border: 0; border-top: 1px solid var(--oc-border); margin: 12px 0; }
.bb-richtext .bb-table-wrap { margin: 8px 0; overflow-x: auto; }
.bb-richtext table { border-collapse: collapse; width: max-content; min-width: 100%; font-size: 12px; }
.bb-richtext th, .bb-richtext td { border: 1px solid var(--oc-border); padding: 4px 6px; text-align: left; vertical-align: top; }
.bb-richtext th { background: var(--oc-muted-surface); font-weight: 600; }
.bb-richtext a { color: var(--oc-primary-text); text-decoration: underline; text-underline-offset: 2px; }
.bb-richtext img { display: block; max-width: 100%; margin: 8px 0; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--oc-border) 60%, transparent); }
.bb-richtext img.bb-image-inline { display: inline-block; margin: 0 2px; vertical-align: middle; border: 0; border-radius: 0; }
.bb-richtext .bb-image-fallback { color: var(--oc-muted); text-decoration: none; }
.bb-click { cursor: pointer; border-radius: 4px; padding: 1px 4px; margin: 0 -4px; }
.bb-click:hover { background: var(--oc-subtle); }
.bb-chips { display: flex; flex-wrap: wrap; gap: 4px; }
[hidden] { display: none !important; }
`;

export const installStyle = () => {
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
};

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export const box = (parent: HTMLElement, className?: string) => parent.appendChild(el('div', className));

export const clear = (node: HTMLElement) => {
  node.replaceChildren();
  return node;
};

const DIFF_LINES_MAX = 4000;

/** Draws a unified diff, colouring files, hunks, additions and deletions. */
export const renderDiff = (parent: HTMLElement, diff: string) => {
  const node = box(parent, 'bb-diff');
  const lines = diff.split('\n');
  for (const line of lines.slice(0, DIFF_LINES_MAX)) {
    if (line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) continue;
    const row = el('div');
    if (line.startsWith('diff --git')) {
      row.className = 'file';
      row.textContent = line.replace(/^diff --git (?:a\/|src:\/\/)(.+?) (?:b\/|dst:\/\/).+$/, '$1');
    } else {
      if (line.startsWith('@@')) row.className = 'hunk';
      else if (line.startsWith('+')) row.className = 'add';
      else if (line.startsWith('-')) row.className = 'del';
      row.textContent = line;
    }
    node.append(row);
  }
  if (lines.length > DIFF_LINES_MAX) {
    node.append(el('div', 'hunk', `… ${t('diffMore', { count: lines.length - DIFF_LINES_MAX })}`));
  }
  return node;
};
