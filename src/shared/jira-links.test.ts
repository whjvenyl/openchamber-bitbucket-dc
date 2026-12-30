import { describe, expect, test } from 'bun:test';

import {
  jiraLinksFor,
  jiraLinksForPullRequest,
  jiraOptionsFromSettings,
  jiraReferencesFor,
  normalizeJiraBaseUrl,
  parseJiraProjectKeys,
} from './jira-links.ts';

describe('Jira issue links from PR context', () => {
  test('normalizes the optional base URL and project-key filter', () => {
    expect(normalizeJiraBaseUrl(' https://jira.example.com/bitbucket/ ')).toBe('https://jira.example.com/bitbucket');
    expect(normalizeJiraBaseUrl('http://localhost:8080/')).toBe('http://localhost:8080');
    expect(normalizeJiraBaseUrl('ftp://jira.example.com')).toBe('');
    expect(normalizeJiraBaseUrl('https://user:pw@jira.example.com')).toBe('');
    expect(normalizeJiraBaseUrl('https://jira.example.com?x=1')).toBe('');
    expect(parseJiraProjectKeys(' proj, ENG\nproj ')).toEqual(['PROJ', 'ENG']);
    expect(parseJiraProjectKeys(['orbit', 'bad key', 'A'])).toEqual(['ORBIT']);
    expect(jiraOptionsFromSettings({ 'jira-url': 'https://jira.example.com', 'jira-projects': 'PROJ' })).toEqual({
      baseUrl: 'https://jira.example.com', projectKeys: 'PROJ',
    });
    expect(jiraOptionsFromSettings(null)).toEqual({ baseUrl: '', projectKeys: '' });
  });

  test('extracts bare keys from branches, titles and descriptions', () => {
    const links = jiraLinksFor(
      ['feature/PROJ-123-login-fix', 'PROJ-456 Follow-up', 'See PROJ-123 and OTHER-9.'],
      { baseUrl: 'https://jira.example.com/jira/' },
    );
    expect(links).toEqual([
      { key: 'PROJ-123', url: 'https://jira.example.com/jira/browse/PROJ-123' },
      { key: 'PROJ-456', url: 'https://jira.example.com/jira/browse/PROJ-456' },
      { key: 'OTHER-9', url: 'https://jira.example.com/jira/browse/OTHER-9' },
    ]);
  });

  test('prefers explicit Jira URLs, works without a base URL, and skips duplicates', () => {
    const links = jiraLinksFor([
      'PROJ-123',
      'Fixes https://jira.example.com/jira/browse/proj-123?atlOrigin=abc and ENG-7.',
      'https://not-jira.example.com/PROJ-999',
      'https://jira.example.com/browse/PROJ-123',
    ], { baseUrl: 'https://jira.example.com' });
    expect(links).toEqual([
      { key: 'PROJ-123', url: 'https://jira.example.com/jira/browse/PROJ-123' },
      { key: 'ENG-7', url: 'https://jira.example.com/browse/ENG-7' },
    ]);

    const markdown = jiraLinksFor([
      'See [PROJ-9](https://jira.example.com/browse/PROJ-9) and `https://jira.example.com/browse/ENG-2`.',
    ]);
    expect(markdown).toEqual([
      { key: 'PROJ-9', url: 'https://jira.example.com/browse/PROJ-9' },
      { key: 'ENG-2', url: 'https://jira.example.com/browse/ENG-2' },
    ]);
  });

  test('project filters apply to both URL and bare forms', () => {
    const filtered = jiraLinksFor([
      'PROJ-1 ENG-2 UTF-8',
      'https://jira.example.com/browse/OPS-3',
    ], { baseUrl: 'https://jira.example.com', projectKeys: 'proj, eng' });
    expect(filtered).toEqual([
      { key: 'PROJ-1', url: 'https://jira.example.com/browse/PROJ-1' },
      { key: 'ENG-2', url: 'https://jira.example.com/browse/ENG-2' },
    ]);
  });

  test('ignores technical-looking keys when no project allowlist is set', () => {
    expect(jiraLinksFor(['UTF-8 and ISO-8601 and real PROJ-7'], { baseUrl: 'https://jira.example.com' })).toEqual([
      { key: 'PROJ-7', url: 'https://jira.example.com/browse/PROJ-7' },
    ]);
    expect(jiraLinksFor(['UTF-8 and PROJ-7'], { baseUrl: 'https://jira.example.com', projectKeys: 'UTF' })).toEqual([
      { key: 'UTF-8', url: 'https://jira.example.com/browse/UTF-8' },
    ]);
    expect(jiraLinksFor(['PROJ-7'], { baseUrl: 'not a url' })).toEqual([]);
  });

  test('strips credentials from explicit Jira URLs', () => {
    expect(jiraLinksFor(['https://user:pw@jira.example.com/jira/browse/PROJ-1?x=1'])).toEqual([
      { key: 'PROJ-1', url: 'https://jira.example.com/jira/browse/PROJ-1' },
    ]);
  });

  test('maps Jira links to source-control references', () => {
    expect(jiraReferencesFor([
      { key: 'PROJ-8', url: 'https://jira.example.com/browse/PROJ-8' },
      { key: 'ENG-42', url: 'https://jira.example.com/browse/ENG-42' },
    ])).toEqual([
      { kind: 'issue', number: 8, url: 'https://jira.example.com/browse/PROJ-8', createdAt: null, title: 'PROJ-8', repo: 'PROJ' },
      { kind: 'issue', number: 42, url: 'https://jira.example.com/browse/ENG-42', createdAt: null, title: 'ENG-42', repo: 'ENG' },
    ]);
  });

  test('reads the branch, title and description of a pull request', () => {
    const pr = {
      source: { branch: { name: 'feature/PROJ-12' } },
      title: 'PROJ-34 follow-up',
      description: 'Closes https://jira.example.com/browse/PROJ-56.',
    };
    expect(jiraLinksForPullRequest(pr, { baseUrl: 'https://jira.example.com' })).toEqual([
      { key: 'PROJ-56', url: 'https://jira.example.com/browse/PROJ-56' },
      { key: 'PROJ-12', url: 'https://jira.example.com/browse/PROJ-12' },
      { key: 'PROJ-34', url: 'https://jira.example.com/browse/PROJ-34' },
    ]);
  });
});
