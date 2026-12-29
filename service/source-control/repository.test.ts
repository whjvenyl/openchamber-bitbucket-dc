import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceControlOutboundRequest, SourceControlOutboundResponse } from '@openchamber/sdk';

import { createApi, type Forge } from './client.ts';
import type { ServiceContext } from './client.ts';
import {
  findBranchPull,
  gitRemoteUrl,
  pullQuery,
  readActivities,
  readBuildStatusesSafe,
  readCommits,
  readDefaultBranchSafe,
  readMergeCheckSafe,
  remoteFile,
  resolveRepo,
} from './repository.ts';
import type { Project } from './types.ts';

const instance = 'https://bitbucket.example.com/bitbucket';
const repoPath = '/rest/api/1.0/projects/PROJ/repos/repo';
const project: Project = {
  id: '1',
  owner: 'PROJ',
  name: 'repo',
  url: `${instance}/projects/PROJ/repos/repo`,
  provider: 'ext-bitbucket',
  instance,
};
const session = { instance, handle: 'handle', user: { id: 7, login: 'mona' } };
const repoRaw = { id: 42, slug: 'repo', project: { id: 1, key: 'PROJ', name: 'Project' } };
const pullRaw = {
  id: 5,
  version: 3,
  title: 'Fix bug',
  state: 'OPEN',
  fromRef: { displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
};

const json = (body: unknown, status = 200): SourceControlOutboundResponse => ({ status, headers: {}, body: JSON.stringify(body) });
const text = (body: string, status = 200): SourceControlOutboundResponse => ({ status, headers: {}, body });

const context = (
  handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse | Promise<SourceControlOutboundResponse>,
  remote = `${instance}/scm/PROJ/repo.git`,
) => {
  const requests: SourceControlOutboundRequest[] = [];
  const forge: Forge = {
    request: async (_handle, request) => {
      requests.push(request);
      return handler(request);
    },
  };
  const call = { session, identity: { provider: 'ext-bitbucket', instance } };
  const api = createApi(call, forge);
  const remoteCalls: Array<{ directory: string; remote: string }> = [];
  const ctx: ServiceContext = {
    call,
    api,
    remoteUrl: async (directory, name) => {
      remoteCalls.push({ directory, remote: name });
      return remote;
    },
  };
  return { ctx, requests, remoteCalls };
};

describe('Data Center repository helpers', () => {
  test('reads a git remote and maps missing remotes to REMOTE_NOT_FOUND', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'bitbucket-remote-'));
    try {
      execFileSync('git', ['-C', directory, 'init', '-q'], { stdio: 'ignore' });
      execFileSync('git', ['-C', directory, 'remote', 'add', 'origin', `${instance}/scm/PROJ/repo.git`], { stdio: 'ignore' });
      expect(await gitRemoteUrl(directory, 'origin')).toBe(`${instance}/scm/PROJ/repo.git`);
      await expect(gitRemoteUrl(directory, 'missing')).rejects.toMatchObject({ code: 'REMOTE_NOT_FOUND', status: 404 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('resolves repositories from selectors and context-path remotes', async () => {
    const selected = context((request) => {
      expect(request.path).toBe(repoPath);
      return json(repoRaw);
    });
    const fromSelector = await resolveRepo(selected.ctx, '', 'origin', { owner: 'proj', name: 'repo' });
    expect(fromSelector.project).toMatchObject({ owner: 'PROJ', name: 'repo' });
    expect(selected.remoteCalls).toEqual([]);

    const remote = context((request) => {
      expect(request.path).toBe(repoPath);
      return json(repoRaw);
    });
    const fromRemote = await resolveRepo(remote.ctx, '/workspace', 'origin');
    expect(fromRemote.project).toMatchObject({ owner: 'PROJ', name: 'repo' });
    expect(remote.remoteCalls).toEqual([{ directory: '/workspace', remote: 'origin' }]);

    const wrongHost = context(() => json(repoRaw), 'https://other.example.com/scm/PROJ/repo.git');
    await expect(resolveRepo(wrongHost.ctx, '', 'origin')).rejects.toMatchObject({ code: 'REMOTE_NOT_ON_INSTANCE', status: 404 });
  });

  test('maps pull request state filters', () => {
    expect(pullQuery('open')).toBe('OPEN');
    expect(pullQuery('merged')).toBe('MERGED');
    expect(pullQuery('closed')).toBe('DECLINED');
    expect(pullQuery('all')).toBe('ALL');
    expect(pullQuery('something-else')).toBe('OPEN');
  });

  test('finds open branch pull requests and falls back to recent closed ones', async () => {
    const found = context((request) => {
      expect(request.path).toBe(`${repoPath}/pull-requests`);
      if (request.query?.state === 'OPEN') {
        expect(request.query).toMatchObject({ at: 'refs/heads/feature', direction: 'OUTGOING', state: 'OPEN', limit: '1' });
        return json({ values: [] });
      }
      expect(request.query).toMatchObject({ at: 'refs/heads/feature', state: 'ALL', limit: '1', order: 'NEWEST' });
      return json({ values: [pullRaw] });
    });
    expect(await findBranchPull(found.ctx, project, 'feature')).toEqual(pullRaw);
    expect(found.requests).toHaveLength(2);

    const missing = context(() => json({ values: [] }));
    expect(await findBranchPull(missing.ctx, project, 'feature')).toBeNull();
  });

  test('reads up to three pages of activities and commits without losing the completeness flag', async () => {
    const activities = context((request) => {
      const start = Number(request.query?.start ?? '0');
      expect(request.query?.limit).toBe('100');
      return json({ values: [{ id: start + 1 }], isLastPage: false, nextPageStart: start + 100 });
    });
    expect(await readActivities(activities.ctx, project, 5)).toHaveLength(3);
    expect(activities.requests.map((request) => request.query?.start)).toEqual([undefined, '100', '200']);

    const commits = context((request) => {
      const start = Number(request.query?.start ?? '0');
      return json({ values: [{ id: `c${start}` }], isLastPage: false, nextPageStart: start + 100 });
    });
    const capped = await readCommits(commits.ctx, project, 5);
    expect(capped).toMatchObject({ complete: false });
    expect(capped.values).toHaveLength(3);
    expect(commits.requests).toHaveLength(3);

    const complete = context(() => json({ values: [{ id: 'c0' }], isLastPage: true }));
    expect(await readCommits(complete.ctx, project, 5)).toEqual({ values: [{ id: 'c0' }], complete: true });
  });

  test('reads build statuses safely but propagates authentication failures', async () => {
    const pages = context((request) => {
      const start = Number(request.query?.start ?? '0');
      return json({ values: [{ key: `k${start}` }], isLastPage: false, nextPageStart: start + 100 });
    });
    const statuses = await readBuildStatusesSafe(pages.ctx, 'a'.repeat(40));
    expect(statuses.map((status) => status.key)).toEqual(['k0', 'k100']);
    expect(pages.requests).toHaveLength(2);

    const failed = context(() => json({ message: 'down' }, 500));
    expect(await readBuildStatusesSafe(failed.ctx, 'a'.repeat(40))).toEqual([]);

    const unauthorized = context(() => json({ message: 'bad token' }, 401));
    await expect(readBuildStatusesSafe(unauthorized.ctx, 'a'.repeat(40))).rejects.toMatchObject({ status: 401 });
  });

  test('reads the default branch and merge checks with safe fallbacks', async () => {
    const found = context((request) => {
      if (request.path.endsWith('/branches/default')) return json({ displayId: 'main' });
      return json({ canMerge: true, conflicted: false, outcome: 'CLEAN' });
    });
    expect(await readDefaultBranchSafe(found.ctx, project)).toBe('main');
    expect(await readMergeCheckSafe(found.ctx, project, 5)).toEqual({ mergeable: true, mergeableState: 'clean' });

    const conflict = context(() => json({ canMerge: false, conflicted: true, outcome: 'CONFLICTED' }));
    expect(await readMergeCheckSafe(conflict.ctx, project, 5)).toEqual({ mergeable: false, mergeableState: 'dirty' });
    const blocked = context(() => json({ canMerge: false, outcome: 'MISSING_APPROVALS' }));
    expect(await readMergeCheckSafe(blocked.ctx, project, 5)).toEqual({ mergeable: false, mergeableState: 'missing_approvals' });
    const malformed = context(() => json({ outcome: 'CLEAN' }));
    expect(await readMergeCheckSafe(malformed.ctx, project, 5)).toEqual({ mergeable: null, mergeableState: null });
    const failed = context(() => json({ message: 'down' }, 503));
    expect(await readDefaultBranchSafe(failed.ctx, project)).toBeUndefined();
    expect(await readMergeCheckSafe(failed.ctx, project, 5)).toEqual({ mergeable: null, mergeableState: null });
    const unauthorized = context(() => json({ message: 'bad token' }, 401));
    await expect(readDefaultBranchSafe(unauthorized.ctx, project)).rejects.toMatchObject({ status: 401 });
    await expect(readMergeCheckSafe(unauthorized.ctx, project, 5)).rejects.toMatchObject({ status: 401 });
  });

  test('rejects unsafe raw file paths and encodes valid ones', async () => {
    const valid = context((request) => {
      expect(request.path).toBe(`${repoPath}/raw/src/a%20b.ts`);
      expect(request.query).toEqual({ at: 'abc' });
      return text('content');
    });
    expect(await remoteFile(valid.ctx, project, 'src/a b.ts', 'abc')).toBe('content');
    const invalid = context(() => text('never'));
    for (const path of ['', 'src//a.ts', 'src/../a.ts', './a.ts', '/a.ts']) {
      await expect(remoteFile(invalid.ctx, project, path, 'abc')).rejects.toMatchObject({ status: 400 });
    }
    expect(invalid.requests).toHaveLength(0);
  });
});
