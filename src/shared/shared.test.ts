import { describe, expect, test } from 'bun:test';

import { parseBitbucketDiff, normalizeBitbucketDiff } from './bitbucket-diff.ts';
import {
  parseBitbucketRemote,
  parseBitbucketRepoInput,
  parseStoredBitbucketRepo,
  serializeBitbucketRepo,
} from './bitbucket-url.ts';

describe('shared Bitbucket URL parsing', () => {
  test('parses context-path and scp remotes without guest dependencies', () => {
    const origin = 'https://bitbucket.example.com/bitbucket';
    expect(parseBitbucketRemote('https://bitbucket.example.com/bitbucket/scm/PROJ/repo.git', origin)).toEqual({ owner: 'PROJ', slug: 'repo' });
    expect(parseBitbucketRemote('git@bitbucket.example.com:PROJ/repo.git', origin)).toEqual({ owner: 'PROJ', slug: 'repo' });
    expect(parseBitbucketRemote('https://bitbucket.example.com/bitbucket/scm/~jdoe/repo.git', origin)).toEqual({ owner: '~jdoe', slug: 'repo' });
    expect(parseBitbucketRemote('https://other.example.com/scm/PROJ/repo.git', origin)).toBeNull();
    expect(parseBitbucketRemote('https://bitbucket.example.com/scm/PROJ/repo.git')).toBeNull();
    expect(parseBitbucketRepoInput('PROJ/repo.git', origin)).toEqual({ owner: 'PROJ', slug: 'repo' });
    expect(parseBitbucketRepoInput('git@bitbucket.example.com:PROJ/repo.git', origin)).toEqual({ owner: 'PROJ', slug: 'repo' });
    expect(parseBitbucketRepoInput('https://bitbucket.example.com/bitbucket/scm/PROJ/repo.git', origin)).toEqual({ owner: 'PROJ', slug: 'repo' });
  });

  test('round-trips stored repositories and legacy entries', () => {
    const value = serializeBitbucketRepo({ origin: 'https://bitbucket.example.com/bitbucket', owner: 'PROJ', slug: 'repo' });
    expect(parseStoredBitbucketRepo(value)).toEqual({
      origin: 'https://bitbucket.example.com/bitbucket',
      owner: 'PROJ',
      slug: 'repo',
    });
    expect(parseStoredBitbucketRepo('PROJ/repo', 'https://bitbucket.example.com')).toEqual({ owner: 'PROJ', slug: 'repo' });
    expect(parseStoredBitbucketRepo('{broken')).toBeNull();
  });
});

describe('shared Bitbucket diff parsing', () => {
  test('normalizes src/dst headers and parses binary, deleted and renamed files', () => {
    const raw = [
      'diff --git src://src/a.ts dst://src/a.ts',
      '--- src://src/a.ts',
      '+++ dst://src/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git a/old.txt b/old.txt',
      'deleted file mode 100644',
      '--- a/old.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/image.png b/image.png',
      'Binary files a/image.png and b/image.png differ',
    ].join('\n');
    expect(normalizeBitbucketDiff(raw)).not.toContain('src://');
    const files = parseBitbucketDiff(raw);
    expect(files.map((file) => [file.path, file.oldPath, file.status, file.additions, file.deletions])).toEqual([
      ['src/a.ts', 'src/a.ts', 'modified', 1, 1],
      ['old.txt', 'old.txt', 'deleted', 0, 1],
      ['image.png', 'image.png', 'binary', 0, 0],
    ]);
    expect(files[0]?.patch).toStartWith('diff --git src://src/a.ts dst://src/a.ts');
  });
});
