import { describe, expect, test } from 'bun:test';
import type { SourceControlOutboundRequest, SourceControlOutboundResponse } from '@openchamber/sdk';

import type { Forge } from './client.ts';
import { createSourceControlProvider } from './index.ts';

const instance = 'https://bitbucket.example.com';
const baseSession = { instance, handle: 'handle', user: { id: 7, login: 'mona' } };
const anonymousSession = { ...baseSession, user: null };
const providerId = 'ext-bitbucket';

const json = (body: unknown, status = 200): SourceControlOutboundResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});

const text = (body: string, status = 200): SourceControlOutboundResponse => ({
  status,
  headers: {},
  body,
});

const fakeForge = (handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse | Promise<SourceControlOutboundResponse>) => {
  const requests: SourceControlOutboundRequest[] = [];
  const forge: Forge = {
    request: async (_handle, request) => {
      requests.push(request);
      return handler(request);
    },
  };
  return { forge, requests };
};

const mona = { id: 7, name: 'mona', slug: 'mona', displayName: 'Mona Lisa', emailAddress: 'mona@example.com' };
const linus = { id: 8, name: 'linus', slug: 'linus', displayName: 'Linus' };
const ada = { id: 9, name: 'ada', slug: 'ada', displayName: 'Ada' };

const repoRaw = { id: 42, slug: 'repo', project: { id: 1, key: 'PROJ', name: 'Project' } };
const pullRaw = {
  id: 5,
  version: 3,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: false,
  createdDate: Date.parse('2026-01-02T03:04:05Z'),
  updatedDate: Date.parse('2026-01-03T03:04:05Z'),
  author: { user: mona, role: 'AUTHOR' },
  reviewers: [
    { user: linus, role: 'REVIEWER', status: 'APPROVED' },
    { user: ada, role: 'REVIEWER', status: 'UNAPPROVED' },
  ],
  participants: [],
  fromRef: { displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
};

const activities = [
  {
    action: 'COMMENTED',
    comment: {
      id: 100,
      version: 5,
      text: 'Looks good',
      author: mona,
      createdDate: Date.parse('2026-01-04T00:00:00Z'),
    },
  },
  {
    action: 'COMMENTED',
    comment: {
      id: 101,
      version: 7,
      text: 'Nit',
      author: linus,
      createdDate: Date.parse('2026-01-04T01:00:00Z'),
      anchor: { path: 'src/a.ts', line: 10 },
      comments: [
        {
          id: 102,
          text: 'Fixed',
          author: mona,
          createdDate: Date.parse('2026-01-04T02:00:00Z'),
        },
      ],
    },
  },
  {
    id: 201,
    action: 'APPROVED',
    createdDate: Date.parse('2026-01-05T00:00:00Z'),
    user: linus,
  },
];

const statuses = {
  values: [
    {
      key: 'ci',
      name: 'Build',
      state: 'SUCCESSFUL',
      url: 'https://ci.example.com/1',
      description: 'passed',
      dateAdded: Date.parse('2026-01-01T00:00:00Z'),
    },
    {
      key: 'tests',
      name: 'Tests',
      state: 'INPROGRESS',
      dateAdded: Date.parse('2026-01-01T01:00:00Z'),
    },
  ],
  isLastPage: true,
};

const diffText = [
  'diff --git src://src/a.ts dst://src/a.ts',
  '--- src://src/a.ts',
  '+++ dst://src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '',
].join('\n');

const providerFor = (handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse | Promise<SourceControlOutboundResponse>, remote = 'https://bitbucket.example.com/scm/PROJ/repo.git') => {
  const remoteCalls: Array<{ directory: string; remote: string }> = [];
  const { forge, requests } = fakeForge(handler);
  const provider = createSourceControlProvider({
    forge,
    remoteUrl: async (directory, name) => {
      remoteCalls.push({ directory, remote: name });
      return remote;
    },
  });
  return { provider, requests, remoteCalls };
};

const call = async (
  provider: ReturnType<typeof createSourceControlProvider>,
  method: string,
  input: Record<string, unknown>,
  session: Record<string, unknown> | null = baseSession,
) => {
  const result = await provider.handleSourceControl(JSON.stringify({
    v: 1,
    requestId: 'test',
    method,
    provider: providerId,
    session,
    input,
  }));
  if (!result) throw new Error('source-control answer was rejected');
  return result;
};

const mutationContext = {
  directory: '/repo',
  remote: 'origin',
  repositoryId: 'repo-id',
  bindingRevision: 1,
  primaryRemote: 'origin',
  idempotencyKey: 'key',
  target: {
    project: { owner: 'PROJ', name: 'repo' },
    number: 5,
    head: 'feature',
    base: 'main',
    headSha: 'a'.repeat(40),
  },
};
const resolvedTarget = {
  repositoryId: 'repo-id',
  bindingRevision: 1,
  primaryRemote: 'origin',
  project: { id: '42', owner: 'PROJ', name: 'repo' },
  number: 5,
  head: 'feature',
  base: 'main',
  headSha: 'a'.repeat(40),
};
const mutationResolved = {
  providerTarget: { owner: 'PROJ', name: 'repo', number: 5 },
  target: resolvedTarget,
};
const pullPath = '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5';
const repoPath = '/rest/api/1.0/projects/PROJ/repos/repo';

describe('Bitbucket source-control provider', () => {
  test('probes the Bitbucket REST API', async () => {
    const { provider } = providerFor((request) => {
      expect(request.path).toBe('/rest/api/1.0/application-properties');
      return json({ version: '9.4.26', displayName: 'Bitbucket' });
    });
    const result = await call(provider, 'auth.probe', {}, anonymousSession);
    expect(result).toEqual({ ok: true, data: { supported: true, version: '9.4.26' } });
  });

  test('verifies the signed-in user from an authored pull request', async () => {
    const { provider } = providerFor((request) => {
      expect(request.path).toBe('/rest/api/1.0/dashboard/pull-requests');
      expect(request.query?.role).toBe('AUTHOR');
      return json({ values: [pullRaw], isLastPage: true });
    });
    const result = await call(provider, 'auth.verify', {}, anonymousSession);
    expect(result).toEqual({
      ok: true,
      data: { user: { id: 7, login: 'mona', name: 'Mona Lisa', email: 'mona@example.com' } },
    });
  });

  test('verifies the signed-in user from reviewer and participant activity', async () => {
    const reviewPull = (user: typeof mona, other: typeof linus) => ({
      ...pullRaw,
      reviewers: [{ user, role: 'REVIEWER' }, { user: other, role: 'REVIEWER' }],
    });
    const participantPull = (user: typeof mona, other: typeof linus) => ({
      ...pullRaw,
      participants: [{ user, role: 'PARTICIPANT' }, { user: other, role: 'PARTICIPANT' }],
    });
    const extra = { id: 11, name: 'grace', slug: 'grace', displayName: 'Grace' };
    const { provider, requests } = providerFor((request) => {
      if (request.path !== '/rest/api/1.0/dashboard/pull-requests') return json({ message: 'unexpected path' }, 500);
      if (request.query?.role === 'AUTHOR') return json({ values: [], isLastPage: true });
      if (request.query?.role === 'REVIEWER') return json({ values: [reviewPull(mona, linus)], isLastPage: true });
      if (request.query?.role === 'PARTICIPANT') {
        return json({ values: [participantPull(mona, linus), participantPull(mona, extra)], isLastPage: true });
      }
      return json({ message: 'unexpected role' }, 500);
    });
    const result = await call(provider, 'auth.verify', {}, anonymousSession);
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.data as { user: { login: string } }).user.login).toBe('mona');
    expect(new Set(requests.map((request) => request.query?.role))).toEqual(new Set(['AUTHOR', 'REVIEWER', 'PARTICIPANT']));
  });

  test('builds the pull request context from activities, commits, build statuses and reviewers', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5') return json(pullRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5/activities') return json({ values: activities, isLastPage: true });
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5/commits') {
        return json({
          values: [{
            id: 'c'.repeat(40),
            message: 'feat: add thing\n\ndetails',
            author: { displayName: 'Mona Lisa' },
            authorTimestamp: Date.parse('2026-01-01T00:00:00Z'),
          }],
          isLastPage: true,
        });
      }
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5/diff') return text(diffText);
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'changeRequestContext', {
      context: {},
      directory: '',
      remote: 'origin',
      number: 5,
      project: { owner: 'PROJ', name: 'repo' },
      includeDiff: true,
      includeCIDetails: true,
      includeTimeline: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as Record<string, any>;
    expect(data.identity).toEqual({ provider: providerId, instance });
    expect(data.changeRequest).toMatchObject({
      number: 5,
      title: 'Fix bug',
      state: 'open',
      head: 'feature',
      base: 'main',
      headSha: 'a'.repeat(40),
    });
    expect(data.changeRequest.author.username).toBe('Mona Lisa');
    expect(data.files).toHaveLength(1);
    expect(data.files[0]).toMatchObject({ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 });
    expect(data.files[0].patch).toStartWith('diff --git a/src/a.ts b/src/a.ts');

    expect(data.issueComments).toHaveLength(1);
    expect(data.issueComments[0]).toMatchObject({
      id: '100',
      url: `${instance}/projects/PROJ/repos/repo/pull-requests/5#comment-100`,
      body: 'Looks good',
      canUpdate: true,
      canDelete: true,
      provider: providerId,
      instance,
    });
    expect(data.issueComments[0].author).toMatchObject({ username: 'Mona Lisa', provider: providerId, instance });
    expect(data.issueComments[0].createdAt).toBe('2026-01-04T00:00:00.000Z');

    expect(data.reviewComments).toHaveLength(2);
    expect(data.reviewComments[0]).toMatchObject({
      id: '101',
      path: 'src/a.ts',
      line: 10,
      position: null,
      body: 'Nit',
      thread: { id: '101', resolved: false, resolvable: true, first: true },
    });
    expect(data.reviewComments[1]).toMatchObject({
      id: '102',
      path: 'src/a.ts',
      line: 10,
      position: null,
      body: 'Fixed',
      thread: { id: '101', resolved: false, resolvable: true, first: false },
    });

    expect(data.commits).toEqual([{
      sha: 'c'.repeat(40),
      headline: 'feat: add thing',
      authorName: 'Mona Lisa',
      committedAt: '2026-01-01T00:00:00.000Z',
      url: `${instance}/projects/PROJ/repos/repo/commits/${'c'.repeat(40)}`,
    }]);
    expect(data.commitsComplete).toBe(true);

    expect(data.ci.summary).toEqual({
      state: 'pending',
      total: 2,
      success: 1,
      failure: 0,
      pending: 1,
      inProgress: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(data.ci.runs).toHaveLength(2);
    expect(data.ci.runs[0]).toMatchObject({
      id: 'ci-0',
      name: 'Build',
      status: 'completed',
      conclusion: 'success',
      detailsUrl: 'https://ci.example.com/1',
      output: { summary: 'passed' },
    });
    expect(data.ci.runs[1]).toMatchObject({ id: 'tests-1', name: 'Tests', status: 'in_progress', conclusion: null });

    expect(data.reviewers.map((user: { username: string }) => user.username)).toEqual(['Linus', 'Ada']);
    expect(data.reviewerStates).toEqual([
      { user: expect.objectContaining({ username: 'Linus' }), state: 'approved' },
      { user: expect.objectContaining({ username: 'Ada' }), state: 'pending' },
    ]);
    expect(data.reviews).toEqual([{
      id: 'review-201',
      state: 'approved',
      author: { login: 'Linus' },
      submittedAt: '2026-01-05T00:00:00.000Z',
    }]);
    expect(data.verdicts).toEqual([{
      state: 'approved',
      author: expect.objectContaining({ username: 'Linus' }),
      createdAt: '2026-01-05T00:00:00.000Z',
      url: `${instance}/projects/PROJ/repos/repo/pull-requests/5#activity-201`,
    }]);
  });

  test('omits CI runs when check details were not asked for', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5') return json(pullRaw);
      if (request.path.endsWith('/pull-requests/5/activities')) return json({ values: [], isLastPage: true });
      if (request.path.endsWith('/pull-requests/5/commits')) return json({ values: [], isLastPage: true });
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'changeRequestContext', {
      context: {},
      directory: '',
      remote: 'origin',
      number: 5,
      project: { owner: 'PROJ', name: 'repo' },
      includeDiff: false,
      includeCIDetails: false,
      includeTimeline: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as Record<string, any>;
    expect(data.files).toEqual([]);
    expect(data.commits).toEqual([]);
    expect(data.commitsComplete).toBe(true);
    expect(data.ci.summary.state).toBe('pending');
    expect(data.ci.runs).toBeUndefined();
  });

  test('resolves a branch pull request and carries its CI summary', async () => {
    const { provider, remoteCalls } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests') {
        expect(request.query).toMatchObject({ at: 'refs/heads/feature', state: 'OPEN', limit: '1' });
        return json({ values: [pullRaw], isLastPage: true });
      }
      if (request.path === `${repoPath}/branches/default`) return json({ displayId: 'main' });
      if (request.path === `${pullPath}/merge`) return json({ canMerge: true, conflicted: false, outcome: 'CLEAN' });
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'changeRequestStatus', {
      context: {},
      directory: '/repo',
      remote: 'origin',
      branch: 'feature',
      force: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as Record<string, any>;
    expect(remoteCalls).toEqual([{ directory: '/repo', remote: 'origin' }]);
    expect(data.project).toMatchObject({ owner: 'PROJ', name: 'repo', defaultBranch: 'main' });
    expect(data.branch).toBe('feature');
    expect(data.resolvedRemoteName).toBe('origin');
    expect(data.defaultBranch).toBe('main');
    expect(data.canMerge).toBe(true);
    expect(data.changeRequest).toMatchObject({
      number: 5,
      head: 'feature',
      base: 'main',
      mergeable: true,
      mergeableState: 'clean',
    });
    expect(data.ci.summary.state).toBe('pending');
  });

  test('includes CI checks in live summaries', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5') return json(pullRaw);
      if (request.path === `${pullPath}/merge`) return json({ canMerge: false, conflicted: true, outcome: 'CONFLICTED' });
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'liveSummaries', {
      refs: [{ owner: 'PROJ', repo: 'repo', number: 5 }],
      issueRefs: [],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { summaries: Array<Record<string, any>> };
    expect(data.summaries).toHaveLength(1);
    expect(data.summaries[0]).toMatchObject({
      owner: 'PROJ',
      repo: 'repo',
      number: 5,
      state: 'open',
      title: 'Fix bug',
      headSha: 'a'.repeat(40),
      base: 'main',
      mergeable: false,
      mergeableState: 'dirty',
      checks: expect.objectContaining({ state: 'pending', total: 2 }),
    });
  });

  test('resolves a pull request mutation target and rejects stale heads', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json(pullRaw);
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.resolveTarget', {
      context: mutationContext,
      kind: 'change-request-comment',
      input: { body: 'Hello' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({
      providerTarget: { owner: 'PROJ', name: 'repo', number: 5 },
      target: resolvedTarget,
    });

    const stale = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json({ ...pullRaw, fromRef: { ...pullRaw.fromRef, latestCommit: 'f'.repeat(40) } });
      return json({ message: `unexpected ${request.path}` }, 500);
    }).provider;
    const rejected = await call(stale, 'mutation.resolveTarget', {
      context: mutationContext,
      kind: 'change-request-comment',
      input: { body: 'Hello' },
    });
    expect(rejected).toEqual({
      ok: false,
      error: { message: 'The pull request headSha changed', status: 409, code: 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH' },
    });
  });

  test('posts a pull request comment with the current version', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ text: 'Hello' });
        return json({ id: 300 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/comment',
      kind: 'change-request-comment',
      input: { body: 'Hello' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: {} });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET ${pullPath}`,
      `POST ${pullPath}/comments`,
    ]);
  });

  test('sets a review verdict and posts its optional text', async () => {
    let reads = 0;
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') {
        reads += 1;
        return json(reads === 1 ? pullRaw : { ...pullRaw, version: 4 });
      }
      if (request.path === `${pullPath}/participants/mona` && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ status: 'APPROVED' });
        return json({ status: 'APPROVED' });
      }
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        expect(request.query).toEqual({ version: '4' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ text: 'LGTM' });
        return json({ id: 301 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: { verdict: 'approve', body: 'LGTM' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { commented: true } });
  });

  test('replaces the reviewer set through the pull request update', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === pullPath && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toMatchObject({
          version: 3,
          title: 'Fix bug',
          description: 'Body',
          reviewers: [{ user: { name: 'ada' } }, { user: { name: 'linus' } }],
        });
        return json({ ...pullRaw, version: 4 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/reviewers',
      kind: 'change-request-reviewers',
      input: { names: ['ada', 'linus'] },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: {} });
  });

  test('declines an open pull request', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/decline` && request.method === 'POST') {
        expect(request.query).toEqual({ version: '3' });
        return json({ ...pullRaw, state: 'DECLINED', version: 4 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/state',
      kind: 'change-request-state',
      input: { state: 'closed' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { state: 'closed' } });
  });

  test('creates a pull request', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === `${repoPath}/pull-requests` && request.method === 'POST') {
        expect(JSON.parse(request.body ?? '{}')).toEqual({
          title: 'New PR',
          description: 'Desc',
          draft: true,
          fromRef: {
            id: 'refs/heads/feature',
            repository: { slug: 'repo', project: { key: 'PROJ' } },
          },
          toRef: {
            id: 'refs/heads/main',
            repository: { slug: 'repo', project: { key: 'PROJ' } },
          },
        });
        return json({ ...pullRaw, id: 77, version: 1 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/create',
      kind: 'change-request-create',
      input: { title: 'New PR', draft: true, body: 'Desc' },
      resolved: {
        providerTarget: { owner: 'PROJ', name: 'repo' },
        target: { ...resolvedTarget, number: undefined, head: 'feature', base: 'main' },
      },
    });
    expect(result).toEqual({ ok: true, data: { number: 77 } });
  });

  test('lists all active Bitbucket users across pages', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/users') {
        if (request.query?.start === '1000') {
          expect(request.query).toEqual({ limit: '1000', start: '1000' });
          return json({
            values: [ada, { id: 11, name: 'bot', type: 'SERVICE' }],
            isLastPage: true,
          });
        }
        expect(request.query).toEqual({ limit: '1000' });
        return json({
          values: [linus, { id: 10, name: 'inactive', active: false }],
          isLastPage: false,
          nextPageStart: 1000,
        });
      }
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'listReviewerCandidates', {
      context: {},
      directory: '/repo',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result).toEqual({
      ok: true,
      data: [
        { id: 'ada', login: 'Ada · ada' },
        { id: 'linus', login: 'Linus · linus' },
      ],
    });
    expect(requests).toHaveLength(2);
  });

  test('merges with the repository strategy selected for the requested method', async () => {
    let pullReads = 0;
    const mergeSettings = {
      mergeConfig: {
        defaultStrategy: { id: 'squash', enabled: true },
        strategies: [
          { id: 'no-ff', enabled: true },
          { id: 'squash', enabled: true },
          { id: 'rebase-no-ff', enabled: false },
        ],
      },
    };
    const { provider, requests } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') {
        pullReads += 1;
        return json(pullReads === 1 ? pullRaw : { ...pullRaw, state: 'MERGED', version: 4 });
      }
      if (request.path === `${repoPath}/settings/pull-requests` && request.method === 'GET') return json(mergeSettings);
      if (request.path === `${pullPath}/merge` && request.method === 'POST') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ version: 3, strategyId: 'squash' });
        return json({ ...pullRaw, state: 'MERGED', version: 4 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/merge',
      kind: 'change-request-merge',
      input: { method: 'squash' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { merged: true } });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET ${pullPath}`,
      `GET ${repoPath}/settings/pull-requests`,
      `POST ${pullPath}/merge`,
      `GET ${pullPath}`,
    ]);
  });

  test('refuses a merge method the repository does not enable', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${repoPath}/settings/pull-requests` && request.method === 'GET') {
        return json({
          mergeConfig: {
            defaultStrategy: { id: 'squash', enabled: true },
            strategies: [{ id: 'squash', enabled: true }, { id: 'rebase-no-ff', enabled: false }],
          },
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/merge',
      kind: 'change-request-merge',
      input: { method: 'rebase' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'The repository does not enable the "rebase" merge method', status: 422 },
    });
  });

  test('marks a draft pull request ready', async () => {
    const draftPull = { ...pullRaw, draft: true };
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(draftPull);
      if (request.path === pullPath && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toMatchObject({ draft: false, title: 'Fix bug', description: 'Body' });
        return json({ ...pullRaw, draft: false });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/ready',
      kind: 'change-request-ready',
      input: {},
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { ready: true } });
  });

  test('updates and deletes a comment after checking it belongs to the pull request', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === `${pullPath}/activities`) return json({ values: activities, isLastPage: true });
      if (request.path === `${pullPath}/comments/100` && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '5' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ text: 'Edited', version: 5 });
        return json({ id: 100, version: 6, text: 'Edited' });
      }
      if (request.path === `${pullPath}/comments/100` && request.method === 'DELETE') {
        expect(request.query).toEqual({ version: '5' });
        return { status: 204, headers: {}, body: '' };
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const updated = await call(provider, 'mutation.perform', {
      route: '/pr/comment/update',
      kind: 'change-request-comment-update',
      input: { commentId: '100', body: 'Edited' },
      resolved: mutationResolved,
    });
    expect(updated).toEqual({ ok: true, data: {} });
    const deleted = await call(provider, 'mutation.perform', {
      route: '/pr/comment/delete',
      kind: 'change-request-comment-delete',
      input: { commentId: '100' },
      resolved: mutationResolved,
    });
    expect(deleted).toEqual({ ok: true, data: {} });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET ${pullPath}/activities`,
      `PUT ${pullPath}/comments/100`,
      `GET ${pullPath}/activities`,
      `DELETE ${pullPath}/comments/100`,
    ]);
  });

  test('replies to and resolves an inline thread', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === `${pullPath}/activities`) return json({ values: activities, isLastPage: true });
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ text: 'Reply', parent: { id: 101 } });
        return json({ id: 400 });
      }
      if (request.path === `${pullPath}/comments/101` && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '7' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ version: 7, threadResolved: true });
        return json({ id: 101, version: 8, threadResolved: true });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const reply = await call(provider, 'mutation.perform', {
      route: '/pr/thread/reply',
      kind: 'change-request-thread-reply',
      input: { threadId: '101', body: 'Reply' },
      resolved: mutationResolved,
    });
    expect(reply).toEqual({ ok: true, data: {} });
    const resolved = await call(provider, 'mutation.perform', {
      route: '/pr/thread/resolve',
      kind: 'change-request-thread-resolve',
      input: { threadId: '101', resolved: true },
      resolved: mutationResolved,
    });
    expect(resolved).toEqual({ ok: true, data: {} });
  });

  test('converts an open pull request to draft', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === pullPath && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toMatchObject({ draft: true, title: 'Fix bug', description: 'Body' });
        return json({ ...pullRaw, draft: true, version: 4 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/draft',
      kind: 'change-request-draft',
      input: {},
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { draft: true } });
  });

  test('manages inline review drafts and returns existing threads in review state', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json(pullRaw);
      if (request.path === `${pullPath}/activities`) return json({ values: activities, isLastPage: true });
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const created = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment',
      kind: 'change-request-review-comment',
      input: { position: { path: 'src/a.ts', side: 'new', line: 10 }, body: 'Inline note' },
      resolved: mutationResolved,
    });
    expect(created).toEqual({ ok: true, data: {} });

    const stateInput = { context: {}, directory: '', remote: 'origin', number: 5, project: { owner: 'PROJ', name: 'repo' } };
    const state = await call(provider, 'reviewState', stateInput);
    expect(state.ok).toBe(true);
    if (!state.ok) return;
    const data = state.data as Record<string, any>;
    expect(data).toMatchObject({
      connected: true,
      viewerIsAuthor: true,
      headSha: 'a'.repeat(40),
      truncated: false,
    });
    expect(data.draft.comments).toHaveLength(1);
    expect(data.draft.comments[0]).toMatchObject({
      path: 'src/a.ts',
      side: 'new',
      line: 10,
      startLine: null,
      body: 'Inline note',
      author: { login: 'mona' },
    });
    expect(data.threads).toHaveLength(1);
    expect(data.threads[0]).toMatchObject({
      id: '101',
      path: 'src/a.ts',
      side: 'new',
      line: 10,
      startLine: null,
      resolved: false,
      canReply: true,
      canResolve: true,
    });
    expect(data.threads[0].comments).toHaveLength(2);

    const commentId = String(data.draft.comments[0].id);
    const updated = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment/update',
      kind: 'change-request-review-comment-update',
      input: { commentId, body: 'Edited note' },
      resolved: mutationResolved,
    });
    expect(updated).toEqual({ ok: true, data: {} });
    const afterUpdate = await call(provider, 'reviewState', stateInput);
    expect(afterUpdate.ok).toBe(true);
    if (afterUpdate.ok) expect((afterUpdate.data as Record<string, any>).draft.comments[0].body).toBe('Edited note');

    const deleted = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment/delete',
      kind: 'change-request-review-comment-delete',
      input: { commentId },
      resolved: mutationResolved,
    });
    expect(deleted).toEqual({ ok: true, data: {} });
    const afterDelete = await call(provider, 'reviewState', stateInput);
    expect(afterDelete.ok).toBe(true);
    if (afterDelete.ok) expect((afterDelete.data as Record<string, any>).draft).toBeNull();
  });

  test('publishes draft inline comments when submitting a review', async () => {
    const posted: Array<Record<string, any>> = [];
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/diff`) return text(diffText);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        posted.push(JSON.parse(request.body ?? '{}') as Record<string, any>);
        return json({ id: 500 + posted.length });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const created = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment',
      kind: 'change-request-review-comment',
      input: { position: { path: 'src/a.ts', side: 'new', line: 1 }, body: 'Inline note' },
      resolved: mutationResolved,
    });
    expect(created).toEqual({ ok: true, data: {} });
    const review = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: { verdict: 'comment', body: 'Summary note' },
      resolved: mutationResolved,
    });
    expect(review).toEqual({ ok: true, data: { commented: true } });
    expect(posted).toEqual([
      {
        text: 'Inline note',
        anchor: { path: 'src/a.ts', line: 1, lineType: 'ADDED', fileType: 'TO' },
      },
      { text: 'Summary note' },
    ]);
  });

  test('resolves create targets and preserves replay targets', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const createContext = {
      ...mutationContext,
      target: { project: { owner: 'PROJ', name: 'repo' }, head: 'feature', base: 'main' },
    };
    const created = await call(provider, 'mutation.resolveTarget', {
      context: createContext,
      kind: 'change-request-create',
      input: { title: 'New PR', draft: false, remote: 'origin' },
    });
    expect(created).toEqual({
      ok: true,
      data: {
        providerTarget: { owner: 'PROJ', name: 'repo' },
        target: {
          repositoryId: 'repo-id',
          bindingRevision: 1,
          primaryRemote: 'origin',
          project: { id: '42', owner: 'PROJ', name: 'repo' },
          head: 'feature',
          base: 'main',
        },
      },
    });

    const replayTarget = {
      repositoryId: 'old-repo',
      bindingRevision: 0,
      primaryRemote: 'origin',
      project: { id: '42', owner: 'PROJ', name: 'repo' },
      number: 9,
    };
    const replayed = await call(provider, 'mutation.resolveTarget', {
      context: mutationContext,
      kind: 'change-request-comment',
      input: { body: 'Hello' },
      replayOf: { target: replayTarget },
    });
    expect(replayed).toEqual({
      ok: true,
      data: {
        providerTarget: { owner: 'PROJ', name: 'repo', number: 9 },
        target: replayTarget,
      },
    });
  });

  test('sets request-changes without posting text when no body is given', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/participants/mona` && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ status: 'NEEDS_WORK' });
        return json({ status: 'NEEDS_WORK' });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: { verdict: 'request-changes' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { commented: false } });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET ${pullPath}`,
      `PUT ${pullPath}/participants/mona`,
    ]);
  });

  test('reconciles merge completion and reports an unapplied draft change', async () => {
    const merged = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json({ ...pullRaw, state: 'MERGED' });
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    }).provider;
    const merge = await call(merged, 'mutation.reconcile', {
      route: '/pr/merge',
      kind: 'change-request-merge',
      input: { method: 'merge' },
      resolved: mutationResolved,
    });
    expect(merge).toEqual({ ok: true, data: { state: 'succeeded', result: { merged: true } } });

    const open = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    }).provider;
    const draft = await call(open, 'mutation.reconcile', {
      route: '/pr/draft',
      kind: 'change-request-draft',
      input: {},
      resolved: mutationResolved,
    });
    expect(draft).toEqual({
      ok: true,
      data: {
        state: 'failed',
        result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' },
      },
    });
  });

  test('filters and searches pull requests across pages', async () => {
    const reviewRequested = {
      ...pullRaw,
      id: 6,
      title: 'Other PR',
      author: { user: linus, role: 'AUTHOR' },
      reviewers: [{ user: mona, role: 'REVIEWER', status: 'UNAPPROVED' }],
    };
    const mine = {
      ...pullRaw,
      id: 7,
      title: 'Mona PR',
      author: { user: mona, role: 'AUTHOR' },
      reviewers: [],
    };
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        if (request.query?.start === '100') return json({ values: [mine], isLastPage: true });
        if (request.query?.limit === '20') return json({ values: [pullRaw, reviewRequested], isLastPage: false });
        return json({ values: [pullRaw, reviewRequested], isLastPage: false, nextPageStart: 100 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const input = {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'any',
      project: { owner: 'PROJ', name: 'repo' },
    };
    const searched = await call(provider, 'listChangeRequests', { ...input, query: 'mona' });
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      const data = searched.data as { items: Array<{ number: number }>; hasMore: boolean };
      expect(data.items.map((item) => item.number)).toEqual([7]);
      expect(data.hasMore).toBe(false);
    }
    const requested = await call(provider, 'listChangeRequests', { ...input, people: 'reviewRequested' });
    expect(requested.ok).toBe(true);
    if (requested.ok) {
      const data = requested.data as { items: Array<{ number: number }>; hasMore: boolean };
      expect(data.items.map((item) => item.number)).toEqual([6]);
      expect(data.hasMore).toBe(false);
    }
    const fast = await call(provider, 'listChangeRequests', input);
    expect(fast.ok).toBe(true);
    if (fast.ok) {
      const data = fast.data as { items: Array<{ number: number }>; page: number; hasMore: boolean };
      expect(data.items.map((item) => item.number)).toEqual([5, 6]);
      expect(data.hasMore).toBe(true);
    }
    expect(requests.some((request) => request.query?.limit === '20' && request.query?.start === '0')).toBe(true);
  });

  test('paginates project branches', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === `${repoPath}/branches`) {
        if (request.query?.start === '100') return json({ values: [{ displayId: 'feature' }], isLastPage: true });
        expect(request.query).toEqual({ limit: '100' });
        return json({ values: [{ displayId: 'main' }], isLastPage: false, nextPageStart: 100 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'projectBranches', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result).toEqual({ ok: true, data: ['main', 'feature'] });
  });

  test('rejects writes the slice does not implement', async () => {
    const { provider, requests } = providerFor(() => json({ message: 'should not reach Bitbucket' }, 500));
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/review/dismiss',
      kind: 'change-request-review-dismiss',
      input: { reviewId: '1' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'change-request-review-dismiss is not a write this Bitbucket provider offers', status: 501, code: 'UNSUPPORTED' },
    });
    expect(requests).toHaveLength(0);
  });
});
