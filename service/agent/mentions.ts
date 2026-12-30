import {
  MENTION_ID_MAX,
  MENTION_TEXT_MAX,
  MENTION_TITLE_MAX,
  MENTIONS_ITEMS_MAX,
  MENTIONS_RESOLVE_PATH,
  MENTIONS_SEARCH_PATH,
} from '@openchamber/sdk';

import { parseBitbucketRemote } from '../../src/shared/bitbucket-url.ts';
import type { ConfigStore } from '../connection/config.ts';
import { directContext, runGit, type Forwarder, type GitRunner, type StoredSettings } from '../connection/direct.ts';
import { forward as defaultForward } from '../connection/proxy.ts';
import { CallError } from '../source-control/errors.ts';
import type { DcPullRequest } from '../source-control/types.ts';
import { pageOf, recordOf, restPrefix, webPath } from '../source-control/util.ts';

// Rows in OpenChamber's @ menu: search the session repository's pull requests
// and resolve a picked row into the text the agent reads with the message.

export type MentionsReply = { status: number; body: unknown };
export type MentionsHandler = (path: string, body: string) => Promise<MentionsReply>;

export type MentionsHandlerOptions = {
  config: Pick<ConfigStore, 'read'>;
  forward?: Forwarder;
  git?: GitRunner;
};

type Repo = { owner: string; slug: string };
type MentionsItem = { id: string; title: string; subtitle?: string; url?: string };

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
const prLabel = (pr: DcPullRequest) => `#${pr.id} ${typeof pr.title === 'string' ? pr.title : ''}`.trim();
const prTitle = (pr: DcPullRequest) => (typeof pr.title === 'string' ? pr.title.trim() : '') || `Pull request #${pr.id}`;
const prUrl = (settings: StoredSettings, repo: Repo, pr: DcPullRequest) =>
  `${settings.server}${webPath(repo.owner, repo.slug)}/pull-requests/${pr.id}`;
const prSubtitle = (pr: DcPullRequest) =>
  [`#${pr.id}`, pr.fromRef?.displayId && pr.toRef?.displayId ? `${pr.fromRef.displayId} → ${pr.toRef.displayId}` : '', authorName(pr)].filter(Boolean).join(' · ');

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
  if (!settings || !directory) return { status: 200, body: { items: [] } };
  const repo = await repoFor(settings, directory, git);
  if (!repo) return { status: 200, body: { items: [] } };

  const query = request.query.trim();
  const ctx = directContext(settings, forward);
  const found = new Map<number, DcPullRequest>();
  const numeric = /^#?(\d+)$/.exec(query);
  if (numeric?.[1]) {
    try {
      const value = await ctx.api.json<unknown>('GET', `${restPrefix(repo.owner, repo.slug)}/pull-requests/${numeric[1]}`, { accept: 'application/json' });
      const pr = recordOf<DcPullRequest>(value, 'pull request answer');
      if (typeof pr.id === 'number' && Number.isFinite(pr.id)) found.set(pr.id, pr);
    } catch {
      // a missing number or malformed answer is just no row
    }
  }
  try {
    const page = pageOf<DcPullRequest>(
      await ctx.api.json('GET', `${restPrefix(repo.owner, repo.slug)}/pull-requests`, {
        query: { state: 'ALL', limit: '100', order: 'NEWEST' },
        accept: 'application/json',
      }),
      'pull request page',
    );
    for (const pr of page.values) {
      if (found.size >= MENTIONS_ITEMS_MAX) break;
      if (typeof pr.id === 'number' && Number.isFinite(pr.id)) found.set(pr.id, pr);
    }
  } catch {
    // search is best effort; the host shows nothing on failure
  }

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const items: MentionsItem[] = [];
  for (const pr of found.values()) {
    if (items.length >= MENTIONS_ITEMS_MAX) break;
    const haystack = `${prLabel(pr)} ${prSubtitle(pr)} ${prUrl(settings, repo, pr)}`.toLowerCase();
    if (!tokens.every((token) => haystack.includes(token) || haystack.includes(token.replace(/^#/, '')))) continue;
    const item: MentionsItem = {
      id: mentionId(repo, pr),
      title: clip(prTitle(pr), MENTION_TITLE_MAX),
      url: clip(prUrl(settings, repo, pr), 2000),
    };
    const subtitle = prSubtitle(pr);
    if (subtitle) item.subtitle = clip(subtitle, MENTION_TITLE_MAX);
    items.push(item);
  }
  return { status: 200, body: { items } };
};

const resolve = async (body: string, settings: StoredSettings | null, forward: Forwarder): Promise<MentionsReply> => {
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
    pr = recordOf<DcPullRequest>(value, 'pull request answer');
    if (typeof pr.id !== 'number' || !Number.isFinite(pr.id)) throw new CallError('Bitbucket returned an incomplete pull request.', 502, 'BAD_RESPONSE');
  } catch (error) {
    if (error instanceof CallError && error.status === 404) return { status: 404, body: { error: 'not-found' } };
    return { status: 502, body: { error: 'request-failed' } };
  }
  const title = typeof pr.title === 'string' ? pr.title : `Pull request #${pr.id}`;
  const header = [
    `Bitbucket pull request ${parsed.repo.owner}/${parsed.repo.slug}#${pr.id}: ${title}`,
    `URL: ${prUrl(settings, parsed.repo, pr)}`,
    `Branches: ${pr.fromRef?.displayId ?? '?'} → ${pr.toRef?.displayId ?? '?'}`,
    `Author: ${authorName(pr) || 'unknown'}. State: ${pr.draft ? 'DRAFT' : pr.state}.`,
    '',
    typeof pr.description === 'string' && pr.description ? pr.description : '(no description)',
  ].join('\n');
  return { status: 200, body: { text: clip(header, MENTION_TEXT_MAX) } };
};

export const createMentionsHandler = (options: MentionsHandlerOptions): MentionsHandler => {
  const forward = options.forward ?? defaultForward;
  const git = options.git ?? runGit;
  return async (path, body) => {
    const settings = options.config.read();
    const stored = settings ? { server: settings.server, token: settings.token } : null;
    if (path === MENTIONS_SEARCH_PATH) {
      const request = readJson(body);
      const directory = request && typeof request.directory === 'string' && request.directory ? request.directory : null;
      return search(body, stored, directory, forward, git);
    }
    if (path === MENTIONS_RESOLVE_PATH) return resolve(body, stored, forward);
    return { status: 404, body: { error: 'Not found.' } };
  };
};
