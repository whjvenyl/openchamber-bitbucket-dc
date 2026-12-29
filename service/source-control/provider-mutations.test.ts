import { describe, expect, test } from 'bun:test';

import {
  activities,
  call,
  json,
  mona,
  mutationContext,
  mutationResolved,
  providerFor,
  pullPath,
  pullRaw,
  repoPath,
  repoRaw,
  resolvedTarget,
} from './provider-test-fixtures.ts';

describe('Bitbucket source-control provider — mutations', () => {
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
  test('retargets a pull request to another branch', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === pullPath && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toMatchObject({
          version: 3,
          title: 'Fix bug',
          description: 'Body',
          reviewers: [{ user: { name: 'linus' } }, { user: { name: 'ada' } }],
          toRef: { id: 'refs/heads/release' },
        });
        return json({ ...pullRaw, toRef: { ...pullRaw.toRef, displayId: 'release' }, version: 4 });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/base',
      kind: 'change-request-base',
      input: { base: 'release' },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: {} });
  });
  test('rebases an open pull request with its current version', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === '/rest/git/latest/projects/PROJ/repos/repo/pull-requests/5/rebase' && request.method === 'POST') {
        expect(JSON.parse(request.body ?? '{}')).toEqual({ version: 3 });
        return json({ refChange: { fromHash: 'a'.repeat(40), toHash: 'c'.repeat(40), type: 'UPDATE' } });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/rebase',
      kind: 'change-request-rebase',
      input: { expectedHeadSha: 'a'.repeat(40) },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: {} });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `GET ${pullPath}`,
      'POST /rest/git/latest/projects/PROJ/repos/repo/pull-requests/5/rebase',
    ]);
  });
  test('refuses a rebase when the pull request head moved', async () => {
    const { provider, requests } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/rebase',
      kind: 'change-request-rebase',
      input: { expectedHeadSha: 'c'.repeat(40) },
      resolved: { ...mutationResolved, target: { ...resolvedTarget, headSha: 'c'.repeat(40) } },
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'The pull request head changed', status: 409, code: 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH' },
    });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([`GET ${pullPath}`]);
  });
  test('withdraws the signed-in reviewer decision', async () => {
    const reviewed = { ...pullRaw, reviewers: [{ user: mona, role: 'REVIEWER', status: 'APPROVED' }] };
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(reviewed);
      if (request.path === `${pullPath}/participants/mona` && request.method === 'PUT') {
        expect(request.query).toEqual({ version: '3' });
        expect(JSON.parse(request.body ?? '{}')).toEqual({ status: 'UNAPPROVED' });
        return json({ status: 'UNAPPROVED' });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/review/dismiss',
      kind: 'change-request-review-dismiss',
      input: { dismissed: true },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: {} });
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
  test('reconciles retargeting and review withdrawal', async () => {
    const reviewed = { ...pullRaw, reviewers: [{ user: mona, role: 'REVIEWER', status: 'APPROVED' }] };
    const open = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(reviewed);
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    }).provider;
    const base = await call(open, 'mutation.reconcile', {
      route: '/pr/base',
      kind: 'change-request-base',
      input: { base: 'release' },
      resolved: mutationResolved,
    });
    expect(base).toEqual({ ok: true, data: { state: 'failed', result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' } } });
    const review = await call(open, 'mutation.reconcile', {
      route: '/pr/review/dismiss',
      kind: 'change-request-review-dismiss',
      input: { dismissed: true },
      resolved: mutationResolved,
    });
    expect(review).toEqual({ ok: true, data: { state: 'failed', result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' } } });
    const landed = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') {
        return json({ ...pullRaw, toRef: { ...pullRaw.toRef, displayId: 'release' }, reviewers: [{ user: mona, role: 'REVIEWER', status: 'UNAPPROVED' }] });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    }).provider;
    const retargeted = await call(landed, 'mutation.reconcile', {
      route: '/pr/base',
      kind: 'change-request-base',
      input: { base: 'release' },
      resolved: mutationResolved,
    });
    expect(retargeted).toEqual({ ok: true, data: { state: 'succeeded', result: {} } });
    const withdrawn = await call(landed, 'mutation.reconcile', {
      route: '/pr/review/dismiss',
      kind: 'change-request-review-dismiss',
      input: { dismissed: true },
      resolved: mutationResolved,
    });
    expect(withdrawn).toEqual({ ok: true, data: { state: 'succeeded', result: {} } });
  });
  test('leaves an interrupted rebase outcome unknown', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') {
        return json({ ...pullRaw, fromRef: { ...pullRaw.fromRef, latestCommit: 'c'.repeat(40) } });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const result = await call(provider, 'mutation.reconcile', {
      route: '/pr/rebase',
      kind: 'change-request-rebase',
      input: { expectedHeadSha: 'a'.repeat(40) },
      resolved: mutationResolved,
    });
    expect(result).toEqual({ ok: true, data: { state: 'outcome-unknown' } });
  });
  test('rejects writes the slice does not implement', async () => {
    const { provider, requests } = providerFor(() => json({ message: 'should not reach Bitbucket' }, 500));
    const result = await call(provider, 'mutation.perform', {
      route: '/pr/update-branch',
      kind: 'change-request-update-branch',
      input: { expectedHeadSha: 'a'.repeat(40) },
      resolved: mutationResolved,
    });
    expect(result).toEqual({
      ok: false,
      error: { message: 'change-request-update-branch is not a write this Bitbucket provider offers', status: 501, code: 'UNSUPPORTED' },
    });
    expect(requests).toHaveLength(0);
  });
});
