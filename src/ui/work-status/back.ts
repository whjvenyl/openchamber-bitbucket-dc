import { mountButton, type ButtonHandle } from '@openchamber/sdk/ui';
import { el } from '../primitives/dom.ts';

// The back arrow is a drawn chevron, not a glyph in the label: an arrow
// character sits on the font baseline, so it never lines up with the text.
// The translation still decides the direction (← or →).

const ARROW = /^\s*([←→])\s*(.*)$/;

export const mountBackButton = (
  parent: HTMLElement,
  props: { label: string; size?: 'sm' | 'xs'; onClick: () => void },
): ButtonHandle => {
  const match = ARROW.exec(props.label);
  const button = mountButton(parent, {
    label: match?.[2] || props.label,
    variant: 'ghost',
    size: props.size ?? 'sm',
    onClick: props.onClick,
  });
  if (!match) return button;

  const node = parent.lastElementChild;
  const label = node?.firstElementChild;
  if (!(node instanceof HTMLElement) || !(label instanceof HTMLElement)) return button;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '3 3 10 10');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', match[1] === '→' ? 'M3 8h9M8 4l4 4-4 4' : 'M13 8H4M8 4L4 8l4 4');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.7');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);

  const arrow = el('span', 'bb-back-arrow');
  arrow.append(svg);
  label.prepend(arrow);
  return button;
};
