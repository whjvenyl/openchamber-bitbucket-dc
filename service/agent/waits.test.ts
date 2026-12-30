import { describe, expect, test } from 'bun:test';

import { WAITS_CHECK_PATH, WAITS_START_PATH, WAITS_STOP_PATH } from '@openchamber/sdk';

import type { ConfigStore } from '../connection/config.ts';
import { ForwardError, type ForwardInput, type ForwardResult } from '../connection/proxy.ts';
import { createWaitHandler, type WaitHandler } from './waits.ts';
import { remainingMs } from '../util/timeout.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);

type Stored = { server: string; token: string } | null;

const configFor = (stored: Stored): Pick<ConfigStore, 'read'> => ({ read: () => stored });

const result = (body: unknown, status = 200): ForwardResult => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });

const build = (
  options: {
    stored?: Stored;
    forward?: (input: ForwardInput) => Promise<ForwardResult> | ForwardResult;
    git?: (directory: string, args: string[]) => Promise<string>;
    requestBudgetMs?: number;
  } = {},
) => {
  const calls: ForwardInput[] = [];
  const gitCalls: Array<{ directory: string; args: string[] }> = [];
  const handler = createWaitHandler({
    config: configFor(options.stored === undefined ? { server: origin, token: 'tok' } : options.stored),
    forward: async (input) => {
      calls.push(input);
      return options.forward ? options.forward(input) : result({ values: [] });
    },
    git: async (directory, args) => {
      gitCalls.push({ directory, args });
      if (options.git) return options.git(directory, args);
      throw new Error('git unavailable');
    },
    requestBudgetMs: options.requestBudgetMs,
  });
  return { handler, calls, gitCalls };
};

const startRequest = (
  handler: WaitHandler,
  type: string,
  args: Record<string, string | number | boolean> = {},
  directory: string | null = null,
  id = 'w1',
) => handler(
  WAITS_START_PATH,
  JSON.stringify({
    v: 1,
    requestId: 'start-1',
    wait: { id, type, args, session: { id: 'ses-1', directory } },
  }),
);

const checkRequest = (handler: WaitHandler, state: unknown, type: string, args: Record<string, string | number | boolean> = {}, id = 'w1') =>
  handler(
    WAITS_CHECK_PATH,
    JSON.stringify({
      v: 1,
      requestId: 'check-1',
      waits: [{ id, type, args, state }],
    }),
  );

const bodyOf = async (reply: Promise<{ status: number; body: unknown }>) => {
  const value = await reply;
  return { status: value.status, body: value.body as any };
};

