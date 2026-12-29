import { describe, expect, test } from 'bun:test';

import {
  conditionsPath,
  matches,
  prPath,
  repoPath,
  strategyId,
  strategyOf,
  toPullRequest,
  toUser,
  type DcPullRequest,
  type DcUser,
} from './work-status-mapping.ts';

const origin = 'https://bitbucket.example.com/bitbucket';
const mona: DcUser = { name: 'mona', slug: 'mona-slug', displayName: 'Mona Lisa' };
const linus: DcUser = { name: 'linus' };
const repo = { instance: { kind: 'dc' as const, origin }, owner: 'proj', slug: 'repo' };
const repoRaw = { slug: 'repo', id: 42, project: { key: 'PROJ', id: 1 } };
const pull: DcPullRequest = {
  id: 5,
  version: 3,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: true,
  createdDate: Date.parse('2026-01-02T03:04:05Z'),
  updatedDate: Date.parse('2026-01-03T03:04:05Z'),
  author: { user: mona, role: 'AUTHOR', status: 'APPROVED' },
  reviewers: [
    { user: linus, role: 'REVIEWER', status: 'APPROVED' },
    { user: { name: 'ada' }, role: 'REVIEWER', status: 'NEEDS_WORK' },
  ],
  fromRef: { id: 'refs/heads/feature', displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { id: 'refs/heads/main', displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
  properties: { commentCount: 4, openTaskCount: 2 },
};

describe('Data Center mappings', () => {
  test('maps users, participants and pull requests', () => {
    expect(toUser(mona)).toEqual({ id: 'mona-slug', display_name: 'Mona Lisa', nickname: 'mona' });
    expect(toUser(linus)).toEqual({ id: 'linus', display_name: 'linus', nickname: 'linus' });
    const mapped = toPullRequest(pull, origin);
    expect(mapped).toMatchObject({
      id: 5,
      version: 3,
      title: 'Fix bug',
      description: 'Body',
      state: 'OPEN',
      draft: true,
      author: { id: 'mona-slug', display_name: 'Mona Lisa', nickname: 'mona' },
      source: { branch: { name: 'feature' }, commit: { hash: 'a'.repeat(40) } },
      destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
      comment_count: 4,
      task_count: 2,
      links: { html: { href: `${origin}/projects/PROJ/repos/repo/pull-requests/5` } },
      instance: { kind: 'dc', origin },
    });
    expect(mapped.reviewers.map((user) => user.display_name)).toEqual(['linus', 'ada']);
    expect(mapped.participants).toEqual([
      { user: { id: 'mona-slug', display_name: 'Mona Lisa', nickname: 'mona' }, role: 'PARTICIPANT', approved: true, state: 'approved' },
      { user: { id: 'linus', display_name: 'linus', nickname: 'linus' }, role: 'REVIEWER', approved: true, state: 'approved' },
      { user: { id: 'ada', display_name: 'ada', nickname: 'ada' }, role: 'REVIEWER', approved: false, state: 'changes_requested' },
    ]);
    const defaults = toPullRequest({ ...pull, description: undefined, draft: undefined, properties: undefined, reviewers: undefined }, origin);
    expect(defaults).toMatchObject({ description: '', draft: false, comment_count: 0, task_count: 0, reviewers: [] });
  });

  test('maps strategies, paths and ref matchers', () => {
    expect(strategyOf('squash')).toBe('squash');
    expect(strategyOf('no-ff')).toBe('merge_commit');
    expect(strategyOf('future')).toBe('future');
    expect(strategyId('merge_commit')).toBe('no-ff');
    expect(strategyId('future')).toBe('future');
    expect(repoPath(repo)).toBe('/rest/api/1.0/projects/PROJ/repos/repo');
    expect(repoPath({ ...repo, owner: '~jdoe' })).toBe('/rest/api/1.0/users/jdoe/repos/repo');
    expect(prPath(repo, 5)).toBe('/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5');
    expect(conditionsPath(repo)).toBe('/rest/default-reviewers/1.0/projects/PROJ/repos/repo/conditions');
    expect(conditionsPath({ ...repo, owner: '~jdoe' })).toBe('/rest/default-reviewers/1.0/users/jdoe/repos/repo/conditions');
    expect(matches(undefined, 'main')).toBe(false);
    expect(matches({ id: 'ANY_REF_MATCHER_ID' }, undefined)).toBe(true);
    expect(matches({ id: 'refs/heads/main' }, 'main')).toBe(true);
    expect(matches({ id: 'refs/heads/release/*' }, 'release/1.0')).toBe(true);
    expect(matches({ id: 'refs/heads/release/*' }, 'main')).toBe(false);
    expect(matches({ id: 'refs/heads/main' }, undefined)).toBe(false);
  });

  test('maps partial pull request data safely', () => {
    const partial = toPullRequest({
      id: 'bad',
      state: 'UNKNOWN',
      author: 'bad',
      reviewers: 'bad',
      fromRef: null,
      toRef: null,
      createdDate: 1e20,
      updatedDate: 'bad',
      properties: { commentCount: 'bad', openTaskCount: 3 },
    } as any, origin);
    expect(partial).toMatchObject({
      id: 0,
      title: '',
      description: '',
      state: 'OPEN',
      draft: false,
      author: { id: '', display_name: '' },
      source: { branch: { name: '' } },
      destination: { branch: { name: '' }, repository: { full_name: '/' } },
      reviewers: [],
      participants: [],
      comment_count: 0,
      task_count: 3,
      created_on: '',
      updated_on: '',
    });
    expect(partial.version).toBeUndefined();
  });
});
