import { mountButton } from '@openchamber/sdk/ui';
import { box, el } from './dom.ts';
import { t } from './i18n/index.ts';

// The PR diff arrives as one unified text from Bitbucket Data Center. Headers say
// `a/path b/path`, Data Center headers say `src://path dst://path`; the tree is
// built from the `diff --git` chunks so each file can be read on its own.

export type DiffFile = {
  path: string;
  oldPath?: string;
  status: 'added' | 'deleted' | 'renamed' | 'binary' | 'modified';
  additions: number;
  deletions: number;
  body: string;
};

const stripPrefix = (value: string) => {
  let path = value.trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  path = path.replace(/^[ab]\//, '').replace(/^(src|dst):\/\//, '');
  return path === '/dev/null' ? '' : path;
};

const headerPath = (header: string, side: 'old' | 'new') => {
  const rest = header.replace(/^diff --git /, '');
  const match = /^(?:"?a\/|src:\/\/)(.+?) (?:"?b\/|dst:\/\/)(.+)$/.exec(rest);
  return side === 'old' ? match?.[1] : match?.[2];
};

export const parseDiff = (diff: string): DiffFile[] => {
  const chunks: string[] = [];
  let current: string[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (current.length > 0) chunks.push(current.join('\n'));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) chunks.push(current.join('\n'));

  const files: DiffFile[] = [];
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const header = lines[0] ?? '';
    const oldRaw = lines.find((line) => line.startsWith('--- '))?.slice(4).trim();
    const newRaw = lines.find((line) => line.startsWith('+++ '))?.slice(4).trim();
    const renameFrom = /^rename from (.+)$/m.exec(chunk)?.[1];
    const renameTo = /^rename to (.+)$/m.exec(chunk)?.[1];

    let oldPath = oldRaw ? stripPrefix(oldRaw) : renameFrom ? stripPrefix(renameFrom) : headerPath(header, 'old') ?? '';
    let path = newRaw ? stripPrefix(newRaw) : renameTo ? stripPrefix(renameTo) : headerPath(header, 'new') ?? '';
    if (renameTo) path = stripPrefix(renameTo);
    if (renameFrom) oldPath = stripPrefix(renameFrom);
    if (!path) path = oldPath;
    if (!oldPath) oldPath = path;
    if (!path) continue;

    const deleted = newRaw === '/dev/null' || /^deleted file mode/m.test(chunk);
    const added = oldRaw === '/dev/null' || /^new file mode/m.test(chunk);
    const renamed = Boolean(renameFrom || renameTo);
    const binary = /^Binary files .* differ$/m.test(chunk) || /^GIT binary patch$/m.test(chunk);
    const status: DiffFile['status'] = added ? 'added' : deleted ? 'deleted' : renamed ? 'renamed' : binary ? 'binary' : 'modified';

    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }

    files.push({
      path,
      ...(renamed && oldPath !== path ? { oldPath } : {}),
      status,
      additions,
      deletions,
      body: chunk,
    });
  }
  return files;
};

export type DiffLine = {
  text: string;
  kind: 'add' | 'del' | 'context' | 'hunk';
  oldLine?: number;
  newLine?: number;
  target?: boolean;
};

export type DiffLineHandler = (file: DiffFile, line: DiffLine, row: HTMLElement) => void;

/** Counts of open inline threads, per line and per file. */
export type DiffMarkerLookup = {
  line: (file: DiffFile, line: DiffLine) => number;
  file: (path: string) => number;
};

export type DiffTreeOptions = {
  onLine?: DiffLineHandler;
  markers?: DiffMarkerLookup;
  onMarker?: DiffLineHandler;
};

const parseLines = (body: string): DiffLine[] => {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  for (const text of body.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      lines.push({ text, kind: 'hunk' });
      continue;
    }
    if (
      text.startsWith('+++') || text.startsWith('---') || text.startsWith('index ') || text.startsWith('diff --git ') ||
      text.startsWith('new file') || text.startsWith('deleted file') || text.startsWith('similarity index') || text.startsWith('rename ')
    ) continue;
    if (text.startsWith('\\')) continue;
    if (text.startsWith('+')) {
      lines.push({ text, kind: 'add', newLine: newNo });
      newNo += 1;
    } else if (text.startsWith('-')) {
      lines.push({ text, kind: 'del', oldLine: oldNo });
      oldNo += 1;
    } else if (text.startsWith(' ')) {
      lines.push({ text, kind: 'context', oldLine: oldNo, newLine: newNo });
      oldNo += 1;
      newNo += 1;
    }
  }
  return lines;
};

