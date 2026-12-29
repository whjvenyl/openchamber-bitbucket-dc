import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { createApi } from './api.ts';
import { createProviderApi } from './provider-api.ts';
import type { Comment, PullRequest, Repo } from '../shared/panel-types.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const repo: Repo = { instance: { kind: 'dc', origin }, owner: 'PROJ', slug: 'repo' };
const pr: PullRequest = {
  id: 5,
  title: 'Fix bug',
  description: '',
  state: 'OPEN',
  draft: false,
  author: { id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' },
  source: { branch: { name: 'feature' }, commit: { hash: 'a'.repeat(40) } },
  destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
  reviewers: [],
  participants: [],
  comment_count: 0,
  task_count: 0,
  close_source_branch: false,
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: '2026-01-02T00:00:00.000Z',
  links: { html: { href: `${origin}/projects/PROJ/repos/repo/pull-requests/5` } },
  instance: repo.instance,
  version: 3,
};
const comment: Comment = {
  id: 10,
  content: { raw: 'Task' },
  user: { id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' },
  created_on: '2026-01-01T00:00:00.000Z',
  deleted: false,
  task: true,
  taskState: 'OPEN',
  version: 2,
};

const host = (handler: (path: string, body: any) => { status: number; body: string } | Promise<{ status: number; body: string }>) => {
  const calls: Array<{ path: string; body: any }> = [];
  const client = {
    serviceRequest: async (request: { path: string; body?: string }) => {
      const body = request.body ? JSON.parse(request.body) : undefined;
      calls.push({ path: request.path, body });
      return handler(request.path, body);
    },
  } as unknown as HostClient;
  return { client, calls };
};

const ok = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });

describe('provider-backed panel guest API', () => {
  test('dispatches panel actions and maps merge checks, images and dashboard sources', async () => {
    const app = host((path, body) => {
      if (path === '/panel') {
        if (body.action === 'listPullRequests') return ok({ prs: [pr], counts: { open: 1, mine: 1, review: 0 } });
        if (body.action === 'mergeCheck') return ok({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval', detailedMessage: '2 required' }] });
        if (body.action === 'dashboard') return ok([pr]);
        if (body.action === 'merge') return ok({ queued: true });
        if (body.action === 'me') return ok({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
        return ok({});
      }
      if (path === '/image') return ok({ dataUrl: 'data:image/png;base64,cG5n' });
      return { status: 404, body: '{"error":{"code":"NOT_FOUND","message":"missing"}}' };
    });
    const api = createProviderApi(app.client);
    const list = await api.listPullRequests(repo, 'mine', 'fix');
    expect(list.prs.map((entry) => entry.id)).toEqual([5]);
    expect(app.calls[0]).toEqual({
      path: '/panel',
      body: { action: 'listPullRequests', repo, filter: 'mine', search: 'fix' },
    });
    expect(await api.mergeCheck(repo, 5)).toEqual({
      canMerge: false,
      conflicted: true,
      blockers: [
        { title: 'The branches conflict and must be resolved first.' },
        { title: 'Needs approval', detail: '2 required' },
      ],
    });
    expect(await api.image('https://bitbucket.example.com/bitbucket/raw/a.png')).toBe('data:image/png;base64,cG5n');
    await api.image('https://bitbucket.example.com/bitbucket/raw/a.png');
    expect(app.calls.filter((call) => call.path === '/image')).toHaveLength(1);
    const sources = await api.accountSources(origin);
    expect(sources[0]?.label).toBe('bitbucket.example.com/bitbucket');
    expect(await sources[0]?.load()).toEqual([pr]);
    expect(await api.statuses(repo, { ...pr, source: { branch: { name: 'feature' } } })).toEqual([]);
    await api.merge(repo, 5, 'squash', true);
    expect(app.calls.at(-1)?.body).toEqual({ action: 'merge', repo, id: 5, strategy: 'squash', closeSourceBranch: true });
  });

  test('passes write payloads through the panel endpoint and surfaces service errors', async () => {
    const app = host((path, body) => {
      if (path !== '/panel') return { status: 404, body: '{}' };
      if (body.action === 'comment') return { status: 200, body: JSON.stringify({ ...comment, id: 90 }) };
      if (body.action === 'setTask') return ok({ ...comment, taskState: 'RESOLVED' });
      if (body.action === 'deleteComment') return ok({});
      if (body.action === 'updatePullRequest') return { status: 403, body: JSON.stringify({ error: { code: 'DC403', message: 'detail' } }) };
      return ok(null);
    });
    const api = createProviderApi(app.client);
    expect(await api.comment(repo, 5, 'Task', { task: true })).toMatchObject({ id: 90, content: { raw: 'Task' } });
    expect(app.calls[0]?.body).toEqual({ action: 'comment', repo, id: 5, text: 'Task', input: { task: true } });
    expect(await api.setTask(repo, pr, comment, true)).toMatchObject({ taskState: 'RESOLVED' });
    expect(app.calls[1]?.body).toEqual({ action: 'setTask', repo, pr, comment, resolved: true });
    expect(await api.deleteComment(repo, pr, comment)).toEqual({});
    await expect(api.updatePullRequest(repo, pr, { title: 'x' })).rejects.toMatchObject({ status: 403, code: 'DC403', message: 'detail' });
  });

  test('createApi prefers the provider backend and falls back to legacy service requests', async () => {
    const app = host((path, body) => {
      if (path === '/panel' && body.action === 'ping') return ok({ ok: true });
      if (path === '/panel' && body.action === 'me') return ok({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
      return { status: 404, body: '{}' };
    });
    const api = createApi(app.client);
    expect(await api.me(repo)).toEqual({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
    expect(app.calls.map((call) => call.path)).toEqual(['/panel', '/panel']);
    expect(app.calls[0]?.body).toEqual({ action: 'ping' });

    const legacy = host((path, body) => {
      if (path === '/panel') throw new Error('unsupported');
      if (path === '/request') {
        if (body.path.endsWith('/branches/default')) {
          return { status: 200, body: JSON.stringify({ status: 200, body: JSON.stringify({ displayId: 'main' }) }) };
        }
        return { status: 200, body: JSON.stringify({ status: 200, body: JSON.stringify({ slug: 'repo', id: 42, project: { key: 'PROJ', id: 1 } }) }) };
      }
      return { status: 404, body: '{}' };
    });
    const fallback = createApi(legacy.client);
    expect(await fallback.repository(repo)).toEqual({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
    expect(legacy.calls[0]?.path).toBe('/panel');
    expect(legacy.calls.some((call) => call.path === '/request')).toBe(true);
  });
});
