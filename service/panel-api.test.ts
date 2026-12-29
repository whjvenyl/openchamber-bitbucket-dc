import { describe, expect, test } from 'bun:test';

import { publicConfig, type ConfigStore, type StoredConfig } from './config.ts';
import type { ImageInput } from './images.ts';
import { ForwardError, type ForwardInput, type ForwardResult } from './proxy.ts';
import { createPanelHandler } from './panel-api.ts';
import type { Repo } from '../src/shared/panel-types.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const repo: Repo = { instance: { kind: 'dc', origin }, owner: 'PROJ', slug: 'repo' };
const mona = { id: 7, name: 'mona', slug: 'mona', displayName: 'Mona Lisa' };
const linus = { id: 8, name: 'linus', slug: 'linus', displayName: 'Linus' };
const repoRaw = { id: 42, slug: 'repo', project: { key: 'PROJ', id: 1 } };
const pullRaw = {
  id: 5,
  version: 3,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: false,
  createdDate: Date.parse('2026-01-01T00:00:00Z'),
  updatedDate: Date.parse('2026-01-02T00:00:00Z'),
  author: { user: mona, role: 'AUTHOR' },
  reviewers: [{ user: linus, role: 'REVIEWER', status: 'APPROVED' }],
  fromRef: { id: 'refs/heads/feature', displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { id: 'refs/heads/main', displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
  properties: { commentCount: 2, openTaskCount: 1 },
};

const result = (body: unknown, status = 200, headers?: Record<string, string>): ForwardResult => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  ...(headers ? { headers } : {}),
});

const setup = (
  handler: (input: ForwardInput) => ForwardResult = () => result({ message: 'not found' }, 404),
  options: {
    stored?: StoredConfig | null;
    probe?: ConfigStore['probe'];
    fetchImage?: (input: ImageInput) => Promise<{ dataUrl: string }>;
  } = {},
) => {
  const calls: ForwardInput[] = [];
  const forward = async (input: ForwardInput) => {
    calls.push(input);
    if (input.path.endsWith('/application-properties')) return result({}, 200, { 'x-ausername': 'mona' });
    if (input.path === '/rest/api/1.0/users/mona') return result(mona);
    if (input.path === '/rest/api/1.0/projects/PROJ/repos/repo' && input.method === 'GET') return result(repoRaw);
    return handler(input);
  };
  let stored = options.stored === undefined
    ? { server: origin, token: 'tok', account: 'Mona Lisa' }
    : options.stored;
  const saves: StoredConfig[] = [];
  const events: string[] = [];
  const images: ImageInput[] = [];
  const config: ConfigStore = {
    read: () => stored,
    publicView: () => publicConfig(stored),
    save: (next) => {
      saves.push(next);
      stored = next;
    },
    probe: options.probe ?? (async () => 'Mona Lisa'),
  };
  const fetchImage = options.fetchImage ?? (async (input: ImageInput) => {
    images.push(input);
    return { dataUrl: 'data:image/png;base64,cG5n' };
  });
  const panel = createPanelHandler({
    config,
    forward,
    fetchImage,
    emit: async (topic) => { events.push(topic); },
  });
  return { panel, calls, saves, events, images };
};

