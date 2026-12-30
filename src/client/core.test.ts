import { describe, expect, test } from 'bun:test';
import { HostRequestError, type HostClient } from '@openchamber/sdk';

import {
  BitbucketError,
  describeError,
  myReview,
  openPullRequest,
  pipelineStateLabel,
  pipelineSummary,
  pullRequestChip,
  repoId,
  repoKey,
  reviewSummary,
  say,
  strategyLabel,
  type PullRequest,
  type Repo,
} from './core.ts';

const repo: Repo = { instance: { kind: 'dc', origin: 'https://bitbucket.example.com' }, owner: 'PROJ', slug: 'repo' };
const pr: PullRequest = {
  id: 5,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: false,
  author: { id: 'mona', display_name: 'Mona Lisa' },
  source: { branch: { name: 'feature' }, commit: { hash: 'a'.repeat(40) } },
  destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
  reviewers: [],
  participants: [
    { user: { id: 'mona', display_name: 'Mona Lisa' }, role: 'PARTICIPANT', approved: true, state: 'approved' },
    { user: { id: 'linus', display_name: 'Linus' }, role: 'REVIEWER', approved: false, state: 'changes_requested' },
  ],
  comment_count: 0,
  task_count: 0,
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: '2026-01-02T00:00:00.000Z',
  links: { html: { href: 'https://bitbucket.example.com/projects/PROJ/repos/repo/pull-requests/5' } },
  instance: repo.instance,
  version: 3,
};