/** Parse the diff once, then pull a few code lines around each comment anchor. */
export const createDiffIndex = (diff: string) => {
  const files = new Map<string, DiffLine[]>();
  for (const file of parseDiff(diff)) files.set(file.path, parseLines(file.body));
  return {
    context: (anchor: { path: string; line?: number; lineType?: string; fileType?: string }, radius = 3): DiffLine[] | null => {
      const lines = files.get(anchor.path);
      if (!lines || anchor.line === undefined) return null;
      const preferOld = anchor.lineType === 'REMOVED' || anchor.fileType === 'FROM';
      let target = lines.findIndex((line) => (preferOld ? line.oldLine === anchor.line : line.newLine === anchor.line));
      if (target < 0) target = lines.findIndex((line) => line.newLine === anchor.line || line.oldLine === anchor.line);
      if (target < 0) return null;
      const from = Math.max(0, target - radius);
      const to = Math.min(lines.length, target + radius + 1);
      return lines.slice(from, to).map((line, index) => ({ ...line, target: from + index === target }));
    },
  };
};

/** Draws one file's lines with old/new line numbers; a line is clickable when a handler is given. */
const renderFile = (parent: HTMLElement, file: DiffFile, header: boolean, options: DiffTreeOptions = {}) => {
  if (header) parent.append(el('div', 'file', file.path));
  for (const line of parseLines(file.body)) {
    if (line.kind === 'hunk') {
      parent.append(el('div', 'hunk', line.text));
      continue;
    }
    const row = el('div', `line ${line.kind}`);
    row.append(el('span', 'ln', line.oldLine !== undefined ? String(line.oldLine) : ''));
    row.append(el('span', 'ln', line.newLine !== undefined ? String(line.newLine) : ''));
    row.append(el('span', 'sign', line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '));
    row.append(el('span', 'code', line.text.slice(1)));
    const count = options.markers?.line(file, line) ?? 0;
    if (count > 0 && options.onMarker) {
      row.classList.add('has-comments');
      const marker = el('button', 'bb-line-marker', String(count));
      marker.type = 'button';
      const label = t('comments', { count });
      marker.title = label;
      marker.setAttribute('aria-label', label);
      marker.addEventListener('click', (event) => {
        event.stopPropagation();
        options.onMarker?.(file, line, row);
      });
      row.append(marker);
    }
    if (options.onLine) {
      const lineNo = line.kind === 'del' ? line.oldLine ?? line.newLine : line.newLine ?? line.oldLine;
      row.classList.add('bb-line');
      if (lineNo !== undefined) row.title = t('commentOnLine', { path: file.path, line: String(lineNo) });
      row.addEventListener('click', () => options.onLine?.(file, line, row));
    }
    parent.append(row);
  }
};

export const renderDiffContext = (parent: HTMLElement, lines: DiffLine[]) => {
  const node = box(parent, 'bb-diff bb-snippet');
  for (const line of lines) {
    const row = el('div', line.kind === 'hunk' ? 'hunk' : line.kind);
    row.textContent = line.text;
    if (line.target) row.classList.add('target');
    node.append(row);
  }
  return node;
};

type Dir = { name: string; path: string; dirs: Map<string, Dir>; files: DiffFile[] };

const countFiles = (dir: Dir): number => dir.files.length + [...dir.dirs.values()].reduce((sum, child) => sum + countFiles(child), 0);

const STATUS_MARK: Record<DiffFile['status'], string> = {
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  binary: 'B',
  modified: 'M',
};

const STATUS_COLOR: Record<DiffFile['status'], string> = {
  added: 'var(--oc-success-text)',
  deleted: 'var(--oc-error-text)',
  renamed: 'var(--oc-info-text)',
  binary: 'var(--oc-muted)',
  modified: 'var(--oc-warning-text, var(--oc-muted))',
};

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Fold `src/components/ui` into one row, the way OpenChamber's file tree does. */
const compactDir = (dir: Dir) => {
  let label = dir.name;
  let node = dir;
  while (node.files.length === 0 && node.dirs.size === 1) {
    const child = node.dirs.values().next().value;
    if (!child) break;
    label = `${label}/${child.name}`;
    node = child;
  }
  return { label: `${label}/`, node };
};

/** A collapsible file tree above the selected file's diff, in the host's own tree style. */
export const renderDiffTree = (parent: HTMLElement, diff: string, options: DiffTreeOptions = {}) => {
  const files = parseDiff(diff);
  if (files.length <= 1) {
    const node = box(parent, 'bb-diff');
    if (files[0]) renderFile(node, files[0], false, options);
    return;
  }

  const root = box(parent, 'bb-stack');
  const head = box(root, 'bb-row bb-tree-head');
  const additions = files.reduce((total, file) => total + file.additions, 0);
  const deletions = files.reduce((total, file) => total + file.deletions, 0);
  head.append(el('span', 'bb-small bb-muted', t('changedFiles', { count: files.length })));
  if (additions > 0) head.append(el('span', 'bb-small bb-tree-add', `+${additions}`));
  if (deletions > 0) head.append(el('span', 'bb-small bb-tree-del', `−${deletions}`));
  head.append(el('span', 'bb-grow'));

  const tree = box(root, 'bb-tree');
  const diffRoot = box(root);
  const rows = new Map<string, HTMLButtonElement>();
  const dirDetails = new Map<string, HTMLDetailsElement>();
  const fileAncestors = new Map<string, string[]>();
  let allButton: ReturnType<typeof mountButton> | null = null;

  const rootDir: Dir = { name: '', path: '', dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let dir = rootDir;
    for (const part of parts.slice(0, -1)) {
      let next = dir.dirs.get(part);
      if (!next) {
        next = { name: part, path: dir.path ? `${dir.path}/${part}` : part, dirs: new Map(), files: [] };
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.files.push(file);
  }

  const mark = (path: string | null) => {
    for (const [key, row] of rows) {
      const active = key === path;
      row.classList.toggle('selected', active);
      if (active) {
        row.setAttribute('aria-current', 'true');
        row.scrollIntoView({ block: 'nearest' });
      } else {
        row.removeAttribute('aria-current');
      }
    }
    allButton?.update({ variant: path === null ? 'secondary' : 'ghost' });
  };

  const show = (file: DiffFile) => {
    for (const path of fileAncestors.get(file.path) ?? []) {
      const details = dirDetails.get(path);
      if (details) details.open = true;
    }
    mark(file.path);
    diffRoot.replaceChildren();
    const node = box(diffRoot, 'bb-diff');
    renderFile(node, file, false, options);
  };

  const showAll = () => {
    mark(null);
    diffRoot.replaceChildren();
    const node = box(diffRoot, 'bb-diff');
    for (const file of files) renderFile(node, file, true, options);
  };

  allButton = mountButton(head, { label: t('allFiles'), size: 'xs', variant: 'ghost', onClick: showAll });

  const renderDir = (element: HTMLElement, dir: Dir, depth: number, ancestors: string[]) => {
    const indent = (row: HTMLElement) => {
      row.style.paddingInlineStart = `${4 + depth * 12}px`;
    };
    const dirs = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const direct = [...dir.files].sort((a, b) => baseName(a.path).localeCompare(baseName(b.path)));

    const drawDirs = () => {
      for (const child of dirs) {
        const { label, node } = compactDir(child);
        const details = el('details', 'bb-tree-dir');
        details.open = true;
        const summary = el('summary', 'bb-tree-row bb-tree-dir-row');
        indent(summary);
        summary.title = node.path;
        summary.append(
          el('span', 'bb-chevron'),
          el('span', 'bb-tree-name', label),
          el('span', 'bb-tree-count', String(countFiles(node))),
        );
        details.append(summary);
        const inner = el('div');
        details.append(inner);
        dirDetails.set(node.path, details);
        renderDir(inner, node, depth + 1, [...ancestors, node.path]);
        element.append(details);
      }
    };

    const drawFiles = () => {
      for (const file of direct) {
        const row = el('button', 'bb-tree-row bb-tree-file');
        row.type = 'button';
        indent(row);
        row.title = file.oldPath ? `${file.path} (was ${file.oldPath})` : file.path;
        const status = el('span', 'bb-tree-mark', STATUS_MARK[file.status]);
        status.style.color = STATUS_COLOR[file.status];
        row.append(status, el('span', 'bb-tree-name', baseName(file.path)));
        const stats = el('span', 'bb-tree-stats');
        if (file.additions > 0) stats.append(el('span', 'bb-tree-add', `+${file.additions}`));
        if (file.deletions > 0) stats.append(el('span', 'bb-tree-del', `−${file.deletions}`));
        if (stats.childElementCount > 0) row.append(stats);
        const comments = options.markers?.file(file.path) ?? 0;
        if (comments > 0) {
          const badge = el('span', 'bb-tree-comments', String(comments));
          const label = t('comments', { count: comments });
          badge.title = label;
          badge.setAttribute('aria-label', label);
          row.append(badge);
        }
        row.addEventListener('click', () => show(file));
        rows.set(file.path, row);
        fileAncestors.set(file.path, ancestors);
        element.append(row);
      }
    };

    // Root files (README, package.json) stay on top in the narrow panel; below
    // the root, folders come first as in the host's own tree.
    if (depth === 0) {
      drawFiles();
      drawDirs();
    } else {
      drawDirs();
      drawFiles();
    }
  };

  renderDir(tree, rootDir, 0, []);
  show(files[0]!);
};
