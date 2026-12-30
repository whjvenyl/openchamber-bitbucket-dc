import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const read = (relative: string): string => fs.readFileSync(path.join(root, relative), 'utf8');
const exists = (relative: string): boolean => {
  const absolute = path.join(root, relative);
  return fs.existsSync(absolute) && fs.statSync(absolute).size > 0;
};

const relativeLinks = (markdown: string): string[] =>
  [...markdown.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1] ?? '')
    .filter((target) => target !== '' && !target.startsWith('http') && !target.startsWith('#'))
    .map((target) => target.split('#')[0] ?? '');

describe('README and feature docs', () => {
  test('README links to detailed feature docs and referenced files exist', () => {
    const readme = read('README.md');
    expect(exists('docs/features.md')).toBe(true);
    expect(readme).toContain('docs/features.md');
    expect(readme).toContain('ARCHITECTURE.md');
    expect(exists('ARCHITECTURE.md')).toBe(true);
    expect(exists('LICENSE')).toBe(true);
    for (const image of [...readme.matchAll(/docs\/[\w./-]+\.(?:png|svg)/g)].map((match) => match[0] ?? '')) {
      expect(exists(image)).toBe(true);
    }
  });

  test('docs/features.md keeps the detailed sections and every relative link resolves', () => {
    const features = read('docs/features.md');
    for (const heading of [
      'Surfaces and scopes',
      'Repositories and detection',
      'Pull request behaviour',
      'Jira links',
      'Agent waits',
      'Tokens and access',
      'Limits and Data Center notes',
      'Limit reference',
    ]) {
      expect(features).toContain(heading);
    }
    for (const file of ['README.md', 'docs/features.md']) {
      const directory = path.posix.dirname(file);
      for (const target of relativeLinks(read(file))) {
        expect(exists(path.posix.normalize(path.posix.join(directory, target)))).toBe(true);
      }
    }
  });

  test('release docs stay aligned with package.json version', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string };
    const readme = read('README.md');
    expect(readme).toContain(`version ${pkg.version}`);
    expect(readme).toContain(`#v${pkg.version}`);
    expect(read('.github/workflows/release.yml')).toContain('status/index.html status/main.js background/index.html background/main.js service/main.js');
  });
});
