// Small DOM helpers and the page's own styles. Controls come from the SDK kit;
// this only lays them out in host colours.

const STYLE = `
:root { color-scheme: light dark; }
html, body { margin: 0; background: var(--oc-bg); color: var(--oc-fg); font-family: var(--oc-font); font-size: 13px; }
* { box-sizing: border-box; }
.bb-stack { display: flex; flex-direction: column; gap: 8px; }
.bb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bb-action-group { display: inline-flex; align-items: center; gap: 4px; }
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
.bb-link { color: var(--oc-primary-text); cursor: pointer; }
.bb-link:hover { text-decoration: underline; }
button.bb-link { border: 0; padding: 0; background: none; font: inherit; }
.bb-h { font-weight: 600; margin: 4px 0 0; }
.bb-mono { font-family: var(--oc-mono); direction: ltr; unicode-bidi: isolate; }
.bb-card { background: var(--oc-muted-surface); border-radius: var(--oc-radius); padding: 8px 10px; }
.bb-pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.bb-click { cursor: pointer; border-radius: 4px; padding: 1px 4px; margin: 0 -4px; }
.bb-click:hover { background: var(--oc-subtle); }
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

