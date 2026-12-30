import { createHash } from 'node:crypto';

import {
  WAITS_CHECK_PATH,
  WAITS_START_PATH,
  WAITS_STOP_PATH,
  WAIT_ERROR_MAX,
  WAIT_LABEL_MAX,
  WAIT_REQUEST_TIMEOUT_MS,
  WAIT_SUMMARY_MAX,
  readWaitCheckRequest,
  readWaitStartRequest,
  readWaitStopRequest,
  type GuestWaitArgs,
  type GuestWaitCheckOutcome,
  type GuestWaitCheckRequest,
  type GuestWaitStartRequest,
  type GuestWaitStartResult,
  type JsonValue,
} from '@openchamber/sdk';

import { parseBitbucketRemote, parseBitbucketRepoInput } from '../../src/shared/bitbucket-url.ts';
import type { ConfigStore } from '../connection/config.ts';
import { directContext, runGit, type Forwarder, type GitRunner, type StoredSettings } from '../connection/direct.ts';
import { ForwardError, forward as defaultForward } from '../connection/proxy.ts';
import type { ServiceContext } from '../source-control/client.ts';
import { CallError } from '../source-control/errors.ts';
import { readActivities } from '../source-control/repository.ts';
import type { DcActivity, DcComment, DcParticipant, DcPullRequest, DcStatus } from '../source-control/types.ts';
import { isRecord, pageOf, recordOf, recordsOf, restPrefix } from '../source-control/util.ts';
import { withDeadline } from '../util/timeout.ts';

// Agent waits for Bitbucket Data Center. OpenChamber stores each wait's state
// and posts it back on every check, so this handler keeps nothing in memory.
// It uses the service-owned Work Status connection until OpenChamber
// exposes the native source-control account to guest services.

type CiState = {
  kind: 'ci';
  server: string;
  owner: string;
  slug: string;
  commit: string;
  branch?: string;
  /** When the wait started watching for build statuses, or when an older state was first checked. */
  since?: number;
};

type ReviewState = {
  kind: 'review';
  server: string;
  owner: string;
  slug: string;
  number: number;
  baseline: string;
  branch?: string;
};

type MergeState = {
  kind: 'merge';
  server: string;
  owner: string;
  slug: string;
  number: number;
  branch?: string;
};

type CommentState = {
  kind: 'comment';
  server: string;
  owner: string;
  slug: string;
  number: number;
  baseline: string;
  branch?: string;
};

type WaitState = CiState | ReviewState | MergeState | CommentState;
type Workspace = { owner: string; slug: string; branch?: string; commit?: string };

type RawMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};

export type WaitReply = { status: number; body: unknown };
export type WaitHandler = (path: string, body: string) => Promise<WaitReply>;

export type WaitHandlerOptions = {
  config: Pick<ConfigStore, 'read'>;
  forward?: Forwarder;
  git?: GitRunner;
  /** Test seam; production stays below the host's wait request timeout. */
  requestBudgetMs?: number;
};

const WAIT_TIMEOUT_RESERVE_MS = 150;
const WAIT_BUDGET_MS = Math.max(1, WAIT_REQUEST_TIMEOUT_MS - WAIT_TIMEOUT_RESERVE_MS);
/** End a CI wait when the commit still has no build statuses after this long. */
export const CI_QUIET_LIMIT_MS = 30 * 60_000;
const CI_QUIET_MINUTES = Math.round(CI_QUIET_LIMIT_MS / 60_000);

const TERMINAL_CI_STATES = new Set(['SUCCESSFUL', 'FAILED', 'ERROR', 'STOPPED', 'CANCELLED']);
const RATE_LIMITED = 'rate-limited' as const;
type CheckResult = GuestWaitCheckOutcome | typeof RATE_LIMITED;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const fail = (error: string): GuestWaitStartResult => ({ ok: false, error: truncate(error, WAIT_ERROR_MAX) });
const fired = (id: string, summary: string): GuestWaitCheckOutcome => ({
  id,
  fired: true,
  summary: truncate(summary, WAIT_SUMMARY_MAX),
});

const baseLabel = (state: WaitState) =>
  state.kind === 'ci'
    ? `${state.owner}/${state.slug}@${state.commit.slice(0, 7)}`
    : `${state.owner}/${state.slug}#${state.number}`;

