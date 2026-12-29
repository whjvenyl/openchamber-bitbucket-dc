import { describe, expect, test } from 'bun:test';

import {
  activities,
  ada,
  anonymousSession,
  call,
  diffText,
  instance,
  json,
  linus,
  mona,
  providerFor,
  providerId,
  pullPath,
  pullRaw,
  repoPath,
  repoRaw,
  statuses,
  text,
} from './provider-test-fixtures.ts';

describe('Bitbucket source-control provider — reads', () => {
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
});
