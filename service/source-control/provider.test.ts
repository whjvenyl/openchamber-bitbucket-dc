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
      text: 'Looks good',
      author: mona,
      createdDate: Date.parse('2026-01-04T00:00:00Z'),
    },
  },
  {
    action: 'COMMENTED',
    comment: {
      id: 101,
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
    expect(data.changeRequest.author.username).toBe('mona');
    expect(data.files).toHaveLength(1);
    expect(data.files[0]).toMatchObject({ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1 });
    expect(data.files[0].patch).toStartWith('diff --git a/src/a.ts b/src/a.ts');

    expect(data.issueComments).toHaveLength(1);
    expect(data.issueComments[0]).toMatchObject({
      id: '100',
      url: `${instance}/projects/PROJ/repos/repo/pull-requests/5#comment-100`,
      body: 'Looks good',
      canUpdate: false,
      canDelete: false,
      provider: providerId,
      instance,
    });
    expect(data.issueComments[0].author).toMatchObject({ username: 'mona', provider: providerId, instance });
    expect(data.issueComments[0].createdAt).toBe('2026-01-04T00:00:00.000Z');

    expect(data.reviewComments).toHaveLength(2);
    expect(data.reviewComments[0]).toMatchObject({ id: '101', path: 'src/a.ts', line: 10, position: null, body: 'Nit' });
    expect(data.reviewComments[1]).toMatchObject({ id: '102', path: 'src/a.ts', line: 10, position: null, body: 'Fixed' });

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

    expect(data.reviewers.map((user: { username: string }) => user.username)).toEqual(['linus', 'ada']);
    expect(data.reviewerStates).toEqual([
      { user: expect.objectContaining({ username: 'linus' }), state: 'approved' },
      { user: expect.objectContaining({ username: 'ada' }), state: 'pending' },
    ]);
    expect(data.reviews).toEqual([{
      id: 'review-201',
      state: 'approved',
      author: { login: 'linus' },
      submittedAt: '2026-01-05T00:00:00.000Z',
    }]);
    expect(data.verdicts).toEqual([{
      state: 'approved',
      author: expect.objectContaining({ username: 'linus' }),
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
    expect(data.project).toMatchObject({ owner: 'PROJ', name: 'repo' });
    expect(data.branch).toBe('feature');
    expect(data.resolvedRemoteName).toBe('origin');
    expect(data.changeRequest).toMatchObject({ number: 5, head: 'feature', base: 'main' });
    expect(data.ci.summary.state).toBe('pending');
  });

  test('includes CI checks in live summaries', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5') return json(pullRaw);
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
      checks: expect.objectContaining({ state: 'pending', total: 2 }),
    });
  });

  test('rejects mutations while the provider is read-only', async () => {
    const { provider, requests } = providerFor(() => json({ message: 'should not reach Bitbucket' }, 500));
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/comment',
      kind: 'change-request-comment',
      input: { body: 'Hello' },
      resolved: {
        providerTarget: { owner: 'PROJ', name: 'repo', number: 5 },
        target: {
          repositoryId: 'repo-id',
          bindingRevision: 1,
          primaryRemote: 'origin',
          project: { id: '42', owner: 'PROJ', name: 'repo' },
          number: 5,
        },
      },
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'This Bitbucket provider is read-only.', status: 501, code: 'UNSUPPORTED' },
    });
    expect(requests).toHaveLength(0);
  });
});