const resolveWorkspace = async (
  settings: StoredSettings,
  args: GuestWaitArgs,
  directory: string | null,
  git: GitRunner,
): Promise<Workspace> => {
  const repoArg = typeof args.repo === 'string' ? args.repo.trim() : '';
  let owner: string;
  let slug: string;
  if (repoArg) {
    const parsed = parseBitbucketRepoInput(repoArg, settings.server);
    if (!parsed) throw new Error(`repo must be PROJECT/repo or a clone URL for ${settings.server}.`);
    owner = parsed.owner;
    slug = parsed.slug;
  } else {
    if (!directory) throw new Error('Pass repo as PROJECT/repo, or start the wait from a project session.');
    let remote: string;
    try {
      remote = await git(directory, ['remote', 'get-url', '--', 'origin']);
    } catch {
      throw new Error('The project has no origin remote; pass repo as PROJECT/repo.');
    }
    const parsed = parseBitbucketRemote(remote, settings.server);
    if (!parsed) throw new Error(`The origin remote is not a repository on ${settings.server}; pass repo as PROJECT/repo.`);
    owner = parsed.owner;
    slug = parsed.slug;
  }

  let branch = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined;
  let commit: string | undefined;
  const commitArg = typeof args.commit === 'string' && args.commit.trim() ? args.commit.trim() : undefined;
  if (commitArg) {
    commit = directory ? await git(directory, ['rev-parse', '--verify', `${commitArg}^{commit}`]).catch(() => commitArg) : commitArg;
  }
  if (!branch && !commit && directory) {
    branch = await git(directory, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => undefined);
    if (!branch) commit = await git(directory, ['rev-parse', 'HEAD']).catch(() => undefined);
  }
  return { owner, slug, ...(branch ? { branch } : {}), ...(commit ? { commit } : {}) };
};

const resolveBranchCommit = async (
  ctx: ServiceContext,
  server: string,
  workspace: Workspace,
  branch: string,
  directory: string | null,
  git: GitRunner,
): Promise<string> => {
  if (directory) {
    const local = await git(directory, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]).catch(() => undefined);
    if (local) return local;
  }
  const page = pageOf<{ id?: unknown; displayId?: unknown; latestCommit?: unknown }>(
    await ctx.api.json('GET', `${restPrefix(workspace.owner, workspace.slug)}/branches`, {
      query: { filterText: branch, limit: '50' }, accept: 'application/json',
    }),
    'branch page',
  );
  const found = page.values.find((entry) => entry.displayId === branch || entry.id === branch || entry.id === `refs/heads/${branch}`);
  if (typeof found?.latestCommit !== 'string' || !found.latestCommit) throw new Error(`Branch "${branch}" was not found on ${server}.`);
  return found.latestCommit;
};

const readStatuses = async (ctx: ServiceContext, commit: string): Promise<DcStatus[]> => {
  const path = `/rest/build-status/1.0/commits/${encodeURIComponent(commit)}`;
  const statuses: DcStatus[] = [];
  let start: number | undefined;
  for (let pageIndex = 0; pageIndex < 2; pageIndex += 1) {
    const page = pageOf<DcStatus>(
      await ctx.api.json('GET', path, {
        query: { limit: '100', ...(start === undefined ? {} : { start: String(start) }) },
        accept: 'application/json',
      }),
      'build status page',
    );
    statuses.push(...page.values);
    if (page.isLastPage || page.nextPageStart === undefined) break;
    start = page.nextPageStart;
  }
  return statuses;
};

const reviewerName = (entry: DcParticipant) => entry.user?.displayName || entry.user?.name || entry.user?.slug || String(entry.user?.id ?? 'unknown');
const reviewerKey = (entry: DcParticipant) => entry.user?.name ?? entry.user?.slug ?? String(entry.user?.id ?? '');
const reviewDecisions = (pr: DcPullRequest) => recordsOf<DcParticipant>(pr.reviewers).filter((entry) => entry.status === 'APPROVED' || entry.status === 'NEEDS_WORK');

const reviewHash = (pr: DcPullRequest) => {
  const decisions = reviewDecisions(pr)
    .map((entry) => `${reviewerKey(entry)}:${entry.status}`)
    .sort()
    .join('|');
  return createHash('sha256').update(decisions).digest('hex');
};

type CommentCursor = { created: number; id: number };
type CommentEntry = CommentCursor & { comment: DcComment };

