import { describe, expect, test } from 'bun:test';

import { publicConfig, type ConfigStore, type StoredConfig } from '../connection/config.ts';
import type { ImageInput } from '../connection/images.ts';
import { ForwardError, type ForwardInput, type ForwardResult } from '../connection/proxy.ts';
import { createWorkStatusHandler } from './api.ts';
import type { Repo } from '../../src/shared/work-status-types.ts';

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
  const workStatus = createWorkStatusHandler({
    config,
    forward,
    fetchImage,
    emit: async (topic) => { events.push(topic); },
  });
  return { workStatus, calls, saves, events, images };
};

describe('provider-backed Work Status service API', () => {
  test('answers ping and resolves the signed-in user from X-AUSERNAME', async () => {
    const app = setup();
    expect(await app.workStatus({ action: 'ping' })).toEqual({ ok: true });
    expect(await app.workStatus({ action: 'me', repo })).toEqual({ id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' });
    await app.workStatus({ action: 'me', repo });
    expect(app.calls.filter((call) => call.path.endsWith('/application-properties'))).toHaveLength(1);
  });

  test('serves repository metadata, strategies, merge checks and branch lookups', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/branches/default')) return result({ displayId: 'main' });
      if (input.path.endsWith('/settings/pull-requests')) {
        return result({ mergeConfig: { defaultStrategy: { id: 'squash' }, strategies: [{ id: 'no-ff', enabled: true }, { id: 'squash', enabled: true }] } });
      }
      if (input.path.endsWith('/merge')) return result({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval' }] });
      if (input.path.endsWith('/pull-requests')) return result({ values: [pullRaw], isLastPage: true });
      return result({ message: 'not found' }, 404);
    });
    expect(await app.workStatus({ action: 'repository', repo })).toEqual({ full_name: 'PROJ/repo', mainbranch: { name: 'main' } });
    expect(await app.workStatus({ action: 'mergeStrategies', repo })).toEqual({ strategies: ['merge_commit', 'squash'], fallback: 'squash' });
    expect(await app.workStatus({ action: 'mergeCheck', repo, id: 5 })).toEqual({ canMerge: false, conflicted: true, vetoes: [{ summaryMessage: 'Needs approval' }] });
    expect(await app.workStatus({ action: 'pullRequestForBranch', repo, branch: 'feature' })).toMatchObject({
      id: 5,
      title: 'Fix bug',
      author: { id: 'mona', display_name: 'Mona Lisa' },
      source: { branch: { name: 'feature' } },
      destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
      comment_count: 2,
      task_count: 1,
      version: 3,
    });
    expect(await app.workStatus({ action: 'branchPullRequest', repo, branch: 'feature' })).toMatchObject({ id: 5 });
  });

  test('maps checks, diff and default reviewers', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/pull-requests/5/diff')) return result('diff --git a/a b/a\n');
      if (input.path.includes('/default-reviewers/')) return result([{ scope: { type: 'REPOSITORY', resourceId: 42 }, sourceRefMatcher: { id: 'ANY_REF_MATCHER_ID' }, targetRefMatcher: { id: 'refs/heads/main' }, reviewers: [linus] }]);
      if (input.path.startsWith('/rest/build-status/1.0/commits/')) return result({ values: [{ key: 'build', name: 'Build', state: 'SUCCESSFUL', url: 'https://ci/1', dateAdded: 1 }], isLastPage: true });
      return result({ message: 'not found' }, 404);
    });
    expect(await app.workStatus({ action: 'diff', repo, id: 5 })).toBe('diff --git a/a b/a\n');
    expect(await app.workStatus({ action: 'statuses', repo, hash: 'a'.repeat(40) })).toEqual([
      { key: 'build', name: 'Build', state: 'SUCCESSFUL', url: 'https://ci/1', dateAdded: 1 },
    ]);
    expect(await app.workStatus({ action: 'defaultReviewers', repo, source: 'feature', destination: 'main' })).toEqual([
      { id: 'linus', display_name: 'Linus', nickname: 'linus' },
    ]);
  });

  test('performs write actions and maps provider failures', async () => {
    const app = setup((input) => {
      if (input.path.endsWith('/pull-requests/5')) return result(pullRaw);
      if (input.path.endsWith('/pull-requests/5/participants/mona')) return result({ status: 'APPROVED' });
      if (input.path.endsWith('/pull-requests/5/merge')) return result({}, 202);
      if (input.path.endsWith('/pull-requests/5/decline')) return result({ state: 'DECLINED' });
      return result({ message: 'not found' }, 404);
    });
    expect(await app.workStatus({ action: 'approve', repo, id: 5, on: true })).toEqual({ status: 'APPROVED' });
    expect(await app.workStatus({ action: 'requestChanges', repo, id: 5, on: true })).toEqual({ status: 'NEEDS_WORK' });
    expect(await app.workStatus({ action: 'merge', repo, id: 5, strategy: 'squash' })).toEqual({ queued: true });
    expect(await app.workStatus({ action: 'decline', repo, id: 5 })).toEqual({});
    const missing = createWorkStatusHandler({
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

  test('reads and connects the server through /work-status actions', async () => {
    const app = setup(undefined, {
      stored: null,
      probe: async (server, token) => `Mona Lisa (${server}, ${token})`,
    });
    expect(await app.workStatus({ action: 'config' })).toEqual({ server: '', hasToken: false });
    await expect(app.workStatus({ action: 'connect', server: 'http://example.com', token: 'tok' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    await expect(app.workStatus({ action: 'connect' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    expect(await app.workStatus({ action: 'connect', server: 'https://example.com/bitbucket/', token: ' tok ' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
    expect(app.saves).toEqual([{ server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa (https://example.com/bitbucket, tok)' }]);
    expect(app.events).toEqual(['config-changed']);
    expect(await app.workStatus({ action: 'config' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
    expect(await app.workStatus({ action: 'connect', server: 'https://example.com/bitbucket', token: '' })).toEqual({
      server: 'https://example.com/bitbucket',
      hasToken: true,
      account: 'Mona Lisa (https://example.com/bitbucket, tok)',
    });
      expect(app.saves[1]?.token).toBe('tok');
  });

  test('loads images for the configured server through /work-status actions', async () => {
    const unconfigured = setup(undefined, { stored: null });
    await expect(unconfigured.workStatus({ action: 'image', url: `${origin}/raw/a.png` })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 409 });
    const app = setup();
    expect(await app.workStatus({ action: 'image', url: `${origin}/raw/a.png` })).toEqual({ dataUrl: 'data:image/png;base64,cG5n' });
    expect(app.images).toEqual([{ server: origin, token: 'tok', url: `${origin}/raw/a.png` }]);
    const notImage = setup(undefined, { fetchImage: async () => { throw new ForwardError('not an image', 'NOT_IMAGE', 415); } });
    await expect(notImage.workStatus({ action: 'image', url: `${origin}/bad` })).rejects.toMatchObject({ code: 'NOT_IMAGE', status: 415 });
    const failed = setup(undefined, { fetchImage: async () => { throw new Error('unexpected'); } });
    await expect(failed.workStatus({ action: 'image', url: `${origin}/boom` })).rejects.toMatchObject({ code: 'IMAGE_FAILED', status: 502 });
  });

  test('rejects mismatched servers and retired actions', async () => {
    const app = setup();
    await expect(app.workStatus({ action: 'me', repo: { ...repo, instance: { kind: 'dc', origin: 'https://other.example.com' } } })).rejects.toMatchObject({ code: 'SERVER_CHANGED', status: 409 });
    await expect(app.workStatus({ action: 'listPullRequests', repo })).rejects.toMatchObject({ code: 'BAD_REQUEST', status: 400 });
  });
  test('maps malformed upstream answers and odd fields to readable results', async () => {
    const html = setup((input) => input.path.endsWith('/pull-requests') ? result('<html>') : result({ message: 'x' }, 404));
    await expect(html.workStatus({ action: 'pullRequestForBranch', repo, branch: 'feature' })).rejects.toMatchObject({
      code: 'BAD_RESPONSE', status: 502,
    });

    const badPage = setup((input) => input.path.endsWith('/pull-requests') ? result({ values: 'bad' }) : result({ message: 'x' }, 404));
    await expect(badPage.workStatus({ action: 'pullRequestForBranch', repo, branch: 'feature' })).rejects.toMatchObject({
      code: 'BAD_RESPONSE', status: 502,
    });

    const incomplete = setup((input) => input.path.endsWith('/pull-requests') ? result({ values: [{ id: 5 }] }) : result({ message: 'x' }, 404));
    await expect(incomplete.workStatus({ action: 'pullRequestForBranch', repo, branch: 'feature' })).rejects.toMatchObject({
      code: 'BAD_RESPONSE', status: 502,
    });

    const badCheck = setup((input) => input.path.endsWith('/merge') ? result(null) : result({ message: 'x' }, 404));
    await expect(badCheck.workStatus({ action: 'mergeCheck', repo, id: 5 })).rejects.toMatchObject({
      code: 'BAD_RESPONSE', status: 502,
    });

    const oddSettings = setup((input) => input.path.endsWith('/settings/pull-requests') ? result({ mergeConfig: { strategies: 'bad' } }) : result({ message: 'x' }, 404));
    expect(await oddSettings.workStatus({ action: 'mergeStrategies', repo })).toEqual({
      strategies: ['merge_commit'], fallback: 'merge_commit',
    });

    const oddStatuses = setup((input) => input.path.startsWith('/rest/build-status/')
      ? result({ values: [{ key: 'x', name: 'Build', state: 'ERROR', url: 5 }], isLastPage: true })
      : result({ message: 'x' }, 404));
    expect(await oddStatuses.workStatus({ action: 'statuses', repo, hash: 'a'.repeat(40) })).toEqual([
      { key: 'x', name: 'Build', state: 'FAILED', url: '' },
    ]);

    const badStatuses = setup((input) => input.path.startsWith('/rest/build-status/')
      ? result({ values: 'bad' })
      : result({ message: 'x' }, 404));
    expect(await badStatuses.workStatus({ action: 'statuses', repo, hash: 'a'.repeat(40) })).toEqual([]);
  });
});
