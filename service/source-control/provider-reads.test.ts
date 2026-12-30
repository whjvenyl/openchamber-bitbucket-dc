import { describe, expect, test } from 'bun:test';
import { sourceControlProviderSchemasV1 } from '@openchamber/sdk/schemas';

import {
  activities,
  ada,
  anonymousSession,
  baseSession,
  call,
  diffText,
  instance,
  json,
  linus,
  mona,
  mutationResolved,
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
  test('verifies the signed-in user from merged authored activity', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path !== '/rest/api/1.0/dashboard/pull-requests') return json({ message: 'unexpected path' }, 500);
      if (request.query?.role === 'AUTHOR' && request.query?.state === 'MERGED') return json({ values: [pullRaw], isLastPage: true });
      return json({ values: [], isLastPage: true });
    });
    const result = await call(provider, 'auth.verify', {}, anonymousSession);
    expect(result).toEqual({
      ok: true,
      data: { user: { id: 7, login: 'mona', name: 'Mona Lisa', email: 'mona@example.com' } },
    });
    expect(requests.filter((request) => request.query?.role === 'AUTHOR').map((request) => request.query?.state).sort()).toEqual([
      'DECLINED',
      'MERGED',
      'OPEN',
    ]);
  });
  test('verifies the signed-in user from merged reviewer and declined participant activity', async () => {
    const reviewPull = {
      ...pullRaw,
      reviewers: [{ user: mona, role: 'REVIEWER' }, { user: linus, role: 'REVIEWER' }],
    };
    const participantOpen = {
      ...pullRaw,
      participants: [{ user: mona, role: 'PARTICIPANT' }, { user: linus, role: 'PARTICIPANT' }],
    };
    const extra = { id: 11, name: 'grace', slug: 'grace', displayName: 'Grace' };
    const participantDeclined = {
      ...pullRaw,
      participants: [{ user: mona, role: 'PARTICIPANT' }, { user: extra, role: 'PARTICIPANT' }],
    };
    const { provider, requests } = providerFor((request) => {
      if (request.path !== '/rest/api/1.0/dashboard/pull-requests') return json({ message: 'unexpected path' }, 500);
      if (request.query?.role === 'REVIEWER' && request.query?.state === 'MERGED') {
        return json({ values: [reviewPull], isLastPage: true });
      }
      if (request.query?.role === 'PARTICIPANT' && request.query?.state === 'OPEN') {
        return json({ values: [participantOpen], isLastPage: true });
      }
      if (request.query?.role === 'PARTICIPANT' && request.query?.state === 'DECLINED') {
        return json({ values: [participantDeclined], isLastPage: true });
      }
      return json({ values: [], isLastPage: true });
    });
    const result = await call(provider, 'auth.verify', {}, anonymousSession);
    expect(result.ok).toBe(true);
    if (result.ok) expect((result.data as { user: { login: string } }).user.login).toBe('mona');
    const queried = requests.map((request) => `${request.query?.role}:${request.query?.state}`);
    expect(queried).toContain('REVIEWER:MERGED');
    expect(queried).toContain('PARTICIPANT:OPEN');
    expect(queried).toContain('PARTICIPANT:DECLINED');
  });
  test('fails cleanly when dashboard activity cannot identify the user', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/dashboard/pull-requests') return json({ values: [], isLastPage: true });
      return json({ message: 'unexpected path' }, 500);
    });
    const result = await call(provider, 'auth.verify', {}, anonymousSession);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({ status: 502, code: 'NO_USER' });
    expect(result.error.message).toContain('no authored, reviewed or participated pull request');
    expect(result.error.message).toContain('X-AUSERNAME');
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
  test('returns Jira references in change request context only when requested', async () => {
    const jiraPull = {
      ...pullRaw,
      title: 'Fix PROJ-7',
      description: 'See https://jira.example.com/browse/PROJ-8.',
      fromRef: { ...pullRaw.fromRef, displayId: 'feature/PROJ-6' },
    };
    let settingsReads = 0;
    const { provider } = providerFor((request) => {
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo') return json(repoRaw);
      if (request.path === '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5') return json(jiraPull);
      if (request.path.endsWith('/pull-requests/5/activities')) return json({ values: [], isLastPage: true });
      if (request.path.endsWith('/pull-requests/5/commits')) return json({ values: [], isLastPage: true });
      if (request.path.startsWith('/rest/build-status/1.0/commits/')) return json({ values: [], isLastPage: true });
      return json({ message: `unexpected ${request.path}` }, 500);
    }, undefined, {
      readSettings: async () => {
        settingsReads += 1;
        return { 'jira-url': 'https://jira.example.com', 'jira-projects': 'PROJ' };
      },
    });
    const input = {
      context: {},
      directory: '',
      remote: 'origin',
      number: 5,
      project: { owner: 'PROJ', name: 'repo' },
      includeDiff: false,
      includeCIDetails: false,
      includeTimeline: false,
    };
    const plain = await call(provider, 'changeRequestContext', input);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect((plain.data as Record<string, unknown>).references).toBeUndefined();
    expect(settingsReads).toBe(0);

    const linked = await call(provider, 'changeRequestContext', { ...input, includeReferences: true });
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;
    expect((linked.data as Record<string, unknown>).references).toEqual([
      { kind: 'issue', number: 8, url: 'https://jira.example.com/browse/PROJ-8', createdAt: null, title: 'PROJ-8', repo: 'PROJ' },
      { kind: 'issue', number: 6, url: 'https://jira.example.com/browse/PROJ-6', createdAt: null, title: 'PROJ-6', repo: 'PROJ' },
      { kind: 'issue', number: 7, url: 'https://jira.example.com/browse/PROJ-7', createdAt: null, title: 'PROJ-7', repo: 'PROJ' },
    ]);
    const parsed = sourceControlProviderSchemasV1.data.changeRequestContext.safeParse(linked.data);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.references).toHaveLength(3);
    expect(settingsReads).toBe(1);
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
  test('filters created and assigned pull requests and rejects people filters without a login', async () => {
    const reviewRequested = {
      ...pullRaw,
      id: 6,
      title: 'Review requested',
      author: { user: linus, role: 'AUTHOR' },
      reviewers: [{ user: mona, role: 'REVIEWER', status: 'UNAPPROVED' }],
    };
    const participant = {
      ...pullRaw,
      id: 7,
      title: 'Participant',
      author: { user: linus, role: 'AUTHOR' },
      reviewers: [],
      participants: [{ user: { id: 12, slug: 'mona', displayName: 'Mona' }, role: 'PARTICIPANT' }],
    };
    const unrelated = {
      ...pullRaw,
      id: 8,
      title: 'Unrelated',
      author: { user: linus, role: 'AUTHOR' },
      reviewers: [{ user: ada, role: 'REVIEWER', status: 'UNAPPROVED' }],
    };
    const values = [pullRaw, reviewRequested, participant, unrelated];
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) return json({ values, isLastPage: true });
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const input = {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      query: '',
      people: 'any',
    };
    const list = async (people: string) => {
      const result = await call(provider, 'listChangeRequests', { ...input, people });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('list failed');
      return result.data as { items: Array<{ number: number }>; hasMore: boolean };
    };
    expect((await list('created')).items.map((item) => item.number)).toEqual([5]);
    expect((await list('reviewRequested')).items.map((item) => item.number)).toEqual([6]);
    const assigned = await list('assigned');
    expect(assigned.items.map((item) => item.number)).toEqual([6, 7]);
    expect(assigned.hasMore).toBe(false);

    const anonymous = await call(provider, 'listChangeRequests', { ...input, people: 'created' }, anonymousSession);
    expect(anonymous).toEqual({ ok: true, data: { items: [], page: 1, hasMore: false } });
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`).every((request) => request.query?.limit === '100')).toBe(true);
  });
  test('pages filtered pull request scans across all Bitbucket pages', async () => {
    const rawPages = 6;
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        const start = Number(request.query?.start ?? '0');
        expect(request.query?.limit).toBe('100');
        const pageIndex = Math.floor(start / 100);
        const values = Array.from({ length: 100 }, (_, index) => ({
          ...pullRaw,
          id: start + index + 1,
          title: index < 4 ? `Match ${start + index}` : `Other ${start + index}`,
        }));
        const last = pageIndex >= rawPages - 1;
        return json({
          values,
          isLastPage: last,
          ...(last ? {} : { nextPageStart: start + 100 }),
        });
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
      query: 'match',
    };
    const scans = () => requests.filter((request) => request.path === `${repoPath}/pull-requests`);

    const first = await call(provider, 'listChangeRequests', input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const firstData = first.data as { items: Array<{ number: number }>; page: number; hasMore: boolean };
    expect(firstData.items).toHaveLength(20);
    expect(firstData.items[0]?.number).toBe(1);
    expect(firstData.items[19]?.number).toBe(404);
    expect(firstData.hasMore).toBe(true);
    expect(scans().map((request) => request.query?.start)).toEqual(['0', '100', '200', '300', '400']);

    const second = await call(provider, 'listChangeRequests', { ...input, page: 2 }, { ...baseSession, handle: 'next-page-handle' });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const secondData = second.data as { items: Array<{ number: number }>; page: number; hasMore: boolean };
    expect(secondData.items.map((item) => item.number)).toEqual([501, 502, 503, 504]);
    expect(secondData.page).toBe(2);
    expect(secondData.hasMore).toBe(false);
    expect(scans().map((request) => request.query?.start)).toEqual(['0', '100', '200', '300', '400', '500']);

    const refreshed = await call(provider, 'listChangeRequests', input);
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect((refreshed.data as { items: Array<{ number: number }> }).items.map((item) => item.number))
      .toEqual(firstData.items.map((item) => item.number));
    expect(scans().map((request) => request.query?.start))
      .toEqual(['0', '100', '200', '300', '400', '500', '0', '100', '200', '300', '400']);
  });
  test('starts a filtered page from the beginning when the scan cache is missing', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        const start = Number(request.query?.start ?? '0');
        const last = start >= 200;
        const values = Array.from({ length: 10 }, (_, index) => ({
          ...pullRaw,
          id: start + index + 1,
          title: `Match ${start + index}`,
        }));
        return json({
          values,
          isLastPage: last,
          ...(last ? {} : { nextPageStart: start + 100 }),
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      page: 2,
      state: 'open',
      people: 'any',
      query: 'match',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { items: Array<{ number: number }>; page: number; hasMore: boolean };
    expect(data.items.map((item) => item.number)).toEqual([201, 202, 203, 204, 205, 206, 207, 208, 209, 210]);
    expect(data.page).toBe(2);
    expect(data.hasMore).toBe(false);
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`).map((request) => request.query?.start))
      .toEqual(['0', '100', '200']);
  });
  test('deduplicates PRs across filtered pages', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        if (request.query?.start === '100') {
          return json({
            values: [4, 5, 6, 7].map((id) => ({ ...pullRaw, id, title: `Match ${id}` })),
            isLastPage: true,
          });
        }
        return json({
          values: [1, 2, 3, 4].map((id) => ({ ...pullRaw, id, title: `Match ${id}` })),
          isLastPage: false,
          nextPageStart: 100,
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'any',
      query: 'match',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { items: Array<{ number: number }>; hasMore: boolean };
    expect(data.items.map((item) => item.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(data.hasMore).toBe(false);
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`).map((request) => request.query?.start))
      .toEqual(['0', '100']);
  });
  test('stops a filtered scan when Bitbucket does not advance the cursor', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        return json({
          values: [{ ...pullRaw, id: 1, title: 'Match 1' }],
          isLastPage: false,
          nextPageStart: 0,
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'any',
      query: 'match',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { items: Array<{ number: number }>; hasMore: boolean };
    expect(data.items.map((item) => item.number)).toEqual([1]);
    expect(data.hasMore).toBe(false);
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`)).toHaveLength(1);
  });
  test('pages people-filtered pull requests across Bitbucket pages', async () => {
    const rawPages = 6;
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        const start = Number(request.query?.start ?? '0');
        expect(request.query?.limit).toBe('100');
        const pageIndex = Math.floor(start / 100);
        const values = Array.from({ length: 100 }, (_, index) => ({
          ...pullRaw,
          id: start + index + 1,
          title: `PR ${start + index}`,
          author: { user: index < 4 ? mona : linus, role: 'AUTHOR' },
          reviewers: [],
        }));
        const last = pageIndex >= rawPages - 1;
        return json({
          values,
          isLastPage: last,
          ...(last ? {} : { nextPageStart: start + 100 }),
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const input = {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'created',
    };
    const first = await call(provider, 'listChangeRequests', input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const firstData = first.data as { items: Array<{ number: number }>; hasMore: boolean };
    expect(firstData.items).toHaveLength(20);
    expect(firstData.hasMore).toBe(true);
    const second = await call(provider, 'listChangeRequests', { ...input, page: 2 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const secondData = second.data as { items: Array<{ number: number }>; hasMore: boolean };
    expect(secondData.items.map((item) => item.number)).toEqual([501, 502, 503, 504]);
    expect(secondData.hasMore).toBe(false);
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`).map((request) => request.query?.start))
      .toEqual(['0', '100', '200', '300', '400', '500']);
  });
  test('returns an empty filtered page after scanning every Bitbucket page', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        const start = Number(request.query?.start ?? '0');
        expect(request.query?.limit).toBe('100');
        const last = start >= 200;
        return json({
          values: [{ ...pullRaw, id: start + 1, title: `Other ${start + 1}` }],
          isLastPage: last,
          ...(last ? {} : { nextPageStart: start + 100 }),
        });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'any',
      query: 'absent',
    });
    expect(result).toEqual({ ok: true, data: { items: [], page: 1, hasMore: false } });
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`).map((request) => request.query?.start))
      .toEqual(['0', '100', '200']);
  });
  test('drops unavailable pull requests from live summaries and tolerates check failures', async () => {
    const flakyPull = {
      ...pullRaw,
      id: 7,
      fromRef: { ...pullRaw.fromRef, latestCommit: 'b'.repeat(40) },
    };
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json(pullRaw);
      if (request.path === `${repoPath}/pull-requests/6`) return json({ message: 'Pull request not found' }, 404);
      if (request.path === `${repoPath}/pull-requests/7`) return json(flakyPull);
      if (request.path === `${repoPath}/pull-requests/7/merge`) return json({ message: 'Merge check unavailable' }, 503);
      if (request.path === `/rest/build-status/1.0/commits/${'b'.repeat(40)}`) return json({ message: 'Build status unavailable' }, 503);
      if (request.path === `${pullPath}/merge`) return json({ canMerge: true, conflicted: false, outcome: 'CLEAN' });
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'liveSummaries', {
      refs: [
        { owner: 'PROJ', repo: 'repo', number: 5 },
        { owner: 'PROJ', repo: 'repo', number: 6 },
        { owner: 'PROJ', repo: 'repo', number: 7 },
        null,
        ['bad'],
        { owner: 'PROJ', repo: 'repo' },
      ],
      issueRefs: [],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { summaries: Array<Record<string, any>>; issueSummaries: unknown[] };
    expect(data.issueSummaries).toEqual([]);
    expect(data.summaries).toHaveLength(2);
    expect(data.summaries[0]).toMatchObject({
      number: 5,
      mergeable: true,
      mergeableState: 'clean',
      checks: expect.objectContaining({ state: 'pending', total: 2 }),
    });
    expect(data.summaries[1]).toMatchObject({
      number: 7,
      state: 'open',
      mergeable: null,
      mergeableState: null,
      checks: null,
      headSha: 'b'.repeat(40),
    });
  });
  test('propagates a 401 from live summaries instead of dropping it', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json(pullRaw);
      if (request.path === `${repoPath}/pull-requests/6`) return json({ message: 'Unauthorized' }, 401);
      if (request.path === `${pullPath}/merge`) return json({ canMerge: true, conflicted: false, outcome: 'CLEAN' });
      if (request.path === `/rest/build-status/1.0/commits/${'a'.repeat(40)}`) return json(statuses);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'liveSummaries', {
      refs: [
        { owner: 'PROJ', repo: 'repo', number: 5 },
        { owner: 'PROJ', repo: 'repo', number: 6 },
      ],
      issueRefs: [],
    });
    expect(result).toEqual({ ok: false, error: { message: 'Unauthorized', status: 401 } });
  });
  test('stops project branch pagination after 20 pages', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === `${repoPath}/branches`) {
        const start = Number(request.query?.start ?? '0');
        expect(request.query?.limit).toBe('100');
        return json({ values: [{ displayId: `branch-${start}` }], isLastPage: false, nextPageStart: start + 100 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'projectBranches', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const branches = result.data as string[];
    expect(branches).toHaveLength(20);
    expect(branches[0]).toBe('branch-0');
    expect(branches[19]).toBe('branch-1900');
    expect(requests).toHaveLength(20);
    expect(requests.map((request) => request.query?.start)).toEqual([
      undefined,
      '100', '200', '300', '400', '500', '600', '700', '800', '900',
      '1000', '1100', '1200', '1300', '1400', '1500', '1600', '1700', '1800', '1900',
    ]);
  });
  test('turns malformed gateway answers into BAD_RESPONSE without parser crashes', async () => {
    const base = { context: {}, directory: '', remote: 'origin', project: { owner: 'PROJ', name: 'repo' } };
    const { provider } = providerFor(() => text('<html>not json</html>'));
    expect(await call(provider, 'listChangeRequests', base)).toEqual({
      ok: false,
      error: { message: 'Bitbucket returned an unreadable answer.', status: 502, code: 'BAD_RESPONSE' },
    });

    const { provider: nullPage } = providerFor(() => json(null));
    expect(await call(nullPage, 'listChangeRequests', base)).toMatchObject({
      ok: false,
      error: { status: 502, code: 'BAD_RESPONSE' },
    });

    const { provider: badValues } = providerFor(() => json({ values: 'bad', isLastPage: true }));
    expect(await call(badValues, 'projectBranches', { project: base.project })).toMatchObject({
      ok: false,
      error: { status: 502, code: 'BAD_RESPONSE' },
    });

    const { provider: badPull } = providerFor((request) => request.path === repoPath ? json(repoRaw) : json(null));
    expect(await call(badPull, 'changeRequestContext', { ...base, number: 5 })).toMatchObject({
      ok: false,
      error: { status: 502, code: 'BAD_RESPONSE' },
    });

    const { provider: redirect } = providerFor(() => json({ message: 'moved' }, 302));
    expect(await call(redirect, 'auth.probe', {})).toMatchObject({ ok: false, error: { status: 302, message: 'moved' } });
  });

  test('retries safe GET 429/503 answers with Retry-After inside the provider budget', async () => {
    let repoReads = 0;
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) {
        repoReads += 1;
        if (repoReads === 1) return json({ message: 'busy' }, 503, { 'retry-after': '0' });
        if (repoReads === 2) return json({ message: 'slow down' }, 429, { 'retry-after': '0' });
        return json(repoRaw);
      }
      if (request.path === `${repoPath}/pull-requests`) return json({ values: [], isLastPage: true });
      return json({ message: `unexpected ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result.ok).toBe(true);
    expect(repoReads).toBe(3);
    expect(requests.filter((request) => request.path === repoPath)).toHaveLength(3);
  });
  test('returns the final failure after the provider GET retry cap', async () => {
    let reads = 0;
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) {
        reads += 1;
        return json({ message: `busy ${reads}` }, 503, { 'retry-after': '0' });
      }
      return json({ message: 'unexpected' }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({ status: 503, message: 'busy 3' });
    expect(reads).toBe(3);
  });
  test('does not sleep past the remaining provider deadline for Retry-After', async () => {
    let reads = 0;
    const started = Date.now();
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) {
        reads += 1;
        return json({ message: 'slow down' }, 429, { 'retry-after': '5' });
      }
      return json({ message: 'unexpected' }, 500);
    }, undefined, { timeoutFor: () => 150 });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({ status: 429, message: 'slow down' });
    expect(reads).toBe(1);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
  test('times out a multi-page filtered scan at the shared deadline', async () => {
    let scans = 0;
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        scans += 1;
        if (scans === 1) return json({ values: [{ ...pullRaw, id: 1, title: 'Match 1' }], isLastPage: false, nextPageStart: 100 });
        return new Promise(() => {});
      }
      return json({ message: 'unexpected' }, 500);
    }, undefined, { timeoutFor: () => 100 });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      page: 1,
      state: 'open',
      people: 'any',
      query: 'match',
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'Bitbucket did not answer in time.', status: 504, code: 'TIMEOUT' },
    });
    expect(scans).toBe(2);
  });
  test('times out a provider method before the host deadline', async () => {
    const { provider } = providerFor(() => new Promise(() => {}), undefined, { timeoutFor: () => 100 });
    const result = await call(provider, 'listChangeRequests', {
      context: {},
      directory: '',
      remote: 'origin',
      project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'Bitbucket did not answer in time.', status: 504, code: 'TIMEOUT' },
    });
  });
  test('does not retry a write that answers 503', async () => {
    let writes = 0;
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        writes += 1;
        return json({ message: 'busy' }, 503, { 'retry-after': '0' });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/comment',
      kind: 'change-request-comment',
      input: { body: 'Hello' },
      resolved: mutationResolved,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({ status: 503, message: 'busy' });
    expect(writes).toBe(1);
  });
  test('drops malformed page entries and stops on an unusable next cursor', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === `${repoPath}/pull-requests`) {
        return json({ values: [null, 'broken', pullRaw, { id: 'bad' }], isLastPage: false, nextPageStart: null });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'listChangeRequests', {
      context: {}, directory: '', remote: 'origin', project: { owner: 'PROJ', name: 'repo' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.data as { items: Array<{ number: number; title: string }>; hasMore: boolean };
    expect(data.items).toEqual([expect.objectContaining({ number: 5, title: 'Fix bug' })]);
    expect(data.hasMore).toBe(false);
    expect(requests.filter((request) => request.path === `${repoPath}/pull-requests`)).toHaveLength(1);
  });
});