describe('provider-backed panel service API', () => {
  test('answers ping and resolves the signed-in user from X-AUSERNAME', async () => {
    const app = setup();
    expect(await app.panel({ action: 'ping' })).toEqual({ ok: true });
    expect(await app.panel({ action: 'me', repo })).toEqual({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
    await app.panel({ action: 'me', repo });
    expect(app.calls.filter((call) => call.path.endsWith('/application-properties'))).toHaveLength(1);
  });

  test('serves repository metadata, strategies, merge checks and pull request lists', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/branches/default')) return result({ displayId: 'main' });
      if (input.path.endsWith('/settings/pull-requests')) {
        return result({ mergeConfig: { defaultStrategy: { id: 'squash' }, strategies: [{ id: 'no-ff', enabled: true }, { id: 'squash', enabled: true }] } });
      }
      if (input.path.endsWith('/merge')) return result({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval' }] });
      if (input.path.endsWith('/pull-requests')) {
        const start = Number(input.query?.start ?? '0');
        if (start === 100) return result({ values: [{ ...pullRaw, id: 7, author: { user: mona, role: 'AUTHOR' } }], isLastPage: true });
        return result({
          values: [pullRaw, { ...pullRaw, id: 6, title: 'Other', author: { user: linus, role: 'AUTHOR' }, reviewers: [{ user: mona, role: 'REVIEWER', status: 'UNAPPROVED' }] }],
          isLastPage: false,
          nextPageStart: 100,
        });
      }
      return result({ message: 'not found' }, 404);
    });
    expect(await app.panel({ action: 'repository', repo })).toEqual({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
    expect(await app.panel({ action: 'mergeStrategies', repo })).toEqual({ strategies: ['merge_commit', 'squash'], fallback: 'squash' });
    expect(await app.panel({ action: 'mergeCheck', repo, id: 5 })).toEqual({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval' }] });
    const listed = await app.panel({ action: 'listPullRequests', repo, filter: 'mine', search: '' }) as any;
    expect(listed.prs.map((pr: any) => pr.id)).toEqual([5, 7]);
    expect(listed.counts).toEqual({ open: 3, mine: 2, review: 1 });
    const searched = await app.panel({ action: 'listPullRequests', repo, filter: 'open', search: 'other' }) as any;
    expect(searched.prs.map((pr: any) => pr.id)).toEqual([6]);
  });

  test('maps pull requests, comments, checks, builds and branch lookups', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/pull-requests/5')) return result(pullRaw);
      if (input.path.endsWith('/pull-requests/5/activities')) return result({
        values: [{
          action: 'COMMENTED',
          comment: {
            id: 10,
            version: 2,
            text: 'Task',
            author: mona,
            createdDate: Date.parse('2026-01-03T00:00:00Z'),
            severity: 'BLOCKER',
            state: 'OPEN',
            comments: [{ id: 11, text: 'Reply', author: linus, createdDate: Date.parse('2026-01-04T00:00:00Z') }],
          },
        }],
        isLastPage: true,
      });
      if (input.path.endsWith('/pull-requests/5/diff')) return result('diff --git a/a b/a\n');
      if (input.path.startsWith('/rest/build-status/1.0/commits/')) return result({ values: [{ key: 'build', name: 'Build', state: 'SUCCESSFUL', url: 'https://ci/1', dateAdded: 1 }], isLastPage: true });
      if (input.path.endsWith('/pull-requests')) return result({ values: [pullRaw], isLastPage: true });
      if (input.path.endsWith('/branches/default')) return result({ displayId: 'main' });
      if (input.path.endsWith('/commits')) return result({ values: [{ id: 'c'.repeat(40), message: 'commit', authorTimestamp: 1 }], isLastPage: true });
      return result({ message: 'not found' }, 404);
    });
    const pr = await app.panel({ action: 'pullRequest', repo, id: 5 }) as any;
    expect(pr).toMatchObject({
      id: 5,
      title: 'Fix bug',
      author: { id: 'mona', display_name: 'Mona Lisa' },
      source: { branch: { name: 'feature' } },
      destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
      comment_count: 2,
      task_count: 1,
      version: 3,
    });
    expect(pr.participants).toMatchObject([
      { user: { id: 'mona' }, approved: false },
      { user: { id: 'linus' }, approved: true },
    ]);
    expect(await app.panel({ action: 'pullRequestForBranch', repo, branch: 'feature' })).toMatchObject({ id: 5 });
    expect(await app.panel({ action: 'comments', repo, id: 5 })).toEqual([
      expect.objectContaining({ id: 10, task: true, taskState: 'OPEN' }),
      expect.objectContaining({ id: 11, parent: { id: 10 } }),
    ]);
    expect(await app.panel({ action: 'diff', repo, id: 5 })).toBe('diff --git a/a b/a\n');
    expect(await app.panel({ action: 'statuses', repo, hash: 'a'.repeat(40) })).toEqual([
      { key: 'build', name: 'Build', state: 'SUCCESSFUL', url: 'https://ci/1', dateAdded: 1 },
    ]);
    expect(await app.panel({ action: 'builds', repo, branch: 'main' })).toMatchObject({
      kind: 'statuses',
      branch: 'main',
      builds: [expect.objectContaining({ name: 'Build', state: 'passed', commit: 'c'.repeat(40) })],
    });
  });

  test('performs write actions and maps provider failures', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/pull-requests/5')) return result(pullRaw);
      if (input.path.endsWith('/pull-requests/5/participants/mona')) return result({ status: 'APPROVED' });
      if (input.path.endsWith('/pull-requests/5/comments')) {
        return result({ id: 99, version: 4, text: 'Hello', author: mona, createdDate: 1, severity: 'BLOCKER', state: 'OPEN' });
      }
      if (input.path.endsWith('/pull-requests/5/merge')) return result({}, 202);
      if (input.path.endsWith('/pull-requests/5/decline')) return result({ state: 'DECLINED' });
      if (input.path.endsWith('/pull-requests/5/comments/99')) return result({ id: 99, version: 5, text: 'Edited', author: mona, createdDate: 1 });
      if (input.path.endsWith('/pull-requests/5/thread')) return result({});
      if (input.path.endsWith('/pull-requests/5/comments/99/delete')) return result({}, 204);
      return result({ message: 'not found' }, 404);
    });
    expect(await app.panel({ action: 'approve', repo, id: 5, on: true })).toEqual({ status: 'APPROVED' });
    expect(await app.panel({ action: 'merge', repo, id: 5, strategy: 'squash' })).toEqual({ queued: true });
    expect(await app.panel({ action: 'comment', repo, id: 5, text: 'Hello', input: { task: true } })).toMatchObject({ id: 99, task: true });
    expect(await app.panel({ action: 'editComment', repo, pr: { id: 5 } as any, comment: { id: 99, version: 4 } as any, text: 'Edited' })).toMatchObject({ id: 99, content: { raw: 'Edited' } });
    expect(await app.panel({ action: 'decline', repo, id: 5 })).toEqual({});
    expect(await app.panel({ action: 'deleteComment', repo, pr: { id: 5 } as any, comment: { id: 99, version: 4 } as any })).toEqual({});
    const missing = createPanelHandler({
      config: {
        read: () => ({ server: origin, token: 'tok' }),
        publicView: () => publicConfig({ server: origin, token: 'tok' }),
        save: () => {},
        probe: async () => '',
      },
      forward: async (input) => input.path.endsWith('/application-properties') ? result({}, 200, { 'x-ausername': 'mona' }) : result({ message: 'Unauthorized' }, 401),
    });
    await expect(missing({ action: 'me', repo })).rejects.toBeInstanceOf(ForwardError);
  });

  test('reads and connects the panel server through /panel actions', async () => {
    const app = setup(undefined, {
      stored: null,
      probe: async (server, token) => `Mona Lisa (${server}, ${token})`,
    });
    expect(await app.panel({ action: 'config' })).toEqual({ server: '', hasToken: false });
    await expect(app.panel({ action: 'connect', server: 'http://example.com', token: 'tok' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    await expect(app.panel({ action: 'connect' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    expect(await app.panel({ action: 'connect', server: 'https://example.com/bitbucket/', token: ' tok ' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
    expect(app.saves).toEqual([{ server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa (https://example.com/bitbucket, tok)' }]);
    expect(app.events).toEqual(['config-changed']);
    expect(await app.panel({ action: 'config' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
    expect(await app.panel({ action: 'connect', server: 'https://example.com/bitbucket', token: '' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
    expect(app.saves[1]?.token).toBe('tok');
  });

  test('loads images for the configured server through /panel actions', async () => {
    const unconfigured = setup(undefined, { stored: null });
    await expect(unconfigured.panel({ action: 'image', url: `${origin}/raw/a.png` })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    const app = setup();
    expect(await app.panel({ action: 'image', url: `${origin}/raw/a.png` })).toEqual({ dataUrl: 'data:image/png;base64,cG5n' });
    expect(app.images).toEqual([{ server: origin, token: 'tok', url: `${origin}/raw/a.png` }]);
    const notImage = setup(undefined, { fetchImage: async () => { throw new ForwardError('not an image', 'NOT_IMAGE', 415); } });
    await expect(notImage.panel({ action: 'image', url: `${origin}/bad` })).rejects.toMatchObject({ code: 'NOT_IMAGE', status: 415 });
    const failed = setup(undefined, { fetchImage: async () => { throw new Error('unexpected'); } });
    await expect(failed.panel({ action: 'image', url: `${origin}/boom` })).rejects.toMatchObject({ code: 'IMAGE_FAILED', status: 502 });
  });

  test('serves the instance dashboard and rejects mismatched servers', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/dashboard/pull-requests')) return result({ values: [pullRaw], isLastPage: true });
      return result({ message: 'not found' }, 404);
    });
    expect(await app.panel({ action: 'dashboard', origin })).toHaveLength(1);
    await expect(app.panel({ action: 'me', repo: { ...repo, instance: { kind: 'dc', origin: 'https://other.example.com' } } })).rejects.toMatchObject({ code: 'SERVER_CHANGED', status: 409 });
  });
});