const commentCursorKey = (cursor: CommentCursor) => `${cursor.created}:${cursor.id}`;
const parseCommentCursor = (value: string): CommentCursor | null => {
  const match = /^(\d+):(\d+)$/.exec(value);
  if (!match?.[1] || !match[2]) return null;
  const created = Number(match[1]);
  const id = Number(match[2]);
  if (!Number.isSafeInteger(created) || !Number.isSafeInteger(id)) return null;
  return { created, id };
};
const isNewerComment = (candidate: CommentCursor, baseline: CommentCursor) =>
  candidate.created > baseline.created || (candidate.created === baseline.created && candidate.id > baseline.id);

const collectComments = (activities: DcActivity[]): CommentEntry[] => {
  const entries: CommentEntry[] = [];
  const seen = new Set<number>();
  const visit = (comment: DcComment, inheritedCreated: number) => {
    if (!isRecord(comment) || comment.state === 'DELETED') return;
    const created = typeof comment.createdDate === 'number' && Number.isFinite(comment.createdDate) ? comment.createdDate : inheritedCreated;
    const id = typeof comment.id === 'number' && Number.isFinite(comment.id) ? comment.id : 0;
    if (id > 0 && !seen.has(id)) {
      seen.add(id);
      entries.push({ comment, created, id });
    }
    for (const reply of recordsOf<DcComment>(comment.comments)) visit(reply, created);
  };
  for (const activity of activities) {
    if (activity.action !== 'COMMENTED' || !activity.comment) continue;
    visit(activity.comment, typeof activity.createdDate === 'number' ? activity.createdDate : 0);
  }
  return entries;
};

const commentAuthorName = (comment: DcComment) => {
  const author = isRecord(comment.author) ? comment.author : undefined;
  const name = author?.displayName || author?.name || author?.slug || (author?.id ? String(author.id) : '');
  return typeof name === 'string' && name ? name : 'Someone';
};

const commentSnippet = (comment: DcComment) => {
  const text = (typeof comment.text === 'string' ? comment.text : '').replace(/\s+/g, ' ').trim();
  return truncate(text || '(no text)', 240);
};

const reviewSummary = (pr: DcPullRequest) => {
  const approved: string[] = [];
  const changes: string[] = [];
  for (const entry of reviewDecisions(pr)) {
    const name = reviewerName(entry);
    if (entry.status === 'APPROVED') approved.push(name);
    else changes.push(name);
  }
  return { approved, changes };
};

const parseState = (value: JsonValue | undefined): WaitState | null => {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, JsonValue>;
  if (typeof raw.server !== 'string' || typeof raw.owner !== 'string' || typeof raw.slug !== 'string' || typeof raw.kind !== 'string') return null;
  if (raw.kind === 'ci') {
    if (typeof raw.commit !== 'string' || !raw.commit) return null;
    return {
      kind: 'ci',
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      commit: raw.commit,
      ...(typeof raw.branch === 'string' ? { branch: raw.branch } : {}),
      ...(typeof raw.since === 'number' && Number.isFinite(raw.since) && raw.since > 0 ? { since: raw.since } : {}),
    };
  }
  if (raw.kind === 'review') {
    if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0 || typeof raw.baseline !== 'string') return null;
    return {
      kind: 'review',
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      baseline: raw.baseline,
      ...(typeof raw.branch === 'string' ? { branch: raw.branch } : {}),
    };
  }
  if (raw.kind === 'merge') {
    if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0) return null;
    return {
      kind: 'merge',
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      ...(typeof raw.branch === 'string' ? { branch: raw.branch } : {}),
    };
  }
  if (raw.kind === 'comment') {
    if (typeof raw.number !== 'number' || !Number.isInteger(raw.number) || raw.number <= 0 || typeof raw.baseline !== 'string' || !parseCommentCursor(raw.baseline)) return null;
    return {
      kind: 'comment',
      server: raw.server,
      owner: raw.owner,
      slug: raw.slug,
      number: raw.number,
      baseline: raw.baseline,
      ...(typeof raw.branch === 'string' ? { branch: raw.branch } : {}),
    };
  }
  return null;
};

