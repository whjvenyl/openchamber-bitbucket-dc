import {
  MENTION_ID_MAX,
  MENTION_TEXT_MAX,
  MENTION_TITLE_MAX,
  MENTIONS_ITEMS_MAX,
  MENTIONS_RESOLVE_PATH,
  MENTIONS_RESOLVE_TIMEOUT_MS,
  MENTIONS_SEARCH_PATH,
  MENTIONS_SEARCH_TIMEOUT_MS,
} from '@openchamber/sdk';

import { parseBitbucketRemote } from '../../src/shared/bitbucket-url.ts';
import { jiraLinksFor, jiraOptionsFromSettings } from '../../src/shared/jira-links.ts';
import type { ConfigStore } from '../connection/config.ts';
import { directContext, runGit, type Forwarder, type GitRunner, type StoredSettings } from '../connection/direct.ts';
import { forward as defaultForward } from '../connection/proxy.ts';
import { CallError } from '../source-control/errors.ts';
import type { DcPullRequest, DcUser } from '../source-control/types.ts';
import { isRecord, pageOf, recordOf, recordsOf, restPrefix, webPath } from '../source-control/util.ts';
import { ensureDeadline, withDeadline } from '../util/timeout.ts';

// Rows in OpenChamber's @ menu: search the session repository's pull requests
// and resolve a picked row into the text the agent reads with the message.

export type MentionsReply = { status: number; body: unknown };
export type MentionsHandler = (path: string, body: string) => Promise<MentionsReply>;

export type MentionsHandlerOptions = {
  config: Pick<ConfigStore, 'read'>;
  forward?: Forwarder;
  git?: GitRunner;
  readSettings?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Test seams; production stays below the host's mention deadlines. */
  searchBudgetMs?: number;
  resolveBudgetMs?: number;
};

type Repo = { owner: string; slug: string };
type MentionsItem = { id: string; title: string; subtitle?: string; url?: string };

const SEARCH_PAGE_SIZE = 100;
const SEARCH_PAGES_MAX = 50;
const QUERY_MAX_LENGTH = 2_000;
const QUERY_TOKENS_MAX = 64;
const TIMEOUT_RESERVE_MS = 150;
const SEARCH_BUDGET_MS = Math.max(1, MENTIONS_SEARCH_TIMEOUT_MS - TIMEOUT_RESERVE_MS);
const RESOLVE_BUDGET_MS = Math.max(1, MENTIONS_RESOLVE_TIMEOUT_MS - TIMEOUT_RESERVE_MS);

