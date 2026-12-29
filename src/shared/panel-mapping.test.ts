import { describe, expect, test } from 'bun:test';

import {
  buildState,
  conditionsPath,
  matches,
  prPath,
  readError,
  repoPath,
  strategyId,
  strategyOf,
  toComment,
  toPullRequest,
  toUser,
  type DcPullRequest,
  type DcUser,
} from './panel-mapping.ts';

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

describe('panel Data Center mappings', () => {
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
      close_source_branch: false,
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

  test('maps comments including inline anchors, tasks and permission flags', () => {
    const comment = toComment({
      id: 10,
      version: 7,
      text: 'Hello',
      author: mona,
      createdDate: Date.parse('2026-01-04T00:00:00Z'),
      severity: 'BLOCKER',
      state: 'RESOLVED',
      threadResolved: true,
      anchor: { path: 'src/a.ts', line: 4, lineType: 'ADDED', fileType: 'TO', orphaned: true },
      permittedOperations: { transitionable: false },
    });
    expect(comment).toEqual({
      id: 10,
      content: { raw: 'Hello' },
      user: { id: 'mona-slug', display_name: 'Mona Lisa', nickname: 'mona' },
      created_on: '2026-01-04T00:00:00.000Z',
      deleted: false,
      inline: true,
      anchor: { path: 'src/a.ts', line: 4, lineType: 'ADDED', fileType: 'TO', orphaned: true },
      task: true,
      taskState: 'RESOLVED',
      threadResolved: true,
      version: 7,
      canTransition: false,
    });
    const deleted = toComment({ id: 11, author: linus, createdDate: 0, state: 'DELETED', text: undefined });
    expect(deleted).toMatchObject({ id: 11, deleted: true, inline: false, content: { raw: '' }, created_on: '1970-01-01T00:00:00.000Z' });
  });

  test('parses error bodies, strategies, paths and ref matchers', () => {
    expect(readError(500, JSON.stringify({ errors: [{ message: 'Nested failure' }] }))).toBe('Nested failure');
    expect(readError(500, JSON.stringify({ message: 'Top failure' }))).toBe('Top failure');
    expect(readError(503, 'not json')).toBe('Bitbucket answered 503');
    expect(strategyOf('squash')).toBe('squash');
    expect(strategyOf('no-ff')).toBe('merge_commit');
    expect(strategyOf('future')).toBe('future');
    expect(strategyId('merge_commit')).toBe('no-ff');
    expect(strategyId('future')).toBe('future');
    expect(buildState('SUCCESSFUL')).toBe('passed');
    expect(buildState('FAILED')).toBe('failed');
    expect(buildState('INPROGRESS')).toBe('running');
    expect(buildState('STOPPED')).toBe('stopped');
    expect(buildState('OTHER' as never)).toBe('pending');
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
});
