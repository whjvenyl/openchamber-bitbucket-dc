import { describe, expect, test } from 'bun:test';
import type { SourceControlOutboundRequest, SourceControlOutboundResponse } from '@openchamber/sdk';

import { createApi, type Forge } from './client.ts';
import type { ServiceContext } from './client.ts';
import {
  findPullComment,
  hasComment,
  mergeStrategyFor,
  mergeStrategyId,
  pullPath,
  readResolved,
  repoRef,
  reviewerNames,
  reviewStatusOf,
  visitComments,
} from './mutation-support.ts';
import type { DcActivity } from './types.ts';

const instance = 'https://bitbucket.example.com';
const repoPath = '/rest/api/1.0/projects/PROJ/repos/repo';
const project = { owner: 'PROJ', name: 'repo' };
const mona = { id: 1, name: 'mona', slug: 'mona', displayName: 'Mona' };
const linus = { id: 2, name: 'linus', slug: 'linus', displayName: 'Linus' };

const context = (handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse) => {
  const requests: SourceControlOutboundRequest[] = [];
  const forge: Forge = {
    request: async (_handle, request) => {
      requests.push(request);
      return handler(request);
    },
  };
  const call = { session: { instance, handle: 'h', user: { id: 1, login: 'mona' } }, identity: { provider: 'ext-bitbucket', instance } };
  const ctx: ServiceContext = { call, api: createApi(call, forge), remoteUrl: async () => `${instance}/scm/PROJ/repo.git` };
  return { ctx, requests };
};

const json = (body: unknown, status = 200): SourceControlOutboundResponse => ({ status, headers: {}, body: JSON.stringify(body) });

describe('mutation support helpers', () => {
  test('maps merge methods to enabled Bitbucket strategies', () => {
    const settings = {
      mergeConfig: {
        defaultStrategy: { id: 'squash', enabled: true },
        strategies: [
          { id: 'no-ff', enabled: true },
          { id: 'squash', enabled: true },
          { id: 'rebase-no-ff', enabled: false },
        ],
      },
    };
    expect(mergeStrategyId(settings, 'merge')).toBe('no-ff');
    expect(mergeStrategyId(settings, 'squash')).toBe('squash');
    expect(mergeStrategyId({}, 'merge')).toBe('no-ff');
    expect(mergeStrategyId({}, 'rebase')).toBe('rebase-no-ff');
    expect(() => mergeStrategyId(settings, 'rebase')).toThrow('The repository does not enable the "rebase" merge method');
    expect(() => mergeStrategyId(settings, 'fast-forward')).toThrow('merge method must be merge, squash or rebase');
  });

  test('loads merge strategy settings from the repository', async () => {
    const valid = context((request) => {
      expect(request.path).toBe(`${repoPath}/settings/pull-requests`);
      return json({ mergeConfig: { strategies: [{ id: 'squash', enabled: true }] } });
    });
    expect(await mergeStrategyFor(valid.ctx, project, 'squash')).toBe('squash');
    const invalid = context(() => json({}));
    await expect(mergeStrategyFor(invalid.ctx, project, 'fast-forward')).rejects.toMatchObject({ status: 400 });
    expect(invalid.requests).toHaveLength(0);
  });

  test('reads resolved mutation targets and builds paths and repository refs', () => {
    expect(readResolved({
      resolved: {
        providerTarget: { owner: 'PROJ', name: 'repo', number: 5, headOwner: 'FORK', headName: 'repo' },
        target: { head: 'feature' },
      },
    })).toEqual({
      providerTarget: { owner: 'PROJ', name: 'repo', number: 5, headOwner: 'FORK', headName: 'repo' },
      target: { head: 'feature' },
    });
    expect(readResolved({})).toEqual({ providerTarget: { owner: '', name: '' }, target: {} });
    expect(pullPath(project, 5)).toBe(`${repoPath}/pull-requests/5`);
    expect(repoRef('PROJ', 'repo')).toEqual({ slug: 'repo', project: { key: 'PROJ' } });
    expect(repoRef('~jdoe', 'repo')).toEqual({ slug: 'repo' });
  });

  test('reads reviewer names and review status by login or slug', () => {
    const pull = {
      id: 5,
      title: 'x',
      state: 'OPEN',
      fromRef: { displayId: 'feature' },
      toRef: { displayId: 'main' },
      reviewers: [{ user: mona, status: 'APPROVED' }, { user: { slug: 'sluggy' }, status: 'UNAPPROVED' }],
      participants: [{ user: linus, status: 'NEEDS_WORK' }],
    };
    expect(reviewerNames(pull)).toEqual(['mona', 'sluggy']);
    expect(reviewerNames({ ...pull, reviewers: [] })).toEqual([]);
    expect(reviewStatusOf(pull, 'mona')).toBe('APPROVED');
    expect(reviewStatusOf(pull, 'linus')).toBe('NEEDS_WORK');
    expect(reviewStatusOf(pull, 'sluggy')).toBe('UNAPPROVED');
    expect(reviewStatusOf(pull, 'missing')).toBe('');
  });

  test('walks nested comments and finds a matching comment in activities', async () => {
    const activities: DcActivity[] = [
      { action: 'APPROVED', user: linus },
      {
        action: 'COMMENTED',
        comment: {
          id: 1,
          text: 'Root',
          author: mona,
          comments: [
            { id: 2, text: 'Reply', author: linus, comments: [{ id: 3, text: 'Nested', author: mona }] },
          ],
        },
      },
    ];
    const seen: number[] = [];
    expect(visitComments(activities, (entry) => {
      seen.push(entry.id ?? -1);
      return entry.id === 2;
    })).toBe(true);
    expect(seen).toEqual([1, 2]);
    expect(hasComment(activities, 'linus', 'Reply')).toBe(true);
    expect(hasComment(activities, 'mona', 'Reply')).toBe(false);
    expect(hasComment(activities, 'mona', 'Root')).toBe(true);

    const ctx = context((request) => {
      expect(request.path).toBe(`${repoPath}/pull-requests/5/activities`);
      return json({ values: activities, isLastPage: true });
    });
    expect(await findPullComment(ctx.ctx, project, 5, '3')).toMatchObject({ id: 3, text: 'Nested' });
    expect(await findPullComment(ctx.ctx, project, 5, 'missing')).toBeNull();
  });
});
