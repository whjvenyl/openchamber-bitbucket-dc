import { describe, expect, test } from 'bun:test';

import { normalizeBitbucketMarkdown } from './mapping.ts';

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
