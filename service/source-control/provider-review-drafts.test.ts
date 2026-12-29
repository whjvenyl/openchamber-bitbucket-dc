import { describe, expect, test } from 'bun:test';

import {
  activities,
  call,
  diffText,
  json,
  mutationResolved,
  providerFor,
  pullPath,
  pullRaw,
  repoPath,
  repoRaw,
  text,
} from './provider-test-fixtures.ts';

describe('Bitbucket source-control provider — review drafts', () => {
  test('manages inline review drafts and returns existing threads in review state', async () => {
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath) return json(pullRaw);
      if (request.path === `${pullPath}/activities`) return json({ values: activities, isLastPage: true });
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const created = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment',
      kind: 'change-request-review-comment',
      input: { position: { path: 'src/a.ts', side: 'new', line: 10 }, body: 'Inline note' },
      resolved: mutationResolved,
    });
    expect(created).toEqual({ ok: true, data: {} });

    const stateInput = { context: {}, directory: '', remote: 'origin', number: 5, project: { owner: 'PROJ', name: 'repo' } };
    const state = await call(provider, 'reviewState', stateInput);
    expect(state.ok).toBe(true);
    if (!state.ok) return;
    const data = state.data as Record<string, any>;
    expect(data).toMatchObject({
      connected: true,
      viewerIsAuthor: true,
      headSha: 'a'.repeat(40),
      truncated: false,
    });
    expect(data.draft.comments).toHaveLength(1);
    expect(data.draft.comments[0]).toMatchObject({
      path: 'src/a.ts',
      side: 'new',
      line: 10,
      startLine: null,
      body: 'Inline note',
      author: { login: 'mona' },
    });
    expect(data.threads).toHaveLength(1);
    expect(data.threads[0]).toMatchObject({
      id: '101',
      path: 'src/a.ts',
      side: 'new',
      line: 10,
      startLine: null,
      resolved: false,
      canReply: true,
      canResolve: true,
    });
    expect(data.threads[0].comments).toHaveLength(2);

    const commentId = String(data.draft.comments[0].id);
    const updated = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment/update',
      kind: 'change-request-review-comment-update',
      input: { commentId, body: 'Edited note' },
      resolved: mutationResolved,
    });
    expect(updated).toEqual({ ok: true, data: {} });
    const afterUpdate = await call(provider, 'reviewState', stateInput);
    expect(afterUpdate.ok).toBe(true);
    if (afterUpdate.ok) expect((afterUpdate.data as Record<string, any>).draft.comments[0].body).toBe('Edited note');

    const deleted = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment/delete',
      kind: 'change-request-review-comment-delete',
      input: { commentId },
      resolved: mutationResolved,
    });
    expect(deleted).toEqual({ ok: true, data: {} });
    const afterDelete = await call(provider, 'reviewState', stateInput);
    expect(afterDelete.ok).toBe(true);
    if (afterDelete.ok) expect((afterDelete.data as Record<string, any>).draft).toBeNull();
  });
  test('publishes draft inline comments when submitting a review', async () => {
    const posted: Array<Record<string, any>> = [];
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/diff`) return text(diffText);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        posted.push(JSON.parse(request.body ?? '{}') as Record<string, any>);
        return json({ id: 500 + posted.length });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const created = await call(provider, 'mutation.perform', {
      route: '/pr/review/comment',
      kind: 'change-request-review-comment',
      input: { position: { path: 'src/a.ts', side: 'new', line: 1 }, body: 'Inline note' },
      resolved: mutationResolved,
    });
    expect(created).toEqual({ ok: true, data: {} });
    const review = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: { verdict: 'comment', body: 'Summary note' },
      resolved: mutationResolved,
    });
    expect(review).toEqual({ ok: true, data: { commented: true } });
    expect(posted).toEqual([
      {
        text: 'Inline note',
        anchor: { path: 'src/a.ts', line: 1, lineType: 'ADDED', fileType: 'TO' },
      },
      { text: 'Summary note' },
    ]);
  });
});
