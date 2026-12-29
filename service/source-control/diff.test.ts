import { describe, expect, test } from 'bun:test';

import { diffLineTypes, normalizeDiff, splitDiff } from './diff.ts';

describe('Bitbucket diff mapping', () => {
  test('normalizes Data Center src/dst headers to a/b and splits the file', () => {
    const raw = [
      'diff --git src://src/a.ts dst://src/a.ts',
      'index 1111111..2222222 100644',
      '--- src://src/a.ts',
      '+++ dst://src/a.ts',
      '@@ -1,2 +1,2 @@',
      '-old',
      '+new',
      ' same',
      '',
    ].join('\n');
    const normalized = normalizeDiff(raw);
    expect(normalized).toContain('diff --git a/src/a.ts b/src/a.ts');
    expect(normalized).toContain('--- a/src/a.ts');
    expect(normalized).toContain('+++ b/src/a.ts');
    expect(normalized).not.toContain('src://');
    expect(normalized).not.toContain('dst://');
    const files = splitDiff(normalized);
    expect(files.get('src/a.ts')?.file).toMatchObject({
      path: 'src/a.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      changes: 2,
    });
    expect(files.get('src/a.ts')?.file.patch).toStartWith('diff --git a/src/a.ts b/src/a.ts');
  });

  test('maps added, removed and context lines for comment anchors', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -2,3 +2,4 @@',
      ' keep',
      '-old',
      '+new',
      '+extra',
      ' tail',
      '',
    ].join('\n');
    const types = diffLineTypes(diff);
    expect(types.get('src/a.ts|new|2')).toBe('CONTEXT');
    expect(types.get('src/a.ts|old|2')).toBe('CONTEXT');
    expect(types.get('src/a.ts|old|3')).toBe('REMOVED');
    expect(types.get('src/a.ts|new|3')).toBe('ADDED');
    expect(types.get('src/a.ts|new|4')).toBe('ADDED');
    expect(types.get('src/a.ts|new|5')).toBe('CONTEXT');
    expect(types.get('src/a.ts|old|4')).toBe('CONTEXT');
  });

  test('recognizes added, removed and renamed files', () => {
    const diff = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
      'diff --git a/old.txt b/old.txt',
      'deleted file mode 100644',
      '--- a/old.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/old-name.ts b/new-name.ts',
      'similarity index 100%',
      'rename from old-name.ts',
      'rename to new-name.ts',
      '',
    ].join('\n');
    const files = splitDiff(diff);
    expect(files.get('new.txt')?.file).toMatchObject({ status: 'added', additions: 2, deletions: 0 });
    expect(files.get('old.txt')?.file).toMatchObject({ status: 'removed', additions: 0, deletions: 1 });
    expect(files.get('new-name.ts')?.file).toMatchObject({ status: 'renamed', additions: 0, deletions: 0 });
  });
});
