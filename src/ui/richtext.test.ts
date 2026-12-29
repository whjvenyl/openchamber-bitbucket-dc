import { describe, expect, test } from 'bun:test';

import { renderMarkdown, resolveUrl } from './richtext.ts';

describe('PR markdown rendering', () => {
  test('keeps raw HTML off while rendering Markdown and tables', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n**bold**\n\n| A | B |\n| - | - |\n| 1 | 2 |');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<table>');
  });

  test('turns Bitbucket image size attributes into inline sizing', () => {
    const html = renderMarkdown('![chart](https://example.com/chart.png){width=240 height=120}');
    expect(html).toContain('style="width:240px;height:120px"');
    expect(html).toContain('class="bb-image-inline"');
    expect(html).not.toContain('{width=240 height=120}');
    const ignored = renderMarkdown('![chart](https://example.com/chart.png){width=9999 height=bad}');
    expect(ignored).not.toContain('bb-image-inline');
    expect(ignored).toContain('{width=9999 height=bad}');
  });

  test('allows only http and https URLs, resolving relatives against a base', () => {
    expect(resolveUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(resolveUrl('/raw/a.png', 'https://example.com/bitbucket/')).toBe('https://example.com/raw/a.png');
    expect(resolveUrl('javascript:alert(1)', 'https://example.com')).toBeUndefined();
    expect(resolveUrl('data:text/html,hi')).toBeUndefined();
    expect(resolveUrl('not a url')).toBeUndefined();
  });
});