describe('Bitbucket agent waits', () => {
  test('starts CI wait from the session branch and fires when build statuses finish', async () => {
    let statuses = [
      { key: 'build', name: 'Build', state: 'INPROGRESS' },
      { key: 'tests', name: 'Tests', state: 'INPROGRESS' },
    ];
    const app = build({
      forward: (input) => {
        if (input.path.startsWith('/rest/build-status/1.0/commits/')) return result({ values: statuses, isLastPage: true });
        return result({ message: 'not found' }, 404);
      },
      git: async (_directory, args) => {
        if (args[0] === 'remote') return `${origin}/scm/PROJ/repo.git`;
        if (args[0] === 'symbolic-ref') return 'feature/x';
        if (args[0] === 'rev-parse' && args[1] === '--verify') return sha;
        throw new Error(`unexpected git ${args.join(' ')}`);
      },
    });

    const started = await bodyOf(startRequest(app.handler, 'ci', {}, '/workspace/repo'));
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      ok: true,
      label: 'PROJ/repo@aaaaaaa',
      state: { kind: 'ci', server: origin, owner: 'PROJ', slug: 'repo', commit: sha, branch: 'feature/x' },
    });
    expect(typeof started.body.state.since).toBe('number');
    expect(app.gitCalls).toEqual([
      { directory: '/workspace/repo', args: ['remote', 'get-url', '--', 'origin'] },
      { directory: '/workspace/repo', args: ['symbolic-ref', '--short', '-q', 'HEAD'] },
      { directory: '/workspace/repo', args: ['rev-parse', '--verify', 'refs/heads/feature/x^{commit}'] },
    ]);

    const pending = await bodyOf(checkRequest(app.handler, started.body.state, 'ci'));
    expect(pending.body.results).toEqual([
      expect.objectContaining({ id: 'w1', fired: false, label: 'PROJ/repo@aaaaaaa · 2 pending' }),
    ]);

    statuses = [
      { key: 'build', name: 'Build', state: 'SUCCESSFUL' },
      { key: 'tests', name: 'Tests', state: 'FAILED' },
    ];
    const done = await bodyOf(checkRequest(app.handler, started.body.state, 'ci'));
    expect(done.body.results).toEqual([
      {
        id: 'w1',
        fired: true,
        summary: 'Bitbucket CI for PROJ/repo@aaaaaaa finished: 1 successful, 1 failed (Build, Tests).',
      },
    ]);
    expect(app.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('ends a CI wait after 30 minutes without build statuses and migrates legacy states', async () => {
    const app = build({
      forward: (input) => input.path.startsWith('/rest/build-status/')
        ? result({ values: [], isLastPage: true })
        : result({ message: 'not found' }, 404),
    });
    const started = await bodyOf(startRequest(app.handler, 'ci', { repo: 'PROJ/repo', commit: sha }));
    expect(started.body.ok).toBe(true);
    const oldState = { ...started.body.state };
    delete oldState.since;
    const legacy = await bodyOf(checkRequest(app.handler, oldState, 'ci'));
    expect(legacy.body.results[0]).toMatchObject({ id: 'w1', fired: false, label: 'PROJ/repo@aaaaaaa · no checks yet' });
    expect(typeof legacy.body.results[0].state.since).toBe('number');

    const timedOutState = { ...started.body.state, since: Date.now() - 30 * 60_000 - 1 };
    const timedOut = await bodyOf(checkRequest(app.handler, timedOutState, 'ci'));
    expect(timedOut.body.results).toEqual([{
      id: 'w1',
      fired: true,
      summary: 'No build status appeared on PROJ/repo@aaaaaaa within 30 minutes: the repository may have no build statuses for this commit.',
    }]);
  });

  test('answers 503 when a wait check is rate-limited so the host backs off', async () => {
    const app = build({
      forward: (input) => input.path.startsWith('/rest/build-status/')
        ? result({ message: 'slow down' }, 429)
        : result({ message: 'not found' }, 404),
    });
    const started = await bodyOf(startRequest(app.handler, 'ci', { repo: 'PROJ/repo', commit: sha }));
    expect(started.body.ok).toBe(true);
    const reply = await bodyOf(checkRequest(app.handler, started.body.state, 'ci'));
    expect(reply).toEqual({
      status: 503,
      body: { error: 'Bitbucket Data Center rate-limited the wait check.' },
    });
  });

  test('resolves a remote branch commit and explicit commit hash for CI', async () => {
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/branches')) return result({ values: [{ id: 'refs/heads/main', displayId: 'main', latestCommit: otherSha }], isLastPage: true });
        if (input.path.startsWith('/rest/build-status/1.0/commits/')) return result({ values: [{ key: 'build', name: 'Build', state: 'SUCCESSFUL' }], isLastPage: true });
        return result({ message: 'not found' }, 404);
      },
    });

    const branch = await bodyOf(startRequest(app.handler, 'ci', { repo: 'PROJ/repo', branch: 'main' }));
    expect(branch.body).toMatchObject({ ok: true, state: { commit: otherSha, branch: 'main' } });
    expect(app.calls[0]?.path).toBe('/rest/api/1.0/projects/PROJ/repos/repo/branches');

    const explicit = await bodyOf(startRequest(app.handler, 'ci', { repo: `${origin}/scm/PROJ/repo.git`, commit: sha.toUpperCase() }));
    expect(explicit.body).toMatchObject({ ok: true, state: { commit: sha.toUpperCase().toLowerCase() } });
    expect(app.calls.filter((call) => call.path.startsWith('/rest/build-status/'))).toHaveLength(0);
  });

  test('waits for a new PR review verdict and fires when the PR closes', async () => {
    let pr: Record<string, unknown> = {
      id: 5,
      state: 'OPEN',
      title: 'Fix bug',
      reviewers: [{ user: { name: 'linus', displayName: 'Linus' }, status: 'UNAPPROVED' }],
    };
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/pull-requests/5')) return result(pr);
        return result({ message: 'not found' }, 404);
      },
    });

    const started = await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(started.body).toMatchObject({ ok: true, label: 'PROJ/repo#5', state: { kind: 'review', number: 5 } });
    expect(started.body.state.baseline).toMatch(/^[0-9a-f]{64}$/);

    const waiting = await bodyOf(checkRequest(app.handler, started.body.state, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(waiting.body.results).toEqual([expect.objectContaining({ fired: false })]);

    pr = { ...pr, reviewers: [{ user: { name: 'linus', displayName: 'Linus' }, status: 'APPROVED' }] };
    const approved = await bodyOf(checkRequest(app.handler, started.body.state, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(approved.body.results).toEqual([
      { id: 'w1', fired: true, summary: 'Pull request #5 "Fix bug": approved by Linus.' },
    ]);

    const second = await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo', number: 5 }, null, 'w2'));
    pr = { ...pr, state: 'MERGED' };
    const closed = await bodyOf(checkRequest(app.handler, second.body.state, 'review', { repo: 'PROJ/repo', number: 5 }, 'w2'));
    expect(closed.body.results).toEqual([
      { id: 'w2', fired: true, summary: 'Pull request #5 "Fix bug" was merged.' },
    ]);
  });

  test('resolves the open pull request for a branch and reports review changes', async () => {
    const pr: { id: number; state: string; title: string; reviewers: Array<{ user: { name: string; displayName: string }; status: string }> } = {
      id: 8,
      state: 'OPEN',
      title: 'Branch PR',
      reviewers: [{ user: { name: 'priya', displayName: 'Priya Shah' }, status: 'NEEDS_WORK' }],
    };
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/pull-requests')) return result({ values: [pr], isLastPage: true });
        if (input.path.endsWith('/pull-requests/8')) return result(pr);
        return result({ message: 'not found' }, 404);
      },
      git: async () => 'feature/branch',
    });

    const started = await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo' }, '/workspace/repo'));
    expect(started.body).toMatchObject({ ok: true, label: 'PROJ/repo#8', state: { number: 8 } });
    const lookup = app.calls.find((call) => call.path.endsWith('/pull-requests'));
    expect(lookup?.query).toMatchObject({ at: 'refs/heads/feature/branch', state: 'OPEN', direction: 'OUTGOING' });
    pr.reviewers = [
      { user: { name: 'morgan', displayName: 'Morgan Lee' }, status: 'APPROVED' },
      { user: { name: 'priya', displayName: 'Priya Shah' }, status: 'NEEDS_WORK' },
    ];
    const changed = await bodyOf(checkRequest(app.handler, started.body.state, 'review', { repo: 'PROJ/repo' }));
    expect(changed.body.results).toEqual([expect.objectContaining({ fired: true })]);
    expect(changed.body.results[0].summary).toContain('changes requested by Priya Shah');
    expect(changed.body.results[0].summary).toContain('approved by Morgan Lee');
  });

  test('waits for new PR comments and thread replies, ignoring edits and deletions', async () => {
    let pr: Record<string, unknown> = { id: 5, state: 'OPEN', title: 'Fix bug' };
    let activities: Array<Record<string, any>> = [{
      id: 1,
      action: 'COMMENTED',
      createdDate: 100,
      user: { name: 'morgan', displayName: 'Morgan Lee' },
      comment: {
        id: 10,
        createdDate: 100,
        author: { name: 'morgan', displayName: 'Morgan Lee' },
        text: 'Initial note',
        comments: [{
          id: 11,
          createdDate: 110,
          author: { name: 'priya', displayName: 'Priya Shah' },
          text: 'Reply one',
        }],
      },
    }];
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/pull-requests/5')) return result(pr);
        if (input.path.endsWith('/pull-requests/5/activities')) return result({ values: activities, isLastPage: true });
        return result({ message: 'not found' }, 404);
      },
    });

    const started = await bodyOf(startRequest(app.handler, 'comment', { repo: 'PROJ/repo', number: 5 }));
    expect(started.body).toMatchObject({ ok: true, label: 'PROJ/repo#5', state: { kind: 'comment', number: 5, baseline: '110:11' } });
    const waiting = await bodyOf(checkRequest(app.handler, started.body.state, 'comment', { repo: 'PROJ/repo', number: 5 }));
    expect(waiting.body.results).toEqual([expect.objectContaining({ fired: false, label: 'PROJ/repo#5 · no new comments' })]);

    activities = [{
      id: 1,
      action: 'COMMENTED',
      createdDate: 100,
      user: { name: 'morgan', displayName: 'Morgan Lee' },
      comment: {
        id: 10,
        createdDate: 100,
        author: { name: 'morgan', displayName: 'Morgan Lee' },
        text: 'Edited note',
      },
    }];
    const edited = await bodyOf(checkRequest(app.handler, started.body.state, 'comment', { repo: 'PROJ/repo', number: 5 }));
    expect(edited.body.results).toEqual([expect.objectContaining({ fired: false })]);

    activities = [{
      id: 1,
      action: 'COMMENTED',
      createdDate: 100,
      user: { name: 'morgan', displayName: 'Morgan Lee' },
      comment: {
        id: 10,
        createdDate: 100,
        author: { name: 'morgan', displayName: 'Morgan Lee' },
        text: 'Edited note',
        comments: [{
          id: 12,
          createdDate: 120,
          author: { name: 'linus', displayName: 'Linus' },
          text: 'Please rename\nthis',
        }],
      },
    }];
    const replied = await bodyOf(checkRequest(app.handler, started.body.state, 'comment', { repo: 'PROJ/repo', number: 5 }));
    expect(replied.body.results).toEqual([{
      id: 'w1',
      fired: true,
      summary: 'Pull request #5 "Fix bug" has a new comment; latest from Linus: "Please rename this".',
    }]);

    activities = [
      ...activities,
      {
        id: 2,
        action: 'COMMENTED',
        createdDate: 120,
        user: { name: 'priya', displayName: 'Priya Shah' },
        comment: {
          id: 13,
          createdDate: 120,
          author: { name: 'priya', displayName: 'Priya Shah' },
          text: 'Looks good to me',
        },
      },
    ];
    const two = await bodyOf(checkRequest(app.handler, started.body.state, 'comment', { repo: 'PROJ/repo', number: 5 }));
    expect(two.body.results).toEqual([{
      id: 'w1',
      fired: true,
      summary: 'Pull request #5 "Fix bug" has 2 new comments; latest from Priya Shah: "Looks good to me".',
    }]);

    const second = await bodyOf(startRequest(app.handler, 'comment', { repo: 'PROJ/repo', number: 5 }, null, 'w2'));
    pr = { ...pr, state: 'DECLINED' };
    const closed = await bodyOf(checkRequest(app.handler, second.body.state, 'comment', { repo: 'PROJ/repo', number: 5 }, 'w2'));
    expect(closed.body.results).toEqual([
      { id: 'w2', fired: true, summary: 'Pull request #5 "Fix bug" was declined.' },
    ]);
  });

  test('waits for merge readiness and fires when ready, merged or declined', async () => {
    let pr: Record<string, unknown> = { id: 5, state: 'OPEN', title: 'Fix bug' };
    let check: Record<string, unknown> = { canMerge: false, conflicted: false, outcome: 'BLOCKED', vetoes: [{ summaryMessage: 'Needs 1 approval' }] };
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/pull-requests/5')) return result(pr);
        if (input.path.endsWith('/pull-requests/5/merge')) return result(check);
        return result({ message: 'not found' }, 404);
      },
    });

    const started = await bodyOf(startRequest(app.handler, 'merge', { repo: 'PROJ/repo', number: 5 }));
    expect(started.body).toMatchObject({ ok: true, label: 'PROJ/repo#5', state: { kind: 'merge', number: 5 } });

    const blocked = await bodyOf(checkRequest(app.handler, started.body.state, 'merge', { repo: 'PROJ/repo', number: 5 }));
    expect(blocked.body.results).toEqual([
      expect.objectContaining({ fired: false, label: 'PROJ/repo#5 · Needs 1 approval' }),
    ]);

    check = { canMerge: true, conflicted: false, outcome: 'CLEAN' };
    const ready = await bodyOf(checkRequest(app.handler, started.body.state, 'merge', { repo: 'PROJ/repo', number: 5 }));
    expect(ready.body.results).toEqual([
      { id: 'w1', fired: true, summary: 'Pull request #5 "Fix bug" is ready to merge (CLEAN).' },
    ]);

    const second = await bodyOf(startRequest(app.handler, 'merge', { repo: 'PROJ/repo', number: 5 }, null, 'w2'));
    pr = { ...pr, state: 'DECLINED' };
    const declined = await bodyOf(checkRequest(app.handler, second.body.state, 'merge', { repo: 'PROJ/repo', number: 5 }, 'w2'));
    expect(declined.body.results).toEqual([
      { id: 'w2', fired: true, summary: 'Pull request #5 "Fix bug" was declined.' },
    ]);
  });

  test('keeps wait start and check requests inside the host deadline budget', async () => {
    let remaining: number | undefined;
    const app = build({
      requestBudgetMs: 80,
      forward: (input) => {
        remaining = remainingMs();
        if (input.path.endsWith('/pull-requests/5')) return result({ id: 5, state: 'OPEN', title: 'Fix bug' });
        return result({ message: 'not found' }, 404);
      },
    });
    const started = await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(started.body.ok).toBe(true);
    expect(remaining).toBeDefined();
    expect(remaining!).toBeGreaterThan(0);
    expect(remaining!).toBeLessThanOrEqual(80);

    remaining = undefined;
    const checked = await bodyOf(checkRequest(app.handler, started.body.state, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(checked.body.results).toEqual([expect.objectContaining({ fired: false })]);
    expect(remaining).toBeDefined();
    expect(remaining!).toBeGreaterThan(0);
    expect(remaining!).toBeLessThanOrEqual(80);
  });

  test('rejects bad starts with clear messages', async () => {
    const unconfigured = build({ stored: null });
    expect((await bodyOf(startRequest(unconfigured.handler, 'ci', {}))).body).toEqual({
      ok: false,
      error: 'Connect Bitbucket Data Center in Work Status settings before waiting.',
    });

    const app = build({
      forward: () => result({ values: [] }),
    });
    expect((await bodyOf(startRequest(app.handler, 'unknown', {}))).body).toEqual({
      ok: false,
      error: 'Unknown Bitbucket wait "unknown".',
    });
    expect((await bodyOf(startRequest(app.handler, 'ci', { repo: 'bad' }))).body.error).toContain('repo must be PROJECT/repo');
    expect((await bodyOf(startRequest(app.handler, 'ci', { repo: 'PROJ/repo', branch: 'main', commit: 'short' }))).body.error).toContain('commit must be a full 40-character hash');
    expect((await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo' }))).body.error).toContain('Pass number or branch');
    expect((await bodyOf(startRequest(app.handler, 'review', { repo: 'PROJ/repo', number: 0 }))).body.error).toBe('number must be a positive integer.');
    expect((await bodyOf(startRequest(app.handler, 'comment', { repo: 'PROJ/repo' }))).body.error).toContain('Pass number or branch');
  });

  test('handles check errors, connection changes and malformed wire requests', async () => {
    const closed = build({
      forward: () => result({ message: 'Unauthorized' }, 401),
    });
    const unauthorized = await bodyOf(checkRequest(closed.handler, {
      kind: 'merge',
      server: origin,
      owner: 'PROJ',
      slug: 'repo',
      number: 5,
    }, 'merge'));
    expect(unauthorized.body.results[0]).toMatchObject({ fired: true });
    expect(unauthorized.body.results[0].summary).toContain('Unauthorized');

    const unreachable = build({
      forward: () => { throw new ForwardError('The server could not be reached', 'UNREACHABLE', 502); },
    });
    const retrying = await bodyOf(checkRequest(unreachable.handler, {
      kind: 'ci',
      server: origin,
      owner: 'PROJ',
      slug: 'repo',
      commit: sha,
    }, 'ci'));
    expect(retrying.body.results).toEqual([expect.objectContaining({ fired: false, label: 'PROJ/repo@aaaaaaa · retrying' })]);

    const changed = build({ stored: { server: 'https://other.example.com/bitbucket', token: 'tok' } });
    const changedState = await bodyOf(checkRequest(changed.handler, { kind: 'ci', server: origin, owner: 'PROJ', slug: 'repo', commit: sha }, 'ci'));
    expect(changedState.body.results[0]).toEqual({
      id: 'w1',
      fired: true,
      summary: 'The Bitbucket Data Center server changed; the wait ended.',
    });

    const missing = build({ stored: null });
    const disconnected = await bodyOf(checkRequest(missing.handler, { kind: 'ci', server: origin, owner: 'PROJ', slug: 'repo', commit: sha }, 'ci'));
    expect(disconnected.body.results[0]).toMatchObject({ fired: true });
    const badState = await bodyOf(checkRequest(missing.handler, { nope: true }, 'ci'));
    expect(badState.body.results[0]).toMatchObject({ fired: true, summary: 'The Bitbucket wait state could not be read.' });

    expect((await bodyOf(appRequest(missing.handler, WAITS_START_PATH, '{}'))).status).toBe(400);
    expect((await bodyOf(appRequest(missing.handler, WAITS_CHECK_PATH, '{}'))).status).toBe(400);
    expect((await bodyOf(appRequest(missing.handler, WAITS_STOP_PATH, '{}'))).status).toBe(400);
    const stop = await bodyOf(appRequest(closed.handler, WAITS_STOP_PATH, JSON.stringify({
      v: 1,
      requestId: 'stop-1',
      wait: { id: 'w1', type: 'merge', args: {}, state: { kind: 'merge', server: origin, owner: 'PROJ', slug: 'repo', number: 5 } },
    })));
    expect(stop).toEqual({ status: 200, body: {} });
    expect((await bodyOf(appRequest(closed.handler, '/waits/other', '{}'))).status).toBe(404);
  });
  test('fails starts clearly and retries checks on malformed upstream data', async () => {
    const badStart = build({
      forward: (input) => input.path.endsWith('/pull-requests/5') ? result('null') : result({ message: 'x' }, 404),
    });
    const started = await bodyOf(startRequest(badStart.handler, 'review', { repo: 'PROJ/repo', number: 5 }));
    expect(started.body).toMatchObject({ ok: false, error: expect.stringContaining('invalid pull request answer') });

    const badCheck = build({ forward: () => result('null') });
    const retrying = await bodyOf(checkRequest(badCheck.handler, {
      kind: 'merge', server: origin, owner: 'PROJ', slug: 'repo', number: 5,
    }, 'merge'));
    expect(retrying.body.results).toEqual([expect.objectContaining({ fired: false, label: 'PROJ/repo#5 · retrying' })]);

    const badStatusPage = build({ forward: () => result({ values: 'bad' }) });
    const ci = await bodyOf(checkRequest(badStatusPage.handler, {
      kind: 'ci', server: origin, owner: 'PROJ', slug: 'repo', commit: sha,
    }, 'ci'));
    expect(ci.body.results).toEqual([expect.objectContaining({ fired: false, label: 'PROJ/repo@aaaaaaa · retrying' })]);
  });
});

const appRequest = (handler: WaitHandler, path: string, body: string) => handler(path, body);
