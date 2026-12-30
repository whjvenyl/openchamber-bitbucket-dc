// Optional Jira issue links discovered from PR branches, titles and text.
// This module only builds URLs; it never reads Jira credentials or calls Jira.

export type JiraLink = { key: string; url: string };

export type JiraLinkOptions = {
  /** Optional Jira server base URL used for bare issue keys. */
  baseUrl?: string;
  /** Optional comma/space separated Jira project keys to limit detection. */
  projectKeys?: string | readonly string[];
};

const ISSUE_KEY = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]+-\d+)(?![A-Za-z0-9_])/g;
const URL_PATTERN = /https?:\/\/[^\s<>()\[\]{}"'`]+/g;
const BROWSE_PATH = /^(.*\/browse\/)([A-Za-z][A-Za-z0-9_]+-\d+)\/?$/i;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,63}$/;

// Common technical tokens that look like Jira keys. An explicit project-key
// list overrides this blocklist.
const IGNORED_PROJECTS = new Set([
  'ASCII', 'CSS', 'CSV', 'ECMA', 'ES', 'GIF', 'HTML', 'HTTP', 'HTTPS', 'IEEE',
  'ISO', 'JDK', 'JPG', 'JSON', 'JVM', 'MD', 'PDF', 'PNG', 'RFC', 'SHA', 'SQL',
  'SVG', 'TLS', 'TOML', 'URI', 'URL', 'UTF', 'UUID', 'XML', 'YAML',
]);

export const normalizeJiraBaseUrl = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed === '') return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
};

export const parseJiraProjectKeys = (value: unknown): string[] => {
  const parts = Array.isArray(value)
    ? value.map((entry) => String(entry))
    : typeof value === 'string'
      ? value.split(/[\s,]+/)
      : [];
  const keys = new Set<string>();
  for (const part of parts) {
    const key = part.trim().toUpperCase();
    if (PROJECT_KEY.test(key)) keys.add(key);
  }
  return [...keys];
};

export const jiraOptionsFromSettings = (settings: Record<string, string> | null | undefined): JiraLinkOptions => ({
  baseUrl: settings?.['jira-url'] ?? '',
  projectKeys: settings?.['jira-projects'] ?? '',
});

const browseLink = (raw: string, allowed: ReadonlySet<string> | null): JiraLink | null => {
  const cleaned = raw.replace(/[.,;:!?*_~]+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  const match = BROWSE_PATH.exec(parsed.pathname);
  if (!match?.[1] || !match[2]) return null;
  const key = match[2].toUpperCase();
  if (allowed && !allowed.has(key.slice(0, key.lastIndexOf('-')))) return null;
  return {
    key,
    url: `${parsed.origin}${match[1]}${key}`,
  };
};

/** Jira issue links from full Jira URLs and/or bare `PROJ-123` keys. */
export const jiraLinksFor = (
  sources: ReadonlyArray<string | null | undefined>,
  options: JiraLinkOptions = {},
): JiraLink[] => {
  const baseUrl = normalizeJiraBaseUrl(options.baseUrl);
  const projectKeys = parseJiraProjectKeys(options.projectKeys);
  const allowed = projectKeys.length > 0 ? new Set(projectKeys) : null;
  const links = new Map<string, string>();
  const texts = sources.filter((source): source is string => typeof source === 'string' && source.trim() !== '');

  // Explicit Jira URLs win over bare keys and work without a configured base.
  for (const text of texts) {
    for (const match of text.matchAll(URL_PATTERN)) {
      const link = browseLink(match[0], allowed);
      if (link && !links.has(link.key)) links.set(link.key, link.url);
    }
  }

  if (baseUrl) {
    for (const text of texts) {
      const withoutUrls = text.replace(URL_PATTERN, ' ');
      for (const match of withoutUrls.matchAll(ISSUE_KEY)) {
        const key = match[1];
        if (!key) continue;
        const project = key.slice(0, key.lastIndexOf('-'));
        if (allowed) {
          if (!allowed.has(project)) continue;
        } else if (IGNORED_PROJECTS.has(project)) {
          continue;
        }
        if (!links.has(key)) links.set(key, `${baseUrl}/browse/${key}`);
      }
    }
  }

  return [...links].map(([key, url]) => ({ key, url }));
};

/** Jira links from the branch, title and description of a pull request. */
export const jiraLinksForPullRequest = (
  pr: { source: { branch: { name: string } }; title: string; description: string },
  options: JiraLinkOptions = {},
): JiraLink[] => jiraLinksFor([pr.source.branch.name, pr.title, pr.description], options);

export type JiraReference = {
  kind: 'issue';
  number: number;
  url: string;
  createdAt: null;
  title: string;
  repo: string;
};

/** Source-control reference links for the native PR preview. */
export const jiraReferencesFor = (links: readonly JiraLink[]): JiraReference[] =>
  links.flatMap((link) => {
    const dash = link.key.lastIndexOf('-');
    const number = Number(link.key.slice(dash + 1));
    if (dash < 0 || !Number.isSafeInteger(number) || number <= 0) return [];
    return [{
      kind: 'issue' as const,
      number,
      url: link.url,
      createdAt: null,
      title: link.key,
      repo: link.key.slice(0, dash),
    }];
  });
