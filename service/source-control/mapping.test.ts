import { describe, expect, test } from 'bun:test';

import { mapCI, mapCommits, mapPull, mapPullComments, mapReviewData, mapReviewThreads, normalizeBitbucketMarkdown } from './mapping.ts';

describe('Bitbucket Markdown normalization', () => {
  test('strips image size attributes appended by Bitbucket', () => {
    const body = [
      '| Package | Change | Age | Confidence |',
      '|---|---|---|---|',
      '| pkg | `1.0.0` → `2.0.0` | ![age](https://example.com/age.svg?slim=true){height=20} | ![confidence](https://example.com/confidence.svg){width=80,height=20} |',
    ].join('\n');
    const normalized = normalizeBitbucketMarkdown(body);
    expect(normalized).toContain('![age](https://example.com/age.svg?slim=true) |');
    expect(normalized).toContain('![confidence](https://example.com/confidence.svg) |');
    expect(normalized).not.toContain('{height=20}');
    expect(normalized).not.toContain('{width=80,height=20}');
  });

  test('keeps unrelated braces and ordinary Markdown untouched', () => {
    const body = 'Use `{height=20}` in code or text {example}.';
    expect(normalizeBitbucketMarkdown(body)).toBe(body);
  });
});

describe('comment thread mapping', () => {
  test('groups general comment replies under their root thread', () => {
    const call = {
      identity: { provider: 'ext-bitbucket', instance: 'https://bitbucket.example.com' },
      session: { instance: 'https://bitbucket.example.com', handle: 'h', user: { id: 1, login: 'mona' } },
    } as any;
    const activities = [{
      action: 'COMMENTED',
      comment: {
        id: 1,
        text: 'Root',
        author: { id: 1, name: 'mona', displayName: 'Mona' },
        createdDate: 1,
        comments: [{
          id: 2,
          text: 'Reply',
          author: { id: 2, name: 'linus', displayName: 'Linus' },
          createdDate: 2,
        }],
      },
    }];
    const result = mapPullComments(call, activities, 'https://bitbucket.example.com/pr/1');
    expect(result.issueComments).toHaveLength(2);
    expect(result.issueComments[0]?.thread).toMatchObject({ id: '1', resolved: false, resolvable: true, first: true });
    expect(result.issueComments[1]?.thread).toMatchObject({ id: '1', resolved: false, resolvable: true, first: false });
  });

  test('tolerates malformed upstream fields, arrays and timestamps', () => {
    const call = {
      identity: { provider: 'ext-bitbucket', instance: 'https://bitbucket.example.com' },
      session: { instance: 'https://bitbucket.example.com', handle: 'h', user: { id: 1, login: 'mona' } },
    } as any;
    const project = {
      id: '42', owner: 'PROJ', name: 'repo', url: 'https://bitbucket.example.com/projects/PROJ/repos/repo',
      provider: 'ext-bitbucket', instance: 'https://bitbucket.example.com',
    } as any;
    const pull = mapPull(call, {
      id: 5,
      state: 'OPEN',
      createdDate: 1e20,
      updatedDate: 'bad',
      fromRef: { displayId: 'feature', latestCommit: 'a'.repeat(40) },
      toRef: null,
      reviewers: 'bad',
    } as any, project);
    expect(pull).toMatchObject({ number: 5, title: '', base: '', head: 'feature', headSha: 'a'.repeat(40), author: null });
    expect(pull.createdAt).toBeUndefined();
    expect(pull.updatedAt).toBeUndefined();

    const comments = mapPullComments(call, [
      null,
      'broken',
      { action: 'COMMENTED', comment: null },
      { action: 'COMMENTED', comment: { id: 1, text: 42, author: 'bad', comments: 'bad' } },
    ] as any, 'https://bitbucket.example.com/pr/1');
    expect(comments.issueComments).toHaveLength(1);
    expect(comments.issueComments[0]).toMatchObject({ id: '1', body: '' });

    const threads = mapReviewThreads(call, [
      { action: 'COMMENTED', comment: { id: 2, anchor: { path: 'src/a.ts' }, comments: 'bad' } },
    ] as any, 'https://bitbucket.example.com/pr/1');
    expect(threads.truncated).toBe(false);
    expect(threads.threads).toHaveLength(1);
    expect(threads.threads[0]).toMatchObject({ id: '2', path: 'src/a.ts', comments: [{ id: '2', body: '' }] });

    const review = mapReviewData(call, { reviewers: 'bad', participants: [null], author: 'bad' } as any, [null, 'bad'] as any, 'url');
    expect(review).toEqual({ reviewers: [], reviewerStates: [], reviews: [], verdicts: [] });

    const ci = mapCI(call, [{ key: 1, name: {}, state: 42, url: 5 }] as any, true);
    expect(ci).toMatchObject({
      summary: { state: 'pending', total: 1, success: 0, failure: 0, pending: 1 },
      runs: [expect.objectContaining({ id: 'build-0', name: 'Bitbucket build' })],
    });

    const commits = mapCommits({ url: 'https://bitbucket.example.com/projects/PROJ/repos/repo' }, [
      null,
      { id: 5, message: 42 },
      { id: 'c'.repeat(40), message: 'ok' },
    ] as any);
    expect(commits).toHaveLength(1);
    expect(commits[0]?.headline).toBe('ok');
  });
});
