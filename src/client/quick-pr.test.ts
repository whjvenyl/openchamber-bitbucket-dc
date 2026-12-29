import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { pullForDirectory } from './quick-pr.ts';
import type { PullRequest, Repo } from '../shared/panel-types.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const repo: Repo = { instance: { kind: 'dc', origin }, owner: 'PROJ', slug: 'repo' };
const pr: PullRequest = {
  id: 5,
  title: 'Fix bug',
  description: '',
  state: 'OPEN',
  draft: false,
  author: { id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' },
  source: { branch: { name: 'feature/work' }, commit: { hash: 'a'.repeat(40) } },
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

const fakeHost = (options: { connected?: boolean; branch?: string; pr?: PullRequest | null } = {}) => {
  const calls: Array<{ path: string; body: any }> = [];
  const client = {
    serviceRequest: async (request: { path: string; body?: string }) => {
      const body = request.body ? JSON.parse(request.body) : undefined;
      calls.push({ path: request.path, body });
      if (request.path !== '/panel') return { status: 404, body: '{}' };
      if (body.action === 'config') {
        return {
          status: 200,
          body: JSON.stringify(options.connected === false ? { server: '', hasToken: false } : { server: origin, hasToken: true }),
        };
      }
      if (body.action === 'pullRequestForBranch') {
        return { status: 200, body: JSON.stringify(options.pr === undefined ? pr : options.pr) };
      }
      return { status: 200, body: '{}' };
    },
    stat: async (path: string) => ({ kind: path === '.git' ? 'directory' : 'missing', size: 0, mtime: 0 }),
    readFile: async (path: string) => {
      if (path === '.git/config') return { content: `[remote "origin"]\n\turl = ${origin}/scm/PROJ/repo.git\n` };
      if (path === '.git/HEAD') return { content: `ref: refs/heads/${options.branch ?? 'feature/work'}\n` };
      throw new Error('missing');
    },
    listDir: async () => { throw new Error('missing'); },
  } as unknown as HostClient;
  return { client, calls };
};

describe('background PR lookup', () => {
  test('finds the root repository PR for the checked-out branch', async () => {
    const app = fakeHost();
    const found = await pullForDirectory(app.client, '/workspace/repo');
    expect(found.repo).toEqual(repo);
    expect(found.pr.id).toBe(5);
    expect(found.branch).toBe('feature/work');
    expect(found.localPath).toBe('');
    expect(app.calls.find((call) => call.body?.action === 'pullRequestForBranch')?.body).toEqual({
      action: 'pullRequestForBranch',
      repo,
      branch: 'feature/work',
    });
  });

  test('uses an explicit branch and reports missing connection, project, git or PR', async () => {
    const branch = fakeHost();
    const explicit = await pullForDirectory(branch.client, '/workspace/repo', 'other-branch');
    expect(explicit.branch).toBe('other-branch');
    expect(branch.calls.find((call) => call.body?.action === 'pullRequestForBranch')?.body.branch).toBe('other-branch');

    await expect(pullForDirectory(fakeHost({ connected: false }).client, '/workspace/repo')).rejects.toThrow('Data Center server URL');
    await expect(pullForDirectory(fakeHost().client, null)).rejects.toThrow('Open a project');
    await expect(pullForDirectory(fakeHost({ pr: null }).client, '/workspace/repo')).rejects.toThrow('feature/work: no PR.');
    await expect(pullForDirectory(fakeHost({ branch: '' }).client, '/workspace/repo')).rejects.toThrow('HEAD is detached');
  });
});
