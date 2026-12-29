import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import type { Repo } from './core.ts';
import {
  branchOf,
  detectRepos,
  isDefaultBranch,
  localId,
  localLabel,
  originUrl,
  parseBitbucketUrl,
  parseRepoInput,
  parseStoredRepo,
  pickKey,
  preferredRepo,
  repoInput,
  type LocalRepo,
} from './repo.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const repo = (owner: string, slug: string): Repo => ({ instance: { kind: 'dc', origin }, owner, slug });

type FakeHostOptions = {
  files?: Record<string, string>;
  modules?: string[];
  dotGit?: 'directory' | 'file' | 'missing';
};

const fakeHost = ({ files = {}, modules = [], dotGit = 'directory' }: FakeHostOptions): HostClient => ({
  stat: async (path: string) => ({
    kind: path === '.git' ? dotGit : 'missing',
    size: 0,
    mtime: 0,
  }),
  readFile: async (path: string) => {
    if (!(path in files)) throw new Error('missing');
    return { content: files[path]! };
  },
  listDir: async (path: string) => {
    if (path !== '.git/modules') throw new Error('missing');
    return { entries: modules.map((name) => ({ name, kind: 'directory' as const })) };
  },
} as unknown as HostClient);

describe('repository URLs and discovery', () => {
  test('parses HTTPS, SSH and scp-style remotes on the configured server', () => {
    expect(parseBitbucketUrl('https://bitbucket.example.com/scm/proj/repo.git', 'https://bitbucket.example.com')).toEqual({
      instance: { kind: 'dc', origin: 'https://bitbucket.example.com' },
      owner: 'PROJ',
      slug: 'repo',
    });
    expect(parseBitbucketUrl('ssh://git@bitbucket.example.com:7999/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseBitbucketUrl('git@bitbucket.example.com:PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
  });

  test('parses context-path clone URLs without breaking root paths', () => {
    expect(parseBitbucketUrl('https://bitbucket.example.com/bitbucket/scm/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseBitbucketUrl('git@bitbucket.example.com:bitbucket/scm/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseBitbucketUrl('https://bitbucket.example.com/scm/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
  });

  test('rejects remotes on other hosts, without a configured server, or malformed values', () => {
    expect(parseBitbucketUrl('https://other.example.com/scm/PROJ/repo.git', origin)).toBeNull();
    expect(parseBitbucketUrl('https://bitbucket.example.com/scm/PROJ/repo.git')).toBeNull();
    expect(parseBitbucketUrl('', origin)).toBeNull();
    expect(parseBitbucketUrl('not a url', origin)).toBeNull();
  });

  test('keeps personal project owners and strips .git suffixes', () => {
    expect(parseBitbucketUrl('https://bitbucket.example.com/scm/~jdoe/repo.git', origin)).toEqual(repo('~jdoe', 'repo'));
    expect(parseRepoInput('PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
  });

  test('parses manual repository input from shorthand, URLs and scp-style remotes', () => {
    expect(parseRepoInput('proj/repo', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseRepoInput('https://bitbucket.example.com/bitbucket/scm/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseRepoInput('ssh://git@bitbucket.example.com:7999/PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseRepoInput('git@bitbucket.example.com:PROJ/repo.git', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseRepoInput('https://other.example.com/scm/PROJ/repo.git', origin)).toBeNull();
    expect(parseRepoInput('only-one-part', origin)).toBeNull();
    expect(parseRepoInput('PROJ/repo')).toBeNull();
  });

  test('round-trips stored repositories and accepts older plain entries', () => {
    const value = repoInput(repo('PROJ', 'repo'));
    expect(parseStoredRepo(value, origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseStoredRepo('PROJ/repo', origin)).toEqual(repo('PROJ', 'repo'));
    expect(parseStoredRepo('{broken', origin)).toBeNull();
    expect(parseStoredRepo('{"k":"other","w":"A","s":"b"}', origin)).toBeNull();
  });

  test('reads the origin remote, falls back to the first remote, and reads branch refs', () => {
    const config = [
      '[remote "upstream"]',
      '\turl = https://bitbucket.example.com/scm/UP/repo.git',
      '[remote "origin"]',
      '\turl = https://bitbucket.example.com/scm/PROJ/repo.git',
    ].join('\n');
    expect(originUrl(config)).toBe('https://bitbucket.example.com/scm/PROJ/repo.git');
    expect(originUrl('[remote "upstream"]\n\turl = https://bitbucket.example.com/scm/UP/repo.git')).toBe('https://bitbucket.example.com/scm/UP/repo.git');
    expect(originUrl('[core]\n\tbare = false')).toBeNull();
    expect(branchOf('ref: refs/heads/feature/test\n')).toBe('feature/test');
    expect(branchOf('a'.repeat(40))).toBeNull();
  });

  test('detects the root repository and submodule using context-path remotes', async () => {
    const host = fakeHost({
      files: {
        '.git/config': '[remote "origin"]\n\turl = https://bitbucket.example.com/bitbucket/scm/PROJ/app.git\n',
        '.git/HEAD': 'ref: refs/heads/feature/work\n',
        '.gitmodules': '[submodule "api"]\n\tpath = services/api\n',
        '.git/modules/api/config': '[remote "origin"]\n\turl = ssh://git@bitbucket.example.com:7999/PROJ/api.git\n',
        '.git/modules/api/HEAD': 'ref: refs/heads/main\n',
      },
      modules: ['api'],
    });
    const result = await detectRepos(host, origin);
    expect(result.note).toBeNull();
    expect(result.repos).toEqual([
      { repo: repo('PROJ', 'app'), path: '', branch: 'feature/work' },
      { repo: repo('PROJ', 'api'), path: 'services/api', branch: 'main' },
    ]);
  });

  test('falls back to the module name when a submodule has no .gitmodules path', async () => {
    const host = fakeHost({
      files: {
        '.git/config': '[remote "origin"]\n\turl = https://bitbucket.example.com/bitbucket/scm/PROJ/app.git\n',
        '.git/modules/lib/config': '[remote "origin"]\n\turl = https://bitbucket.example.com/bitbucket/scm/PROJ/lib.git\n',
      },
      modules: ['lib'],
    });
    const result = await detectRepos(host, origin);
    expect(result.repos).toHaveLength(2);
    expect(result.repos[1]).toEqual({ repo: repo('PROJ', 'lib'), path: 'lib', branch: null });
  });

  test('explains missing git, linked worktrees and unmatched remotes', async () => {
    expect(await detectRepos(fakeHost({ dotGit: 'missing' }), origin)).toEqual({ repos: [], note: 'noGit' });
    expect(await detectRepos(fakeHost({ dotGit: 'file' }), origin)).toEqual({ repos: [], note: 'linkedWorktree' });
    const other = fakeHost({
      files: { '.git/config': '[remote "origin"]\n\turl = https://other.example.com/scm/PROJ/app.git\n' },
    });
    expect(await detectRepos(other, origin)).toEqual({ repos: [], note: 'noBitbucketRemote' });
    const bitbucketWithoutServer = fakeHost({
      files: { '.git/config': '[remote "origin"]\n\turl = https://bitbucket.example.com/scm/PROJ/app.git\n' },
    });
    expect(await detectRepos(bitbucketWithoutServer)).toEqual({ repos: [], note: 'noDcServer' });
  });

  test('prefers a feature-branch repository and keeps stable local keys and labels', () => {
    const repos: LocalRepo[] = [
      { repo: repo('PROJ', 'one'), path: '', branch: 'main' },
      { repo: repo('PROJ', 'two'), path: 'libs/two', branch: 'feature/two' },
    ];
    expect(preferredRepo(repos)).toBe(repos[1]!);
    expect(preferredRepo([])).toBeNull();
    expect(isDefaultBranch('main')).toBe(true);
    expect(isDefaultBranch('feature/main')).toBe(false);
    expect(localId(repos[0]!)).toBe('.');
    expect(localId(repos[1]!)).toBe('libs/two');
    expect(localLabel(repos[1]!)).toBe('libs/two · feature/two');
    expect(localLabel({ repo: repo('PROJ', 'one'), path: '', branch: null })).toBe('one');
    expect(pickKey('/workspace/app')).toBe(pickKey('/workspace/app'));
    expect(pickKey('/workspace/app')).toStartWith('repo:');
    expect(pickKey('/workspace/app').length).toBeLessThanOrEqual(128);
  });
});
