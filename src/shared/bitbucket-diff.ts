// Shared parser for Bitbucket Data Center unified diffs. The service renders the
// parsed files in the file tree; the native provider maps them to MappedFile.
// Keep this module free of DOM, HostClient and i18n imports.

export type BitbucketDiffStatus = 'added' | 'deleted' | 'renamed' | 'binary' | 'modified';

export type ParsedBitbucketDiffFile = {
  path: string;
  oldPath: string;
  status: BitbucketDiffStatus;
  additions: number;
  deletions: number;
  patch: string;
};

/** Data Center writes `src://` and `dst://` headers; native diffs expect `a/` and `b/`. */
export const normalizeBitbucketDiff = (diff: string) =>
  diff
    .replace(/^diff --git src:\/\/(.+) dst:\/\/(.+)$/gm, 'diff --git a/$1 b/$2')
    .replace(/^--- src:\/\/(.+)$/gm, '--- a/$1')
    .replace(/^\+\+\+ dst:\/\/(.+)$/gm, '+++ b/$1');

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripPrefix = (value: string) => {
  let path = value.trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  path = path.replace(/^[ab]\//, '').replace(/^(src|dst):\/\//, '');
  return path === '/dev/null' ? '' : decode(path);
};

const headerPath = (header: string, side: 'old' | 'new') => {
  const rest = header.replace(/^diff --git /, '');
  const match = /^(?:"?a\/|src:\/\/)(.+?) (?:"?b\/|dst:\/\/)(.+)$/.exec(rest);
  const value = side === 'old' ? match?.[1] : match?.[2];
  return value === undefined ? undefined : decode(value);
};

export const parseBitbucketDiff = (diff: string): ParsedBitbucketDiffFile[] => {
  const chunks = diff.split(/^(?=diff --git )/m).filter((chunk) => chunk.startsWith('diff --git '));
  const files: ParsedBitbucketDiffFile[] = [];
  for (const patch of chunks) {
    const lines = patch.split('\n');
    const header = lines[0] ?? '';
    const oldRaw = lines.find((line) => line.startsWith('--- '))?.slice(4).trim();
    const newRaw = lines.find((line) => line.startsWith('+++ '))?.slice(4).trim();
    const renameFrom = /^rename from (.+)$/m.exec(patch)?.[1];
    const renameTo = /^rename to (.+)$/m.exec(patch)?.[1];

    let oldPath = oldRaw ? stripPrefix(oldRaw) : renameFrom ? stripPrefix(renameFrom) : headerPath(header, 'old') ?? '';
    let path = newRaw ? stripPrefix(newRaw) : renameTo ? stripPrefix(renameTo) : headerPath(header, 'new') ?? '';
    if (renameTo) path = stripPrefix(renameTo);
    if (renameFrom) oldPath = stripPrefix(renameFrom);
    if (!path) path = oldPath;
    if (!oldPath) oldPath = path;
    if (!path) continue;

    const deleted = newRaw === '/dev/null' || /^deleted file mode/m.test(patch);
    const added = oldRaw === '/dev/null' || /^new file mode/m.test(patch);
    const renamed = Boolean(renameFrom || renameTo);
    const binary = /^Binary files .* differ$/m.test(patch) || /^GIT binary patch$/m.test(patch);
    const status: BitbucketDiffStatus = added ? 'added' : deleted ? 'deleted' : renamed ? 'renamed' : binary ? 'binary' : 'modified';

    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
    files.push({ path, oldPath, status, additions, deletions, patch });
  }
  return files;
};
