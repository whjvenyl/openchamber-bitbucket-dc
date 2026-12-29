import type { MappedFile } from './types.ts';
import { decode } from './util.ts';

/** Data Center writes `src://` and `dst://` headers; native diffs expect `a/` and `b/`. */
export const normalizeDiff = (diff: string) =>
  diff
    .replace(/^diff --git src:\/\/(.+) dst:\/\/(.+)$/gm, 'diff --git a/$1 b/$2')
    .replace(/^--- src:\/\/(.+)$/gm, '--- a/$1')
    .replace(/^\+\+\+ dst:\/\/(.+)$/gm, '+++ b/$1');

export type DiffLineType = 'ADDED' | 'REMOVED' | 'CONTEXT';

/** Map a side and file line number to the Bitbucket comment anchor line type. */
export const diffLineTypes = (diff: string): Map<string, DiffLineType> => {
  const types = new Map<string, DiffLineType>();
  for (const { file } of splitDiff(normalizeDiff(diff)).values()) {
    let oldLine = 0;
    let newLine = 0;
    for (const row of (file.patch ?? '').split('\n')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        continue;
      }
      if ((oldLine === 0 && newLine === 0) || row.startsWith('\\')) continue;
      if (row.startsWith('+')) {
        types.set(`${file.path}|new|${newLine}`, 'ADDED');
        newLine += 1;
      } else if (row.startsWith('-')) {
        types.set(`${file.path}|old|${oldLine}`, 'REMOVED');
        oldLine += 1;
      } else if (row.startsWith(' ')) {
        types.set(`${file.path}|new|${newLine}`, 'CONTEXT');
        types.set(`${file.path}|old|${oldLine}`, 'CONTEXT');
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  return types;
};

export const splitDiff = (diff: string): Map<string, { file: MappedFile; patch: string }> => {
  const parts = new Map<string, { file: MappedFile; patch: string }>();
  const chunks = diff.split(/^(?=diff --git )/m).filter((chunk) => chunk.startsWith('diff --git '));
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const oldRaw = lines.find((line) => line.startsWith('--- '))?.slice(4).trim();
    const newRaw = lines.find((line) => line.startsWith('+++ '))?.slice(4).trim();
    const strip = (value?: string) => {
      if (!value) return '';
      let path = value;
      if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
      path = path.replace(/^[ab]\//, '').replace(/^(src|dst):\/\//, '');
      return path === '/dev/null' ? '' : decode(path);
    };
    const renameFrom = /^rename from (.+)$/m.exec(chunk)?.[1];
    const renameTo = /^rename to (.+)$/m.exec(chunk)?.[1];
    let oldPath = strip(oldRaw) || renameFrom || '';
    let path = strip(newRaw) || renameTo || '';
    if (renameTo) path = decode(renameTo);
    if (renameFrom) oldPath = decode(renameFrom);
    if (!path) path = oldPath;
    if (!oldPath) oldPath = path;
    if (!path) continue;
    const added = oldRaw === '/dev/null' || /^new file mode/m.test(chunk);
    const removed = newRaw === '/dev/null' || /^deleted file mode/m.test(chunk);
    const renamed = Boolean(renameFrom || renameTo);
    const status: MappedFile['status'] = added ? 'added' : removed ? 'removed' : renamed ? 'renamed' : 'modified';
    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
    const file: MappedFile = { path, status, additions, deletions, changes: additions + deletions, patch: chunk };
    parts.set(path, { file, patch: chunk });
  }
  return parts;
};
