import { describe, expect, test } from 'bun:test';

import { createDiffIndex, parseDiff } from './diff.ts';

const diff = [
  'diff --git src://src/a.ts dst://src/a.ts',
  'index 1a2b3c4..5d6e7f8 100644',
  '--- src://src/a.ts',
  '+++ dst://src/a.ts',
  '@@ -1,2 +1,2 @@',
  ' context',
  '-old',
  '+new',
  'diff --git a/added.txt b/added.txt',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/added.txt',
  '@@ -0,0 +1 @@',
  '+hello',
  'diff --git a/deleted.txt b/deleted.txt',
  'deleted file mode 100644',
  '--- a/deleted.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  'diff --git a/old.ts b/new.ts',
  'similarity index 100%',
  'rename from old.ts',
  'rename to new.ts',
  'diff --git a/image.png b/image.png',
  'Binary files a/image.png and b/image.png differ',
].join('\n');

describe('panel diff parsing', () => {
  test('parses modifications, additions, deletions, renames and binaries', () => {
    const files = parseDiff(diff);
    expect(files.map((file) => [file.path, file.status, file.oldPath])).toEqual([
      ['src/a.ts', 'modified', undefined],
      ['added.txt', 'added', undefined],
      ['deleted.txt', 'deleted', undefined],
      ['new.ts', 'renamed', 'old.ts'],
      ['image.png', 'binary', undefined],
    ]);
    expect(files[0]).toMatchObject({ additions: 1, deletions: 1 });
    expect(files[1]).toMatchObject({ additions: 1, deletions: 0 });
    expect(files[2]).toMatchObject({ additions: 0, deletions: 1 });
    expect(files[0]?.body).toContain('@@ -1,2 +1,2 @@');
  });

  test('pulls the requested context and marks the target line for old and new sides', () => {
    const index = createDiffIndex(diff);
    const added = index.context({ path: 'src/a.ts', line: 2, lineType: 'ADDED', fileType: 'TO' }, 1);
    expect(added?.map((line) => [line.kind, line.text, line.target === true])).toEqual([
      ['del', '-old', false],
      ['add', '+new', true],
    ]);
    const removed = index.context({ path: 'src/a.ts', line: 2, lineType: 'REMOVED', fileType: 'FROM' }, 1);
    expect(removed?.find((line) => line.target)?.text).toBe('-old');
    expect(index.context({ path: 'missing.ts', line: 1 })).toBeNull();
    expect(index.context({ path: 'src/a.ts' })).toBeNull();
  });

  test('skips malformed chunks and uses header paths when ---/+++ lines are absent', () => {
    const files = parseDiff([
      'diff --git a/typed.ts b/typed.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git broken',
    ].join('\n'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'typed.ts', status: 'modified', additions: 1, deletions: 1 });
  });
});
