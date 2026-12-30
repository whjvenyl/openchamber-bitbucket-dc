import { describe, expect, test } from 'bun:test';

import { MENTIONS_RESOLVE_PATH, MENTIONS_SEARCH_PATH } from '@openchamber/sdk';

import type { ConfigStore } from '../connection/config.ts';
import { createMentionsHandler } from './mentions.ts';
import { ForwardError, type ForwardInput, type ForwardResult } from '../connection/proxy.ts';
import { remainingMs } from '../util/timeout.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const pr = {
  id: 5,
  title: 'Fix bug',
  description: 'Body text',
  state: 'OPEN',
  draft: false,
  author: { user: { name: 'mona', displayName: 'Mona Lisa' } },
  fromRef: { displayId: 'feature' },
  toRef: { displayId: 'main' },
};

const result = (body: unknown, status = 200): ForwardResult => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });

const build = (options: {
  stored?: { server: string; token: string } | null;
  forward?: (input: ForwardInput) => Promise<ForwardResult> | ForwardResult;
  git?: (directory: string, args: string[]) => Promise<string>;
  readSettings?: () => Promise<Record<string, string>> | Record<string, string>;
  searchBudgetMs?: number;
  resolveBudgetMs?: number;
} = {}) => {
  const calls: ForwardInput[] = [];
  const handler = createMentionsHandler({
    config: { read: () => options.stored === undefined ? { server: origin, token: 'tok' } : options.stored } as Pick<ConfigStore, 'read'>,
    forward: async (input) => {
      calls.push(input);
      return options.forward ? options.forward(input) : result({ values: [] });
    },
    git: async (directory, args) => {
      if (options.git) return options.git(directory, args);
      if (args[0] === 'remote') return `${origin}/scm/PROJ/repo.git`;
      throw new Error('git failed');
    },
    readSettings: options.readSettings,
    searchBudgetMs: options.searchBudgetMs,
    resolveBudgetMs: options.resolveBudgetMs,
  });
  return { handler, calls };
};

const call = async (handler: ReturnType<typeof createMentionsHandler>, path: string, body: unknown) => {
  const reply = await handler(path, JSON.stringify(body));
  return reply as { status: number; body: any };
};