describe('shared Data Center helpers', () => {
  test('formats repository keys and ids', () => {
    expect(repoKey(repo)).toBe('PROJ/repo');
    expect(repoId(repo)).toBe('https://bitbucket.example.com/PROJ/repo');
    expect(strategyLabel('squash')).toBe('Squash');
    expect(strategyLabel('custom-strategy')).toBe('custom-strategy');
  });

  test('describes host and Bitbucket errors with the right user-facing sentences', () => {
    expect(describeError(new HostRequestError('HOST_TIMEOUT', 'timed out'))).toBe('Bitbucket did not answer in time. Try again.');
    expect(describeError(new HostRequestError('HOST_TIMEOUT', 'timed out'), { write: true })).toContain('did not answer in time');
    expect(describeError(new HostRequestError('DISCONNECTED', 'gone'))).toBe('The Bitbucket Data Center server could not be reached.');
    expect(describeError(new HostRequestError('NOT_GRANTED', 'denied'))).toContain('permission');
    expect(describeError(new HostRequestError('NO_SERVICE', 'missing'))).toContain('Bitbucket service');
    expect(describeError(new HostRequestError('REQUEST_FAILED', 'bad request'))).toContain('Bitbucket service');
    expect(describeError(new HostRequestError('BAD_PATH', 'nope'))).toBe('nope');
    expect(describeError(new BitbucketError('missing', 404, 'NOT_CONFIGURED'))).toContain('Data Center server URL');
    expect(describeError(new BitbucketError('changed', 409, 'SERVER_CHANGED'))).toContain('Data Center server URL changed');
    expect(describeError(new BitbucketError('down', 502, 'UNREACHABLE'))).toBe('The Bitbucket Data Center server could not be reached.');
    expect(describeError(new BitbucketError('who', 502, 'NO_USER'))).toContain('signed-in user');
    expect(describeError(new BitbucketError('denied detail', 403, 'DC403'))).toContain('denied detail');
    expect(describeError(new BitbucketError('timed out', 504, 'TIMEOUT'))).toContain('did not answer in time');
    expect(describeError(new BitbucketError('bad json', 502, 'BAD_RESPONSE'))).toContain('unexpected answer');
    expect(describeError(new BitbucketError('bad token', 401))).toBe('bad token');
    expect(describeError(new BitbucketError('forbidden', 403))).toContain('forbidden');
    expect(describeError(new BitbucketError('missing', 404))).toContain('404');
    expect(describeError(new BitbucketError('other', 400))).toBe('other');
    expect(describeError(new Error('plain'))).toBe('plain');
    expect(describeError('text')).toBe('text');
  });

  test('trims and truncates toasts to the host limit', async () => {
    const messages: string[] = [];
    const host = { toast: async ({ message }: { message: string }) => { messages.push(message); } } as unknown as HostClient;
    await say(host, 'success', '  hello  ');
    await say(host, 'error', 'x'.repeat(600));
    expect(messages[0]).toBe('hello');
    expect(messages[1]).toHaveLength(498);
    expect(messages[1]).toEndWith('…');
  });

  test('reads review summaries', () => {
    expect(myReview(pr, 'mona')).toEqual({ approved: true, changesRequested: false });
    expect(myReview(pr, 'linus')).toEqual({ approved: false, changesRequested: true });
    expect(myReview(pr, 'nobody')).toEqual({ approved: false, changesRequested: false });
    expect(reviewSummary(pr)).toEqual({ approvals: ['Mona Lisa'], changes: ['Linus'] });
  });

  test('summarizes commit statuses worst-first and labels states', () => {
    expect(pipelineSummary([])).toBeNull();
    expect(pipelineSummary([{ key: 'a', name: 'A', state: 'SUCCESSFUL', url: 'https://ci/a' }])).toEqual({
      state: 'passed', tone: 'success', url: 'https://ci/a',
    });
    expect(pipelineSummary([
      { key: 'a', name: 'A', state: 'SUCCESSFUL', url: 'https://ci/a' },
      { key: 'b', name: 'B', state: 'INPROGRESS', url: 'https://ci/b' },
    ])).toEqual({ state: 'running', tone: 'info', url: 'https://ci/b' });
    expect(pipelineSummary([
      { key: 'a', name: 'A', state: 'INPROGRESS', url: 'https://ci/a' },
      { key: 'b', name: 'B', state: 'STOPPED', url: 'https://ci/b' },
    ])).toEqual({ state: 'running', tone: 'info', url: 'https://ci/a' });
    expect(pipelineSummary([
      { key: 'a', name: 'A', state: 'SUCCESSFUL', url: 'https://ci/a' },
      { key: 'b', name: 'B', state: 'STOPPED', url: 'https://ci/b' },
    ])).toEqual({ state: 'stopped', tone: 'warning', url: 'https://ci/b' });
    expect(pipelineSummary([
      { key: 'a', name: 'A', state: 'SUCCESSFUL', url: 'https://ci/a' },
      { key: 'b', name: 'B', state: 'FAILED', url: 'https://ci/b' },
    ])).toEqual({ state: 'failed', tone: 'error', url: 'https://ci/b' });
    expect(pipelineStateLabel('failed')).toBe('failed');
  });

  test('opens the branch PR surface and falls back to the URL', async () => {
    const opened: string[] = [];
    const surfaces: string[] = [];
    const host = {
      openUrl: async (url: string) => { opened.push(url); },
      openSurface: async (surface: string) => { surfaces.push(surface); },
    } as unknown as HostClient;
    await openPullRequest(host, pr);
    expect(surfaces).toEqual(['pr']);
    expect(opened).toEqual([]);
    await openPullRequest(host, pr, { branchView: false });
    expect(opened).toEqual([pr.links.html.href]);
    const fallback: string[] = [];
    await openPullRequest({
      openUrl: async (url: string) => { fallback.push(url); },
      openSurface: async () => { throw new Error('UNSUPPORTED'); },
    } as unknown as HostClient, pr);
    expect(fallback).toEqual([pr.links.html.href]);
  });

  test('builds the agent PR chip and trims long diffs', () => {
    const short = pullRequestChip(repo, pr, 'diff --git a/x b/x\n+ok');
    expect(short).toMatchObject({
      providerId: 'bitbucket',
      id: 'PROJ/repo#5',
      title: 'Fix bug (#5)',
      url: pr.links.html.href,
      kind: 'pull',
      author: 'Mona Lisa',
      branches: { head: 'feature', base: 'main' },
      data: { workspace: 'PROJ', slug: 'repo', id: 5 },
    });
    expect(short.text).toContain('Branches: feature → main');
    expect(short.text).toContain('Author: Mona Lisa. State: OPEN.');
    expect(short.text).not.toContain('Jira:');
    expect(short.text).not.toContain('Diff cut here');
    const withJira = pullRequestChip(repo, pr, 'diff', [
      { key: 'PROJ-7', url: 'https://jira.example.com/browse/PROJ-7' },
      { key: 'PROJ-8', url: 'https://jira.example.com/browse/PROJ-8' },
    ]);
    expect(withJira.text).toContain('Branches: feature → main\nJira: PROJ-7 — https://jira.example.com/browse/PROJ-7, PROJ-8 — https://jira.example.com/browse/PROJ-8\nAuthor: Mona Lisa.');
    const long = pullRequestChip(repo, { ...pr, description: '' }, 'x'.repeat(30_000));
    expect(long.text).toContain('(no description)');
    expect(long.text).toContain('[Diff cut here: 30000 characters in total.');
    expect(long.text.length).toBeLessThan(16_000);
  });
});
