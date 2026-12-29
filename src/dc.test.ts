import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { createDcApi } from './dc.ts';
import { BitbucketError } from './core.ts';

const origin = 'https://bitbucket.example.com';
const repo = { instance: { kind: 'dc' as const, origin }, owner: 'PROJ', slug: 'repo' };
const repoRaw = { slug: 'repo', id: 42, project: { key: 'PROJ', id: 1 } };
const mona = { name: 'mona', slug: 'mona', displayName: 'Mona Lisa' };
const linus = { name: 'linus', slug: 'linus', displayName: 'Linus' };
const ada = { name: 'ada', slug: 'ada', displayName: 'Ada' };
const basePull = (id: number, title: string, author = linus, reviewers: unknown[] = []) => ({
  id,
  version: 2,
  title,
  description: '',
  state: 'OPEN',
  draft: false,
  createdDate: Date.parse('2026-01-01T00:00:00Z'),
  updatedDate: Date.parse('2026-01-02T00:00:00Z'),
  author: { user: author, role: 'AUTHOR' },
  reviewers: reviewers.map((user) => ({ user, role: 'REVIEWER', status: 'UNAPPROVED' })),
  fromRef: { id: 'refs/heads/feature', displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { id: 'refs/heads/main', displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
  properties: { commentCount: 1, openTaskCount: 0 },
});

const service = (handler: (method: string, path: string, body: Record<string, any>) => { status: number; body: string }) => {
  const requests: Array<{ method: string; path: string; body: Record<string, any> }> = [];
  const host = {
    serviceRequest: async (request: { method: string; path: string; body?: string }) => {
      if (request.path === '/image') {
        const body = JSON.parse(request.body ?? '{}') as Record<string, any>;
        requests.push({ method: 'IMAGE', path: '/image', body });
        return { status: 200, body: JSON.stringify({ dataUrl: 'data:image/png;base64,cG5n' }) };
      }
      const body = JSON.parse(request.body ?? '{}') as Record<string, any>;
      const call = { method: String(body.method ?? 'GET'), path: String(body.path ?? ''), body };
      requests.push(call);
      return handler(call.method, call.path, call.body);
    },
  } as unknown as HostClient;
  const wire = (status: number, body?: unknown, headers?: Record<string, string>) => ({
    status: 200,
    body: JSON.stringify({
      status,
      body: body === undefined ? '' : JSON.stringify(body),
      ...(headers ? { headers } : {}),
    }),
  });
  return { api: createDcApi(host), requests, wire };
};

describe('panel Data Center API', () => {
  test('resolves and caches the signed-in user from X-AUSERNAME', async () => {
    const app = service((_method, path) => {
      if (path.endsWith('/application-properties')) return app.wire(200, {}, { 'x-ausername': 'mona' });
      if (path === '/rest/api/1.0/users/mona') return app.wire(200, mona);
      throw new Error(`unexpected ${path}`);
    });
    expect(await app.api.me(repo)).toEqual({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
    await app.api.me(repo);
    expect(app.requests.map((request) => request.path)).toEqual([
      '/rest/api/1.0/application-properties',
      '/rest/api/1.0/users/mona',
    ]);
  });

  test('maps repository metadata, merge checks and strategies', async () => {
    const app = service((_method, path) => {
      if (path.endsWith('/repos/repo')) return app.wire(200, repoRaw);
      if (path.endsWith('/branches/default')) return app.wire(200, { displayId: 'main' });
      if (path.endsWith('/settings/pull-requests')) {
        return app.wire(200, {
          mergeConfig: {
            defaultStrategy: { id: 'squash' },
            strategies: [{ id: 'no-ff', enabled: true }, { id: 'squash', enabled: true }],
          },
        });
      }
      if (path.endsWith('/merge')) {
        return app.wire(200, {
          canMerge: false,
          conflicted: true,
          vetoes: [{ summaryMessage: 'Needs approval', detailedMessage: 'Two reviewers required' }],
        });
      }
      throw new Error(`unexpected ${path}`);
    });
    expect(await app.api.repository(repo)).toEqual({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
    expect(await app.api.mergeStrategies(repo, 'main')).toEqual({ strategies: ['merge_commit', 'squash'], fallback: 'squash' });
    expect(await app.api.mergeCheck(repo, 5)).toMatchObject({
      canMerge: false,
      conflicted: true,
      blockers: [
        { title: 'The branches conflict and must be resolved first.' },
        { title: 'Needs approval', detail: 'Two reviewers required' },
      ],
    });
  });

  test('lists, filters and searches pull requests with counts', async () => {
    const app = service((_method, path) => {
      if (path.endsWith('/application-properties')) return app.wire(200, {}, { 'x-ausername': 'mona' });
      if (path === '/rest/api/1.0/users/mona') return app.wire(200, mona);
      if (path.endsWith('/pull-requests')) {
        return app.wire(200, {
          values: [
            basePull(5, 'Fix bug', mona),
            basePull(6, 'Review me', linus, [mona]),
            basePull(7, 'Other', ada, [linus]),
          ],
        });
      }
      throw new Error(`unexpected ${path}`);
    });
    const mine = await app.api.listPullRequests(repo, 'mine', 'fix');
    expect(mine.counts).toEqual({ open: 3, mine: 1, review: 1 });
    expect(mine.prs.map((pr) => pr.id)).toEqual([5]);
    const review = await app.api.listPullRequests(repo, 'review');
    expect(review.prs.map((pr) => pr.id)).toEqual([6]);
    const open = await app.api.listPullRequests(repo, 'open');
    expect(open.prs.map((pr) => pr.id)).toEqual([5, 6, 7]);
  });

  test('flattens comment activities, drops deleted comments and marks parent tasks', async () => {
    const app = service((_method, path) => {
      if (path.endsWith('/activities')) {
        return app.wire(200, {
          values: [{
            action: 'COMMENTED',
            comment: {
              id: 1,
              version: 3,
              text: 'Root',
              author: mona,
              createdDate: Date.parse('2026-01-01T00:00:00Z'),
              severity: 'BLOCKER',
              comments: [
                { id: 2, text: 'Reply', author: linus, createdDate: Date.parse('2026-01-02T00:00:00Z') },
                { id: 3, text: 'Deleted', author: linus, createdDate: Date.parse('2026-01-02T00:00:00Z'), state: 'DELETED' },
              ],
            },
          }],
          isLastPage: true,
        });
      }
      throw new Error(`unexpected ${path}`);
    });
    const comments = await app.api.comments(repo, 5);
    expect(comments.map((comment) => [comment.id, comment.parent?.id, comment.deleted, comment.task])).toEqual([
      [1, undefined, false, true],
      [2, 1, false, undefined],
    ]);
  });

  test('merges with the mapped strategy and surfaces service failures', async () => {
    const app = service((method, path) => {
      if (method === 'GET' && path.endsWith('/pull-requests/5')) return app.wire(200, basePull(5, 'Fix bug'));
      if (method === 'POST' && path.endsWith('/pull-requests/5/merge')) return app.wire(202, {});
      throw new Error(`unexpected ${method} ${path}`);
    });
    expect(await app.api.merge(repo, 5, 'squash', false)).toEqual({ queued: true });
    expect(app.requests[1]?.body.query).toEqual({ version: '2' });
    expect(JSON.parse(app.requests[1]?.body.body)).toEqual({ version: 2, strategyId: 'squash' });

    const failing = service(() => ({ status: 500, body: JSON.stringify({ error: { code: 'NOT_CONFIGURED', message: 'Set up first' } }) }));
    await expect(failing.api.me(repo)).rejects.toMatchObject({ message: 'Set up first', status: 500, code: 'NOT_CONFIGURED' });
    await expect(failing.api.me(repo)).rejects.toBeInstanceOf(BitbucketError);
  });
});