const startCi = async (
  settings: StoredSettings,
  args: GuestWaitArgs,
  directory: string | null,
  forward: Forwarder,
  git: GitRunner,
): Promise<GuestWaitStartResult> => {
  const workspace = await resolveWorkspace(settings, args, directory, git);
  const ctx = directContext(settings, forward);
  let commit = workspace.commit;
  if (!commit && workspace.branch) commit = await resolveBranchCommit(ctx, settings.server, workspace, workspace.branch, directory, git);
  if (!commit) throw new Error('Pass branch or commit, or start the wait from a project session.');
  if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error('commit must be a full 40-character hash when no local project session resolves it.');
  commit = commit.toLowerCase();
  const state: CiState = {
    kind: 'ci',
    server: settings.server,
    owner: workspace.owner,
    slug: workspace.slug,
    commit,
    ...(workspace.branch ? { branch: workspace.branch } : {}),
    since: Date.now(),
  };
  return { ok: true, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
};

const startPr = async (
  kind: 'review' | 'merge' | 'comment',
  settings: StoredSettings,
  args: GuestWaitArgs,
  directory: string | null,
  forward: Forwarder,
  git: GitRunner,
): Promise<GuestWaitStartResult> => {
  const workspace = await resolveWorkspace(settings, args, directory, git);
  const ctx = directContext(settings, forward);
  let number: number | undefined;
  if (Object.hasOwn(args, 'number')) {
    if (typeof args.number !== 'number' || !Number.isInteger(args.number) || args.number <= 0) {
      throw new Error('number must be a positive integer.');
    }
    number = args.number;
  }
  if (number === undefined) {
    if (!workspace.branch) throw new Error('Pass number or branch, or start the wait from a branch with an open pull request.');
    const page = pageOf<DcPullRequest>(
      await ctx.api.json('GET', `${restPrefix(workspace.owner, workspace.slug)}/pull-requests`, {
        query: { at: `refs/heads/${workspace.branch}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
        accept: 'application/json',
      }),
      'pull request page',
    );
    const found = page.values[0];
    number = typeof found?.id === 'number' && Number.isFinite(found.id) ? found.id : undefined;
    if (!number) throw new Error(`No open pull request found for branch "${workspace.branch}".`);
  }
  const pr = recordOf<{ state?: unknown; title?: unknown; version?: unknown }>(
    await ctx.api.json('GET', `${restPrefix(workspace.owner, workspace.slug)}/pull-requests/${number}`, { accept: 'application/json' }),
    'pull request answer',
  );
  if (pr.state !== 'OPEN') throw new Error(`Pull request #${number} is already ${String(pr.state ?? 'closed').toLowerCase()}.`);
  const common = {
    server: settings.server,
    owner: workspace.owner,
    slug: workspace.slug,
    number,
    ...(workspace.branch ? { branch: workspace.branch } : {}),
  };
  let state: ReviewState | MergeState | CommentState;
  if (kind === 'review') {
    state = { kind: 'review', ...common, baseline: reviewHash(pr as unknown as DcPullRequest) };
  } else if (kind === 'merge') {
    state = { kind: 'merge', ...common };
  } else {
    const activities = await readActivities(ctx, { owner: workspace.owner, name: workspace.slug }, number);
    const cursor = collectComments(activities).reduce<CommentCursor>(
      (newest, entry) => isNewerComment(entry, newest) ? { created: entry.created, id: entry.id } : newest,
      { created: 0, id: 0 },
    );
    state = { kind: 'comment', ...common, baseline: commentCursorKey(cursor) };
  }
  return { ok: true, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
};

const checkCi = async (settings: StoredSettings, state: CiState, id: string, forward: Forwarder): Promise<GuestWaitCheckOutcome> => {
  const ctx = directContext(settings, forward);
  const now = Date.now();
  const since = typeof state.since === 'number' && Number.isFinite(state.since) && state.since > 0 ? state.since : now;
  const currentState: CiState = { ...state, since };
  const statuses = await readStatuses(ctx, state.commit);
  if (statuses.length === 0) {
    if (now - since > CI_QUIET_LIMIT_MS) {
      return fired(id, `No build status appeared on ${state.owner}/${state.slug}@${state.commit.slice(0, 7)} within ${CI_QUIET_MINUTES} minutes: the repository may have no build statuses for this commit.`);
    }
    return { id, fired: false, state: currentState, label: truncate(`${baseLabel(state)} · no checks yet`, WAIT_LABEL_MAX) };
  }
  const stateOf = (status: DcStatus) => String(status.state ?? '').toUpperCase();
  const pending = statuses.filter((status) => !TERMINAL_CI_STATES.has(stateOf(status)));
  if (pending.length > 0) {
    return { id, fired: false, state: currentState, label: truncate(`${baseLabel(state)} · ${pending.length} pending`, WAIT_LABEL_MAX) };
  }
  const successful = statuses.filter((status) => stateOf(status) === 'SUCCESSFUL').length;
  const failed = statuses.filter((status) => stateOf(status) === 'FAILED' || stateOf(status) === 'ERROR').length;
  const stopped = statuses.filter((status) => stateOf(status) === 'STOPPED' || stateOf(status) === 'CANCELLED').length;
  const other = statuses.length - successful - failed - stopped;
  const parts: string[] = [];
  if (successful > 0) parts.push(`${successful} successful`);
  if (failed > 0) parts.push(`${failed} failed`);
  if (stopped > 0) parts.push(`${stopped} stopped`);
  if (other > 0) parts.push(`${other} finished`);
  const names = statuses.map((status) => status.name || status.key || 'check').slice(0, 10).join(', ');
  return fired(id, `Bitbucket CI for ${state.owner}/${state.slug}@${state.commit.slice(0, 7)} finished: ${parts.join(', ')} (${names}).`);
};

const checkReview = async (settings: StoredSettings, state: ReviewState, id: string, forward: Forwarder): Promise<GuestWaitCheckOutcome> => {
  const ctx = directContext(settings, forward);
  const pr = recordOf<{ state?: unknown; title?: unknown; reviewers?: unknown }>(
    await ctx.api.json('GET', `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: 'application/json' }),
    'pull request answer',
  );
  const title = typeof pr.title === 'string' && pr.title ? ` "${pr.title}"` : '';
  if (pr.state !== 'OPEN') return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? 'closed').toLowerCase()}.`);
  const pull = pr as unknown as DcPullRequest;
  if (reviewHash(pull) === state.baseline) return { id, fired: false, state, label: truncate(baseLabel(state), WAIT_LABEL_MAX) };
  const { approved, changes } = reviewSummary(pull);
  const parts: string[] = [];
  if (approved.length > 0) parts.push(`approved by ${approved.join(', ')}`);
  if (changes.length > 0) parts.push(`changes requested by ${changes.join(', ')}`);
  const detail = parts.length > 0 ? parts.join('; ') : 'review state changed';
  return fired(id, `Pull request #${state.number}${title}: ${detail}.`);
};

const checkComment = async (settings: StoredSettings, state: CommentState, id: string, forward: Forwarder): Promise<GuestWaitCheckOutcome> => {
  const ctx = directContext(settings, forward);
  const pr = recordOf<{ state?: unknown; title?: unknown }>(
    await ctx.api.json('GET', `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: 'application/json' }),
    'pull request answer',
  );
  const title = typeof pr.title === 'string' && pr.title ? ` "${pr.title}"` : '';
  if (pr.state !== 'OPEN') return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? 'closed').toLowerCase()}.`);
  const baseline = parseCommentCursor(state.baseline);
  if (!baseline) return fired(id, 'The Bitbucket wait state could not be read.');
  const activities = await readActivities(ctx, { owner: state.owner, name: state.slug }, state.number);
  const fresh = collectComments(activities).filter((entry) => isNewerComment(entry, baseline));
  if (fresh.length === 0) return { id, fired: false, state, label: truncate(`${baseLabel(state)} · no new comments`, WAIT_LABEL_MAX) };
  const latest = fresh.reduce((newest, entry) => isNewerComment(entry, newest) ? entry : newest);
  const count = fresh.length === 1 ? 'a new comment' : `${fresh.length} new comments`;
  const snippet = commentSnippet(latest.comment);
  return fired(id, `Pull request #${state.number}${title} has ${count}; latest from ${commentAuthorName(latest.comment)}: "${snippet}".`);
};

const checkMerge = async (settings: StoredSettings, state: MergeState, id: string, forward: Forwarder): Promise<GuestWaitCheckOutcome> => {
  const ctx = directContext(settings, forward);
  const pr = recordOf<{ state?: unknown; title?: unknown }>(
    await ctx.api.json('GET', `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}`, { accept: 'application/json' }),
    'pull request answer',
  );
  const title = typeof pr.title === 'string' && pr.title ? ` "${pr.title}"` : '';
  if (pr.state !== 'OPEN') return fired(id, `Pull request #${state.number}${title} was ${String(pr.state ?? 'closed').toLowerCase()}.`);
  const check = recordOf<RawMergeCheck>(
    await ctx.api.json('GET', `${restPrefix(state.owner, state.slug)}/pull-requests/${state.number}/merge`, { accept: 'application/json' }),
    'merge check answer',
  );
  const conflicted = check.conflicted === true || check.outcome === 'CONFLICTED';
  if (check.canMerge === true && !conflicted) {
    return fired(id, `Pull request #${state.number}${title} is ready to merge${check.outcome ? ` (${check.outcome})` : ''}.`);
  }
  const vetoes = Array.isArray(check.vetoes) ? check.vetoes.filter(isRecord) : [];
  const reason = vetoes.map((veto) => (typeof veto.summaryMessage === 'string' ? veto.summaryMessage : '')).find(Boolean)
    ?? (conflicted ? 'conflicts' : typeof check.outcome === 'string' ? check.outcome : '');
  return {
    id,
    fired: false,
    state,
    label: truncate(`${baseLabel(state)}${reason ? ` · ${reason}` : ''}`, WAIT_LABEL_MAX),
  };
};

const checkOne = async (
  wait: GuestWaitCheckRequest['waits'][number],
  config: Pick<ConfigStore, 'read'>,
  forward: Forwarder,
): Promise<CheckResult> => {
  const state = parseState(wait.state);
  if (!state) return fired(wait.id, 'The Bitbucket wait state could not be read.');
  const settings = config.read();
  if (!settings) return fired(wait.id, 'Bitbucket Data Center is not connected; the wait ended.');
  if (settings.server !== state.server) return fired(wait.id, 'The Bitbucket Data Center server changed; the wait ended.');
  try {
    if (state.kind === 'ci') return await checkCi(settings, state, wait.id, forward);
    if (state.kind === 'review') return await checkReview(settings, state, wait.id, forward);
    if (state.kind === 'comment') return await checkComment(settings, state, wait.id, forward);
    return await checkMerge(settings, state, wait.id, forward);
  } catch (error) {
    const status = error instanceof CallError || error instanceof ForwardError ? error.status : 0;
    if (status === 429) return RATE_LIMITED;
    if (status === 401 || status === 403 || status === 404) return fired(wait.id, `Bitbucket Data Center: ${messageOf(error)}`);
    return { id: wait.id, fired: false, state, label: truncate(`${baseLabel(state)} · retrying`, WAIT_LABEL_MAX) };
  }
};

const startOne = async (
  request: GuestWaitStartRequest,
  options: { config: Pick<ConfigStore, 'read'>; forward: Forwarder; git: GitRunner },
): Promise<GuestWaitStartResult> => {
  const settings = options.config.read();
  if (!settings) return fail('Connect Bitbucket Data Center in Work Status settings before waiting.');
  const { type, args, session } = request.wait;
  try {
    if (type === 'ci') return await startCi(settings, args, session.directory, options.forward, options.git);
    if (type === 'review' || type === 'merge' || type === 'comment') return await startPr(type, settings, args, session.directory, options.forward, options.git);
    return fail(`Unknown Bitbucket wait "${type}".`);
  } catch (error) {
    return fail(messageOf(error));
  }
};

export const createWaitHandler = (options: WaitHandlerOptions): WaitHandler => {
  const forward = options.forward ?? defaultForward;
  const git = options.git ?? runGit;
  const requestBudgetMs = Math.max(1, options.requestBudgetMs ?? WAIT_BUDGET_MS);
  return async (path, body) => {
    if (path === WAITS_START_PATH) {
      const request = readWaitStartRequest(body);
      if (!request) return { status: 400, body: { error: 'Not a wait start request.' } };
      return withDeadline(requestBudgetMs, async () => ({
        status: 200,
        body: await startOne(request, { config: options.config, forward, git }),
      }));
    }
    if (path === WAITS_CHECK_PATH) {
      const request = readWaitCheckRequest(body);
      if (!request) return { status: 400, body: { error: 'Not a wait check request.' } };
      return withDeadline(requestBudgetMs, async () => {
        const answers = await Promise.all(request.waits.map((wait) => checkOne(wait, options.config, forward)));
        if (answers.some((answer) => answer === RATE_LIMITED)) {
          return { status: 503, body: { error: 'Bitbucket Data Center rate-limited the wait check.' } };
        }
        return { status: 200, body: { results: answers as GuestWaitCheckOutcome[] } };
      });
    }
    if (path === WAITS_STOP_PATH) {
      if (!readWaitStopRequest(body)) return { status: 400, body: { error: 'Not a wait stop request.' } };
      return { status: 200, body: {} };
    }
    return { status: 404, body: { error: 'Not found.' } };
  };
};