describe('Bitbucket PR mentions', () => {
  test('searches recent pull requests and filters by title or number', async () => {
    const app = build({
      forward: (input) => {
        if (input.path.endsWith('/pull-requests') && input.method === 'GET') {
          return result({ values: [pr, { ...pr, id: 6, title: 'Polish translations' }], isLastPage: true });
        }
        if (input.path.endsWith('/pull-requests/5')) return result(pr);
        return result({ message: 'not found' }, 404);
      },
    });

    const all = await call(app.handler, MENTIONS_SEARCH_PATH, { query: '', directory: '/workspace/repo' });
    expect(all.status).toBe(200);
    expect(all.body.items).toEqual([
      {
        id: 'PROJ/repo#5',
        title: 'Fix bug',
        subtitle: '#5 · open · feature → main · Mona Lisa',
        url: `${origin}/projects/PROJ/repos/repo/pull-requests/5`,
      },
      expect.objectContaining({ id: 'PROJ/repo#6', title: 'Polish translations' }),
    ]);

    const filtered = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'polish', directory: '/workspace/repo' });
    expect(filtered.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#6']);

    const numeric = await call(app.handler, MENTIONS_SEARCH_PATH, { query: '#5', directory: '/workspace/repo' });
    expect(numeric.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#5']);
    const scopedNumeric = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'pr:5', directory: '/workspace/repo' });
    expect(scopedNumeric.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#5']);
    const hashedScopedNumeric = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'pr:#5', directory: '/workspace/repo' });
    expect(hashedScopedNumeric.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#5']);
    expect(app.calls.find((entry) => entry.path.endsWith('/pull-requests/5'))?.method).toBe('GET');
  });

  test('filters pull request mentions by state, people, branch, Jira and comma-separated terms', async () => {
    const openLogin = {
      ...pr,
      id: 10,
      title: 'Login fix',
      description: 'Body mentions PROJ-77',
      fromRef: { displayId: 'feature/login' },
      toRef: { displayId: 'main' },
      reviewers: [{ user: { name: 'linus', displayName: 'Linus' } }],
    };
    const mergedLogin = { ...openLogin, id: 11, title: 'Merged login fix', state: 'MERGED', author: { user: { name: 'linus', displayName: 'Linus' } } };
    const draftLogin = { ...openLogin, id: 12, title: 'Draft login fix', draft: true, author: { user: { name: 'linus', displayName: 'Linus' } } };
    const declinedLogin = { ...openLogin, id: 13, title: 'Declined login fix', state: 'DECLINED' };
    const partialState = { ...openLogin, id: 14, title: 'Partial login fix', state: undefined };
    const app = build({
      forward: (input) => {
        if (!input.path.endsWith('/pull-requests') || input.method !== 'GET') return result({ message: 'not found' }, 404);
        return result({ values: [openLogin, mergedLogin, draftLogin, declinedLogin, partialState], isLastPage: true });
      },
    });
    const ids = async (query: string) => {
      const reply = await call(app.handler, MENTIONS_SEARCH_PATH, { query, directory: '/workspace/repo' });
      expect(reply.status).toBe(200);
      return reply.body.items.map((item: any) => item.id);
    };
    const listStates = () => app.calls.filter((entry) => entry.path.endsWith('/pull-requests')).map((entry) => entry.query?.state);

    expect(await ids('login')).toEqual(['PROJ/repo#10', 'PROJ/repo#12', 'PROJ/repo#14']);
    expect(await ids('is:open')).toEqual([]);
    expect(await ids('author:mona')).toEqual([]);
    expect(await ids('pr:')).toEqual(['PROJ/repo#10', 'PROJ/repo#12', 'PROJ/repo#14']);
    expect(await ids('pr:is:merged,login')).toEqual(['PROJ/repo#11']);
    expect(await ids('pr:state:declined,login')).toEqual(['PROJ/repo#13']);
    expect(await ids('PR:is:all,login')).toEqual(['PROJ/repo#10', 'PROJ/repo#11', 'PROJ/repo#12', 'PROJ/repo#13', 'PROJ/repo#14']);
    expect(await ids('pr:is:draft,login')).toEqual(['PROJ/repo#12']);
    expect(await ids('pr:is:open,author:mona,title:login,reviewer:linus,branch:login,base:main,ticket:PROJ-77,desc:body')).toEqual(['PROJ/repo#10', 'PROJ/repo#14']);
    expect(await ids('pr:key:PROJ-77,login')).toEqual(['PROJ/repo#10', 'PROJ/repo#12', 'PROJ/repo#14']);
    expect(await ids('pr:ticket:PROJ-7')).toEqual([]);
    expect(await ids('jira:login')).toEqual([]);
    expect(await ids('PROJ/repo')).toEqual([]);
    expect(listStates()).toEqual(['OPEN', 'OPEN', 'OPEN', 'OPEN', 'MERGED', 'DECLINED', 'ALL', 'OPEN', 'OPEN', 'OPEN', 'OPEN', 'OPEN']);
  });

  test('ignores Jira-scoped queries without touching git or Bitbucket and rejects oversized queries', async () => {
    let gitCalls = 0;
    const app = build({
      git: async () => {
        gitCalls += 1;
        return `${origin}/scm/PROJ/repo.git`;
      },
    });
    const jira = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'JIRA:is:open,login', directory: '/workspace/repo' });
    expect(jira).toEqual({ status: 200, body: { items: [] } });
    expect(gitCalls).toBe(0);
    expect(app.calls).toHaveLength(0);
    expect((await call(app.handler, MENTIONS_SEARCH_PATH, { query: `pr:${'x'.repeat(2_001)}`, directory: '/workspace/repo' })).status).toBe(400);
    expect((await call(app.handler, MENTIONS_SEARCH_PATH, { query: Array.from({ length: 65 }, () => 'x').join(','), directory: '/workspace/repo' })).status).toBe(400);
    const hugeNumber = await call(app.handler, MENTIONS_SEARCH_PATH, { query: '999999999999999999999999', directory: '/workspace/repo' });
    expect(hugeNumber).toEqual({ status: 200, body: { items: [] } });
    expect(app.calls).toHaveLength(0);
  });

  test('stops mention search inside its deadline and keeps rows already found', async () => {
    const app = build({
      searchBudgetMs: 40,
      forward: async (input) => {
        if (!input.path.endsWith('/pull-requests') || input.method !== 'GET') return result({ message: 'not found' }, 404);
        if (input.query?.start === '100') throw new Error('search should not request another page after the deadline');
        await new Promise((resolveWait) => setTimeout(resolveWait, 60));
        return result({ values: [{ ...pr, id: 6, title: 'Recent fix' }], isLastPage: false, nextPageStart: 100 });
      },
    });
    const found = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: '/workspace/repo' });
    expect(found.status).toBe(200);
    expect(found.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#6']);
    expect(app.calls.filter((entry) => entry.path.endsWith('/pull-requests'))).toHaveLength(1);
  });

  test('searches older pull request pages until it finds matches', async () => {
    const oldPr = { ...pr, id: 7, title: 'Old sidebar fix' };
    const app = build({
      forward: (input) => {
        if (!input.path.endsWith('/pull-requests') || input.method !== 'GET') return result({ message: 'not found' }, 404);
        if (input.query?.start === '100') return result({ values: [oldPr], isLastPage: true });
        return result({ values: [{ ...pr, id: 6, title: 'Recent unrelated' }], isLastPage: false, nextPageStart: 100 });
      },
    });
    const found = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'sidebar', directory: '/workspace/repo' });
    expect(found.status).toBe(200);
    expect(found.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#7']);
    const pages = app.calls.filter((entry) => entry.path.endsWith('/pull-requests'));
    expect(pages.map((entry) => entry.query?.start)).toEqual([undefined, '100']);
  });

  test('keeps found rows when an older mention page times out', async () => {
    const recent = { ...pr, id: 6, title: 'Recent fix' };
    const app = build({
      forward: (input) => {
        if (!input.path.endsWith('/pull-requests') || input.method !== 'GET') return result({ message: 'not found' }, 404);
        if (input.query?.start === '100') throw new ForwardError('timed out', 'TIMEOUT', 504);
        return result({ values: [recent], isLastPage: false, nextPageStart: 100 });
      },
    });
    const found = await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: '/workspace/repo' });
    expect(found.status).toBe(200);
    expect(found.body.items.map((item: any) => item.id)).toEqual(['PROJ/repo#6']);
  });

  test('returns no rows without a directory, config, or Bitbucket remote and rejects malformed searches', async () => {
    const app = build();
    expect((await call(app.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: null })).body).toEqual({ items: [] });
    const remote = build({
      git: async () => { throw new Error('no remote'); },
    });
    expect((await call(remote.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: '/workspace/repo' })).body).toEqual({ items: [] });
    const disconnected = build({ stored: null });
    expect((await call(disconnected.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: '/workspace/repo' })).body).toEqual({ items: [] });
    expect((await call(app.handler, MENTIONS_SEARCH_PATH, { query: 5 })).status).toBe(400);
    expect((await call(app.handler, MENTIONS_SEARCH_PATH, '{bad')).status).toBe(400);
  });

  test('resolves a picked row into agent-readable text', async () => {
    const app = build({
      forward: (input) => input.path.endsWith('/pull-requests/5') ? result(pr) : result({ message: 'not found' }, 404),
    });
    const resolved = await call(app.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.text).toContain('Bitbucket pull request PROJ/repo#5: Fix bug');
    expect(resolved.body.text).toContain('URL: https://bitbucket.example.com/bitbucket/projects/PROJ/repos/repo/pull-requests/5');
    expect(resolved.body.text).toContain('Branches: feature → main');
    expect(resolved.body.text).toContain('Body text');
    expect(resolved.body.text).not.toContain('Source repository:');
    expect(app.calls.every((entry) => entry.method === 'GET')).toBe(true);
  });

  test('includes configured Jira links in resolved mention text', async () => {
    const app = build({
      forward: (input) => input.path.endsWith('/pull-requests/5') ? result({ ...pr, description: 'Tracked in PROJ-9.' }) : result({ message: 'not found' }, 404),
      readSettings: async () => ({ 'jira-url': 'https://jira.example.com', 'jira-projects': 'PROJ' }),
    });
    const resolved = await call(app.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.text).toContain('Branches: feature → main\nJira: PROJ-9 — https://jira.example.com/browse/PROJ-9\nAuthor: Mona Lisa.');
  });

  test('includes the source repository for a fork pull request mention', async () => {
    const forkPr = {
      ...pr,
      fromRef: {
        displayId: 'feature/fork-change',
        repository: { slug: 'fork-repo', project: { key: 'FORK', name: 'Fork' } },
      },
    };
    const app = build({
      forward: (input) => input.path.endsWith('/pull-requests/5') ? result(forkPr) : result({ message: 'not found' }, 404),
    });
    const resolved = await call(app.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.text).toContain('Branches: feature/fork-change → main');
    expect(resolved.body.text).toContain('Source repository: FORK/fork-repo');
  });

  test('tolerates a missing settings reader when resolving mentions', async () => {
    const app = build({
      forward: (input) => input.path.endsWith('/pull-requests/5') ? result(pr) : result({ message: 'not found' }, 404),
      readSettings: async () => { throw new Error('settings unavailable'); },
    });
    const resolved = await call(app.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.text).not.toContain('Jira:');
  });

  test('maps resolve errors and unknown paths', async () => {
    const missing = build({ forward: () => result({ message: 'not found' }, 404) });
    expect((await call(missing.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' })).status).toBe(404);
    expect((await call(missing.handler, MENTIONS_RESOLVE_PATH, { id: 'bad' })).status).toBe(404);
    expect((await call(missing.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/..#5' })).status).toBe(404);
    expect((await call(missing.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/a b#5' })).status).toBe(404);
    expect((await call(missing.handler, MENTIONS_RESOLVE_PATH, { id: '' })).status).toBe(400);
    const down = build({ forward: () => { throw new ForwardError('down', 'UNREACHABLE', 502); } });
    expect((await call(down.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' })).status).toBe(502);
    const disconnected = build({ stored: null });
    expect((await call(disconnected.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' })).status).toBe(503);
    expect((await call(missing.handler, '/mentions/other', {})).status).toBe(404);
  });
  test('resolves mentions inside its deadline budget', async () => {
    let remaining: number | undefined;
    const app = build({
      resolveBudgetMs: 80,
      forward: (input) => {
        remaining = remainingMs();
        return input.path.endsWith('/pull-requests/5') ? result(pr) : result({ message: 'not found' }, 404);
      },
    });
    const resolved = await call(app.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' });
    expect(resolved.status).toBe(200);
    expect(remaining).toBeDefined();
    expect(remaining!).toBeGreaterThan(0);
    expect(remaining!).toBeLessThanOrEqual(80);
  });

  test('keeps mention search best effort and reports malformed resolve data', async () => {
    const malformedSearch = build({
      forward: (input) => input.path.endsWith('/pull-requests') ? result('null') : result({ message: 'x' }, 404),
    });
    expect((await call(malformedSearch.handler, MENTIONS_SEARCH_PATH, { query: '', directory: '/workspace/repo' })).body).toEqual({ items: [] });

    const htmlSearch = build({
      forward: (input) => input.path.endsWith('/pull-requests') ? result('<html>') : result({ message: 'x' }, 404),
    });
    expect((await call(htmlSearch.handler, MENTIONS_SEARCH_PATH, { query: 'fix', directory: '/workspace/repo' })).body).toEqual({ items: [] });

    const malformedResolve = build({ forward: () => result('null') });
    expect(await call(malformedResolve.handler, MENTIONS_RESOLVE_PATH, { id: 'PROJ/repo#5' })).toEqual({
      status: 502,
      body: { error: 'request-failed' },
    });
  });
});
