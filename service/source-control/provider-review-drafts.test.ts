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

  test('does not duplicate posted draft comments or lose the review body on retry', async () => {
    const posted: Array<Record<string, any>> = [];
    let fails = 0;
    const { provider } = providerFor((request) => {
      if (request.path === repoPath) return json(repoRaw);
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/activities`) return json({ values: activities, isLastPage: true });
      if (request.path === `${pullPath}/diff`) return text(diffText);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as Record<string, any>;
        if (body.text === 'Second inline' && fails === 0) {
          fails += 1;
          return json({ message: 'temporary failure' }, 500);
        }
        posted.push(body);
        return json({ id: 600 + posted.length });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const create = (line: number, body: string) => call(provider, 'mutation.perform', {
      route: '/pr/review/comment',
      kind: 'change-request-review-comment',
      input: { position: { path: 'src/a.ts', side: 'new', line }, body },
      resolved: mutationResolved,
    });
    await create(1, 'First inline');
    await create(1, 'Second inline');

    const reviewInput = { verdict: 'comment', body: 'Summary note' };
    const failed = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: reviewInput,
      resolved: mutationResolved,
    });
    expect(failed.ok).toBe(false);
    expect(posted.map((entry) => entry.text)).toEqual(['First inline']);

    const reconcile = await call(provider, 'mutation.reconcile', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: reviewInput,
      resolved: mutationResolved,
    });
    expect(reconcile).toEqual({
      ok: true,
      data: { state: 'failed', result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' } },
    });

    const stateInput = { context: {}, directory: '', remote: 'origin', number: 5, project: { owner: 'PROJ', name: 'repo' } };
    const pending = await call(provider, 'reviewState', stateInput);
    expect(pending.ok).toBe(true);
    if (pending.ok) expect((pending.data as Record<string, any>).draft.comments.map((entry: any) => entry.body)).toEqual(['Second inline']);

    const retried = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input: reviewInput,
      resolved: mutationResolved,
    });
    expect(retried).toEqual({ ok: true, data: { commented: true } });
    expect(posted.map((entry) => entry.text)).toEqual(['First inline', 'Second inline', 'Summary note']);
    const done = await call(provider, 'reviewState', stateInput);
    expect(done.ok).toBe(true);
    if (done.ok) expect((done.data as Record<string, any>).draft).toBeNull();
  });

  test('propagates review body failures and reconciles until the comment exists', async () => {
    let failDescription = true;
    let postedDescription = false;
    const { provider } = providerFor((request) => {
      if (request.path === pullPath && request.method === 'GET') return json(pullRaw);
      if (request.path === `${pullPath}/comments` && request.method === 'POST') {
        const body = JSON.parse(request.body ?? '{}') as Record<string, any>;
        if (body.text === 'Description' && failDescription) {
          failDescription = false;
          return json({ message: 'temporary failure' }, 500);
        }
        postedDescription = true;
        return json({ id: 700 });
      }
      if (request.path === `${pullPath}/activities`) {
        const values = postedDescription ? [{
          action: 'COMMENTED',
          comment: { id: 700, text: 'Description', author: { name: 'mona', displayName: 'Mona Lisa' }, createdDate: 1 },
        }] : [];
        return json({ values, isLastPage: true });
      }
      return json({ message: `unexpected ${request.method} ${request.path}` }, 500);
    });
    const input = { verdict: 'comment', body: 'Description' };
    const failed = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input,
      resolved: mutationResolved,
    });
    expect(failed.ok).toBe(false);
    const pending = await call(provider, 'mutation.reconcile', {
      route: '/pr/review',
      kind: 'change-request-review',
      input,
      resolved: mutationResolved,
    });
    expect(pending).toEqual({
      ok: true,
      data: { state: 'failed', result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' } },
    });
    const retried = await call(provider, 'mutation.perform', {
      route: '/pr/review',
      kind: 'change-request-review',
      input,
      resolved: mutationResolved,
    });
    expect(retried).toEqual({ ok: true, data: { commented: true } });
    const done = await call(provider, 'mutation.reconcile', {
      route: '/pr/review',
      kind: 'change-request-review',
      input,
      resolved: mutationResolved,
    });
    expect(done).toEqual({ ok: true, data: { state: 'succeeded', result: { commented: true } } });
  });
});