const readJson = (body: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const authorName = (pr: DcPullRequest) => pr.author?.user?.displayName || pr.author?.user?.name || pr.author?.user?.slug || '';
const prTitle = (pr: DcPullRequest) => (typeof pr.title === 'string' ? pr.title.trim() : '') || `Pull request #${pr.id}`;
const prStateCode = (pr: DcPullRequest) => {
  const state = typeof pr.state === 'string' ? pr.state.trim() : '';
  return state ? state.toUpperCase() : 'OPEN';
};
const prState = (pr: DcPullRequest) => pr.draft ? 'draft' : prStateCode(pr).toLowerCase();
const prUrl = (settings: StoredSettings, repo: Repo, pr: DcPullRequest) =>
  `${settings.server}${webPath(repo.owner, repo.slug)}/pull-requests/${pr.id}`;
const prSubtitle = (pr: DcPullRequest) =>
  [`#${pr.id}`, prState(pr), pr.fromRef?.displayId && pr.toRef?.displayId ? `${pr.fromRef.displayId} → ${pr.toRef.displayId}` : '', authorName(pr)].filter(Boolean).join(' · ');

type MentionState = 'OPEN' | 'MERGED' | 'DECLINED' | 'ALL';
type MentionFilters = {
  state: MentionState;
  draftOnly: boolean;
  text: string[];
  title: string[];
  description: string[];
  author: string[];
  reviewer: string[];
  branch: string[];
  base: string[];
  ticket: string[];
};

const stateOf = (value: string): MentionState | null => {
  switch (value) {
    case 'open': return 'OPEN';
    case 'merged': return 'MERGED';
    case 'declined': return 'DECLINED';
    case 'all': return 'ALL';
    default: return null;
  }
};

const parseQuery = (query: string, allowFilters: boolean): MentionFilters => {
  const filters: MentionFilters = {
    state: 'OPEN',
    draftOnly: false,
    text: [],
    title: [],
    description: [],
    author: [],
    reviewer: [],
    branch: [],
    base: [],
    ticket: [],
  };
  for (const raw of query.toLowerCase().split(/[\s,]+/)) {
    const part = raw.trim();
    if (!part) continue;
    if (!allowFilters) {
      filters.text.push(part);
      continue;
    }
    const colon = part.indexOf(':');
    if (colon > 0) {
      const key = part.slice(0, colon);
      const value = part.slice(colon + 1);
      if (value) {
        if (key === 'is' && value === 'draft') {
          filters.state = 'OPEN';
          filters.draftOnly = true;
          continue;
        }
        if (key === 'is' || key === 'state') {
          const next = stateOf(value);
          if (next) {
            filters.state = next;
            continue;
          }
        } else if (key === 'author') {
          filters.author.push(value);
          continue;
        } else if (key === 'reviewer') {
          filters.reviewer.push(value);
          continue;
        } else if (key === 'branch') {
          filters.branch.push(value);
          continue;
        } else if (key === 'base') {
          filters.base.push(value);
          continue;
        } else if (key === 'ticket' || key === 'key') {
          filters.ticket.push(value);
          continue;
        } else if (key === 'title') {
          filters.title.push(value);
          continue;
        } else if (key === 'description' || key === 'desc') {
          filters.description.push(value);
          continue;
        }
      }
    }
    filters.text.push(part);
  }
  return filters;
};

const personText = (user?: DcUser): string =>
  [user?.displayName, user?.name, user?.slug, user?.id !== undefined ? String(user.id) : '']
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .join(' ')
    .toLowerCase();
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasJiraKey = (text: string, key: string) =>
  new RegExp(`(^|[^a-z0-9_])${escapeRegExp(key)}(?![a-z0-9_])`, 'i').test(text);

const matchesFilters = (pr: DcPullRequest, filters: MentionFilters): boolean => {
  if (filters.state !== 'ALL' && prStateCode(pr) !== filters.state) return false;
  if (filters.draftOnly && pr.draft !== true) return false;
  const branch = typeof pr.fromRef?.displayId === 'string' ? pr.fromRef.displayId.toLowerCase() : '';
  const base = typeof pr.toRef?.displayId === 'string' ? pr.toRef.displayId.toLowerCase() : '';
  const title = typeof pr.title === 'string' ? pr.title.toLowerCase() : '';
  const description = typeof pr.description === 'string' ? pr.description.toLowerCase() : '';
  const author = personText(pr.author?.user);
  if (!filters.author.every((needle) => author.includes(needle))) return false;
  if (!filters.reviewer.every((needle) => recordsOf<{ user?: DcUser }>(pr.reviewers).some((entry) => personText(entry.user).includes(needle)))) return false;
  if (!filters.branch.every((needle) => branch.includes(needle))) return false;
  if (!filters.base.every((needle) => base.includes(needle))) return false;
  if (!filters.title.every((needle) => title.includes(needle))) return false;
  if (!filters.description.every((needle) => description.includes(needle))) return false;
  const jiraText = `${branch}\n${title}\n${description}`;
  if (!filters.ticket.every((key) => hasJiraKey(jiraText, key))) return false;
  const searchable = `#${pr.id} ${title}\n${description}\n${branch}\n${base}\n${author}`;
  return filters.text.every((token) => searchable.includes(token) || (token.startsWith('#') && searchable.includes(token.slice(1))));
};
const sourceRepoOf = (pr: DcPullRequest, target: Repo): string | null => {
  const repository = pr.fromRef?.repository;
  if (!isRecord(repository)) return null;
  const project = isRecord(repository.project) ? repository.project : null;
  const owner = typeof project?.key === 'string' ? project.key.toUpperCase() : '';
  const slug = typeof repository.slug === 'string' ? repository.slug : '';
  if (!owner || !slug) return null;
  const source = `${owner}/${slug}`;
  return source.toLowerCase() === `${target.owner}/${target.slug}`.toLowerCase() ? null : source;
};

const repoFor = async (settings: StoredSettings, directory: string, git: GitRunner): Promise<Repo | null> => {
  try {
    const remote = await git(directory, ['remote', 'get-url', '--', 'origin']);
    const parsed = parseBitbucketRemote(remote, settings.server);
    return parsed ? { owner: parsed.owner, slug: parsed.slug } : null;
  } catch {
    return null;
  }
};

const mentionId = (repo: Repo, pr: DcPullRequest) => clip(`${repo.owner}/${repo.slug}#${pr.id}`, MENTION_ID_MAX);
const parseMentionId = (value: string): { repo: Repo; number: number } | null => {
  const match = /^(.+?)#(\d+)$/.exec(value.trim());
  if (!match?.[1] || !match[2]) return null;
  const parts = match[1].split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  if (parts.some((part) => part === '.' || part === '..' || /[\s\\\x00-\x1f\x7f]/.test(part))) return null;
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return { repo: { owner: parts[0], slug: parts[1] }, number };
};

const search = async (
  body: string,
  settings: StoredSettings | null,
  directory: string | null,
  forward: Forwarder,
  git: GitRunner,
): Promise<MentionsReply> => {
  const request = readJson(body);
  if (!request || typeof request.query !== 'string') return { status: 400, body: { error: 'invalid-request' } };
  const rawQuery = request.query.trim();
  if (rawQuery.length > QUERY_MAX_LENGTH) return { status: 400, body: { error: 'invalid-request' } };
  if (rawQuery.split(/[\s,]+/).filter(Boolean).length > QUERY_TOKENS_MAX) return { status: 400, body: { error: 'invalid-request' } };
  const scope = /^(pr|jira):([\s\S]*)$/i.exec(rawQuery);
  if (scope?.[1]?.toLowerCase() === 'jira') return { status: 200, body: { items: [] } };
  if (!settings || !directory) return { status: 200, body: { items: [] } };
  const repo = await repoFor(settings, directory, git);
  if (!repo) return { status: 200, body: { items: [] } };

  const query = scope ? (scope[2] ?? '').trim() : rawQuery;
  const ctx = directContext(settings, forward);
  const listPath = `${restPrefix(repo.owner, repo.slug)}/pull-requests`;
  const itemFor = (pr: DcPullRequest): MentionsItem => {
    const item: MentionsItem = {
      id: mentionId(repo, pr),
      title: clip(prTitle(pr), MENTION_TITLE_MAX),
      url: clip(prUrl(settings, repo, pr), 2000),
    };
    const subtitle = prSubtitle(pr);
    if (subtitle) item.subtitle = clip(subtitle, MENTION_TITLE_MAX);
    return item;
  };

  const numeric = /^#?(\d+)$/.exec(query);
  if (numeric?.[1]) {
    const number = Number(numeric[1]);
    if (!Number.isSafeInteger(number) || number <= 0) return { status: 200, body: { items: [] } };
    try {
      const value = await ctx.api.json<unknown>('GET', `${listPath}/${number}`, { accept: 'application/json' });
      const pr = recordOf<DcPullRequest>(value, 'pull request answer');
      if (typeof pr.id === 'number' && Number.isFinite(pr.id)) {
        return { status: 200, body: { items: [itemFor(pr)] } };
      }
    } catch {
      // a missing number or malformed answer is just no row
    }
    return { status: 200, body: { items: [] } };
  }

  const filters = parseQuery(query, scope?.[1]?.toLowerCase() === 'pr');
  const seen = new Set<number>();
  const items: MentionsItem[] = [];
  const consider = (pr: DcPullRequest): void => {
    if (typeof pr.id !== 'number' || !Number.isFinite(pr.id) || seen.has(pr.id)) return;
    if (!matchesFilters(pr, filters)) return;
    seen.add(pr.id);
    items.push(itemFor(pr));
  };

  let start: number | undefined;
  for (let pages = 0; pages < SEARCH_PAGES_MAX && items.length < MENTIONS_ITEMS_MAX; pages += 1) {
    let page: { values: DcPullRequest[]; isLastPage: boolean; nextPageStart?: number };
    try {
      ensureDeadline(undefined, 'Pull request mention search did not finish in time.');
      page = pageOf<DcPullRequest>(
        await ctx.api.json('GET', listPath, {
          query: {
            state: filters.state,
            limit: String(SEARCH_PAGE_SIZE),
            order: 'NEWEST',
            ...(start === undefined ? {} : { start: String(start) }),
          },
          accept: 'application/json',
        }),
        'pull request page',
      );
    } catch {
      // search is best effort; a timeout or bad page keeps the rows found so far
      break;
    }
    for (const pr of page.values) {
      if (items.length >= MENTIONS_ITEMS_MAX) break;
      consider(pr);
    }
    if (items.length >= MENTIONS_ITEMS_MAX) break;
    const next = page.isLastPage ? undefined : page.nextPageStart;
    if (next === undefined || next <= (start ?? 0)) break;
    start = next;
  }
  return { status: 200, body: { items } };
};

const resolve = async (
  body: string,
  settings: StoredSettings | null,
  forward: Forwarder,
  jiraSettings: Record<string, string> = {},
): Promise<MentionsReply> => {
  const request = readJson(body);
  const id = request && typeof request.id === 'string' ? request.id.trim() : '';
  if (!id) return { status: 400, body: { error: 'invalid-request' } };
  if (!settings) return { status: 503, body: { error: 'not-configured' } };
  const parsed = parseMentionId(id);
  if (!parsed) return { status: 404, body: { error: 'not-found' } };
  const ctx = directContext(settings, forward);
  let pr: DcPullRequest;
  try {
    const value = await ctx.api.json<unknown>('GET', `${restPrefix(parsed.repo.owner, parsed.repo.slug)}/pull-requests/${parsed.number}`, { accept: 'application/json' });
    pr = recordOf(value, 'pull request answer');
    if (typeof pr.id !== 'number' || !Number.isFinite(pr.id)) throw new CallError('Bitbucket returned an incomplete pull request.', 502, 'BAD_RESPONSE');
  } catch (error) {
    if (error instanceof CallError && error.status === 404) return { status: 404, body: { error: 'not-found' } };
    return { status: 502, body: { error: 'request-failed' } };
  }
  const title = typeof pr.title === 'string' ? pr.title : `Pull request #${pr.id}`;
  const jiraLinks = jiraLinksFor(
    [pr.fromRef?.displayId ?? '', typeof pr.title === 'string' ? pr.title : '', typeof pr.description === 'string' ? pr.description : ''],
    jiraOptionsFromSettings(jiraSettings),
  );
  const sourceRepo = sourceRepoOf(pr, parsed.repo);
  const jira = jiraLinks.length > 0
    ? [`Jira: ${jiraLinks.map((link) => `${link.key} — ${link.url}`).join(', ')}`]
    : [];
  const header = [
    `Bitbucket pull request ${parsed.repo.owner}/${parsed.repo.slug}#${pr.id}: ${title}`,
    `URL: ${prUrl(settings, parsed.repo, pr)}`,
    `Branches: ${pr.fromRef?.displayId ?? '?'} → ${pr.toRef?.displayId ?? '?'}`,
    ...(sourceRepo ? [`Source repository: ${sourceRepo}`] : []),
    ...jira,
    `Author: ${authorName(pr) || 'unknown'}. State: ${pr.draft ? 'DRAFT' : pr.state}.`,
    '',
    typeof pr.description === 'string' && pr.description ? pr.description : '(no description)',
  ].join('\n');
  return { status: 200, body: { text: clip(header, MENTION_TEXT_MAX) } };
};

export const createMentionsHandler = (options: MentionsHandlerOptions): MentionsHandler => {
  const forward = options.forward ?? defaultForward;
  const git = options.git ?? runGit;
  const searchBudgetMs = Math.max(1, options.searchBudgetMs ?? SEARCH_BUDGET_MS);
  const resolveBudgetMs = Math.max(1, options.resolveBudgetMs ?? RESOLVE_BUDGET_MS);
  const readJiraSettings = async (): Promise<Record<string, string>> => {
    if (!options.readSettings) return {};
    try {
      return await options.readSettings();
    } catch {
      return {};
    }
  };
  return async (path, body) => {
    const settings = options.config.read();
    const stored = settings ? { server: settings.server, token: settings.token } : null;
    if (path === MENTIONS_SEARCH_PATH) {
      const request = readJson(body);
      const directory = request && typeof request.directory === 'string' && request.directory ? request.directory : null;
      return withDeadline(searchBudgetMs, () => search(body, stored, directory, forward, git));
    }
    if (path === MENTIONS_RESOLVE_PATH) {
      return withDeadline(resolveBudgetMs, async () => resolve(body, stored, forward, stored ? await readJiraSettings() : {}));
    }
    return { status: 404, body: { error: 'Not found.' } };
  };
};
