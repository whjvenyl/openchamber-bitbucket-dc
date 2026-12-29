import { describe, expect, test } from 'bun:test';

import { mapPullComments, normalizeBitbucketMarkdown } from './mapping.ts';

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
});
