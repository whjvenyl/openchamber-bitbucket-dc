import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { createApi } from '../api.ts';
import { createProviderApi } from './provider-api.ts';
import type { PullRequest, Repo } from '../../shared/work-status-types.ts';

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
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: '2026-01-02T00:00:00.000Z',
  links: { html: { href: `${origin}/projects/PROJ/repos/repo/pull-requests/5` } },
  instance: repo.instance,
  version: 3,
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

describe('provider-backed service guest API', () => {
  test('dispatches service actions and maps merge checks, images and branch reads', async () => {
    const app = host((path, body) => {
      if (path === '/work-status') {
        if (body.action === 'mergeCheck') return ok({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval', detailedMessage: '2 required' }] });
        if (body.action === 'merge') return ok({ queued: true });
        if (body.action === 'me') return ok({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
        if (body.action === 'image') return ok({ dataUrl: 'data:image/png;base64,cG5n' });
        if (body.action === 'pullRequestForBranch') return ok(pr);
        if (body.action === 'diff') return ok('diff --git a/a b/a\n');
        if (body.action === 'repository') return ok({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
        if (body.action === 'mergeStrategies') return ok({ strategies: ['squash'], fallback: 'squash' });
        return ok({});
      }
      return { status: 404, body: '{"error":{"code":"NOT_FOUND","message":"missing"}}' };
    });
    const api = createProviderApi(app.client);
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
    expect(app.calls.filter((call) => call.body?.action === 'image')).toHaveLength(1);
    expect(await api.statuses(repo, { ...pr, source: { branch: { name: 'feature' } } })).toEqual([]);
    expect(await api.pullRequestForBranch(repo, 'feature')).toMatchObject({ id: 5 });
    expect(await api.diff(repo, pr)).toBe('diff --git a/a b/a\n');
    expect(await api.repository(repo)).toEqual({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
    expect(await api.mergeStrategies(repo, 'main')).toEqual({ strategies: ['squash'], fallback: 'squash' });
    await api.merge(repo, 5, 'squash');
    expect(app.calls.at(-1)?.body).toEqual({ action: 'merge', repo, id: 5, strategy: 'squash' });
  });

  test('never reports ready when a merge check says conflicted or lists vetoes', async () => {
    const answers = [
      { canMerge: true, conflicted: true, vetoes: [] },
      { canMerge: true, conflicted: false, vetoes: [{ summaryMessage: 'Needs approval' }] },
      { canMerge: false, conflicted: false, vetoes: [] },
      { conflicted: false, vetoes: [] },
    ];
    let index = 0;
    const app = host(() => ok(answers[index++] ?? {}));
    const api = createProviderApi(app.client);
    expect((await api.mergeCheck(repo, 5)).canMerge).toBe(false);
    expect((await api.mergeCheck(repo, 5)).canMerge).toBe(false);
    expect((await api.mergeCheck(repo, 5)).canMerge).toBe(false);
    expect((await api.mergeCheck(repo, 5)).canMerge).toBe(true);
  });

  test('passes write payloads through the service endpoint and surfaces service errors', async () => {
    const app = host((path, body) => {
      if (path !== '/work-status') return { status: 404, body: '{}' };
      if (body.action === 'updatePullRequest') return { status: 403, body: JSON.stringify({ error: { code: 'DC403', message: 'detail' } }) };
      return ok(null);
    });
    const api = createProviderApi(app.client);
    await expect(api.updatePullRequest(repo, pr, { title: 'Changed' })).rejects.toMatchObject({ status: 403, code: 'DC403', message: 'detail' });
    expect(app.calls[0]?.body).toEqual({ action: 'updatePullRequest', repo, pr, changes: { title: 'Changed' } });
  });

  test('createApi sends every call to the provider-backed service endpoint', async () => {
    const app = host((path, body) => {
      if (path === '/work-status' && body.action === 'me') return ok({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
      return { status: 404, body: '{}' };
    });
    const api = createApi(app.client);
    expect(await api.me(repo)).toEqual({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
    expect(app.calls).toEqual([{ path: '/work-status', body: { action: 'me', repo } }]);
  });
  test('rejects malformed service payloads with a readable BAD_RESPONSE', async () => {
    const app = host((path, body) => {
      if (path !== '/work-status') return { status: 404, body: '{}' };
      if (body.action === 'mergeCheck') return ok(null);
      if (body.action === 'pullRequestForBranch') return ok({ id: 5 });
      if (body.action === 'statuses') return ok({ values: [] });
      if (body.action === 'repository') return ok(null);
      if (body.action === 'mergeStrategies') return ok({ strategies: 'bad', fallback: 'squash' });
      if (body.action === 'defaultReviewers') return ok('bad');
      if (body.action === 'diff') return ok(null);
      if (body.action === 'image') return ok({ dataUrl: 'https://not-data' });
      if (body.action === 'merge') return ok(null);
      return ok(null);
    });
    const api = createProviderApi(app.client);
    await expect(api.mergeCheck(repo, 5)).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
    await expect(api.pullRequestForBranch(repo, 'feature')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.statuses(repo, pr)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.repository(repo)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.mergeStrategies(repo, 'main')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.defaultReviewers(repo)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.diff(repo, pr)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.image(`${origin}/raw/a.png`)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    await expect(api.merge(repo, 5, 'squash')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  test('fills safe defaults when a pull request answer omits optional fields', async () => {
    const app = host((path, body) => {
      if (path === '/work-status' && body.action === 'pullRequestForBranch') {
        return ok({
          id: 7,
          state: 'OPEN',
          title: 42,
          author: { id: 'mona', display_name: 'Mona' },
          source: { branch: { name: 'feature' } },
          destination: { branch: { name: 'main' } },
        });
      }
      return { status: 404, body: '{}' };
    });
    const api = createProviderApi(app.client);
    const parsed = await api.pullRequestForBranch(repo, 'feature');
    expect(parsed).toMatchObject({
      id: 7,
      title: '',
      description: '',
      draft: false,
      reviewers: [],
      participants: [],
      comment_count: 0,
      task_count: 0,
      source: { branch: { name: 'feature' } },
      destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
      links: { html: { href: `${origin}/projects/PROJ/repos/repo/pull-requests/7` } },
    });
  });
});
