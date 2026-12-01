import { HostRequestError, type HostClient } from '@openchamber/sdk';
import { t } from './i18n/index.ts';

// Shared shapes and sentences for the Data Center client, so the panel and
// the Work Status section see one set of normalized objects.

/** The self-hosted Data Center server a repository lives on. */
export type Instance = { kind: 'dc'; origin: string };

/** `owner` is a Data Center project key. */
export type Repo = { instance: Instance; owner: string; slug: string };

/** What the user reads and what is stored in the extension. */
export const repoKey = (repo: Repo) => `${repo.owner}/${repo.slug}`;

/** Unique across servers; used for map keys and remembered manual repositories. */
export const repoId = (repo: Repo) => `${repo.instance.origin}/${repo.owner}/${repo.slug}`;

/** `user` in both APIs, with `id` being the Data Center user slug. */
export type User = { id: string; display_name: string; nickname?: string };

export type Participant = {
  user: User;
  role: 'PARTICIPANT' | 'REVIEWER';
  approved: boolean;
  state: 'approved' | 'changes_requested' | null;
};

export type PullRequest = {
  id: number;
  title: string;
  description: string;
  state: 'OPEN' | 'MERGED' | 'DECLINED' | 'SUPERSEDED';
  draft: boolean;
  author: User;
  source: { branch: { name: string }; commit?: { hash: string } };
  destination: { branch: { name: string }; commit?: { hash: string }; repository?: { full_name: string } };
  reviewers: User[];
  participants: Participant[];
  comment_count: number;
  task_count: number;
  close_source_branch: boolean;
  created_on: string;
  updated_on: string;
  links: { html: { href: string } };
  instance: Instance;
  /** Data Center needs it on every write; Cloud has no such number. */
  version?: number;
};

/** Where a new line comment hangs: the file and the line on one side of the diff. */
export type CommentAnchor = {
  path: string;
  line: number;
  lineType: 'ADDED' | 'REMOVED' | 'CONTEXT';
  fileType: 'TO' | 'FROM';
};

/** A general or inline comment; a task when `task` is set. */
export type CommentInput = { task?: boolean; anchor?: CommentAnchor };

export type Comment = {
  id: number;
  content: { raw: string };
  user: User;
  created_on: string;
  deleted: boolean;
  inline?: unknown;
  parent?: { id: number };
  /** Both servers: where a line comment sits. */
  anchor?: { path: string; line?: number; lineType?: string; fileType?: string; orphaned?: boolean };
  /** Data Center: BLOCKER comments are tasks; Cloud maps its pending comments. */
  task?: boolean;
  taskState?: 'OPEN' | 'RESOLVED';
  threadResolved?: boolean;
  /** Data Center needs the comment version to change its state. */
  version?: number;
  canTransition?: boolean;
};

export type CommitStatus = {
  key: string;
  name: string;
  state: 'SUCCESSFUL' | 'FAILED' | 'INPROGRESS' | 'STOPPED';
  url: string;
  description?: string;
  dateAdded?: number;
};

export type BuildState = 'passed' | 'failed' | 'running' | 'stopped' | 'pending';

export type Build = {
  id: string;
  name: string;
  state: BuildState;
  url?: string;
  branch?: string;
  commit?: string;
  commitMessage?: string;
  created?: string;
  duration?: number;
  trigger?: string;
  buildNumber?: number;
};

/** Cloud lists pipeline runs; Data Center lists commit statuses for recent commits. */
export type BuildReport = { kind: 'pipelines' | 'statuses'; branch?: string; builds: Build[] };

/** Cloud names, or the Data Center strategy id mapped onto them. */
export type MergeStrategy = string;

/** One reason the server currently refuses the merge. */
export type MergeBlocker = { title: string; detail?: string };

/** The server's answer to "can this merge now?" before the merge is attempted. */
export type MergeCheck = {
  canMerge: boolean;
  conflicted?: boolean;
  outcome?: string;
  blockers: MergeBlocker[];
};

const STRATEGY_KEYS = {
  merge_commit: 'strategy_merge_commit',
  squash: 'strategy_squash',
  fast_forward: 'strategy_fast_forward',
  fast_forward_only: 'strategy_fast_forward_only',
  squash_fast_forward: 'strategy_squash_fast_forward',
  rebase_fast_forward: 'strategy_rebase_fast_forward',
  rebase_merge: 'strategy_rebase_merge',
} as const;

/** A merge strategy in the current language; one either server adds later shows as is. */
export const strategyLabel = (strategy: MergeStrategy) =>
  strategy in STRATEGY_KEYS ? t(STRATEGY_KEYS[strategy as keyof typeof STRATEGY_KEYS]) : strategy;

export class BitbucketError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

/** A user-facing sentence for any failure of a Bitbucket call, Cloud or Data Center. */
export const describeError = (error: unknown, options: { write?: boolean } = {}): string => {
  if (error instanceof HostRequestError) {
    if (error.code === 'HOST_TIMEOUT' && options.write) return t('errTimeoutWrite');
    if (error.code === 'DISCONNECTED') return t('errDcUnreachable');
    if (error.code === 'NOT_GRANTED') return t('errNotGranted');
    if (error.code === 'HOST_TIMEOUT') return t('errTimeout');
    if (error.code === 'NO_SERVICE' || error.code === 'SERVICE_FAILED' || error.code === 'REQUEST_FAILED' || error.code === 'DISABLED') {
      return t('errService');
    }
    return error.message;
  }
  if (error instanceof BitbucketError) {
    if (error.code === 'NOT_CONFIGURED') return t('connectBody');
    if (error.code === 'SERVER_CHANGED') return t('errDcServerChanged');
    if (error.code === 'UNREACHABLE') return t('errDcUnreachable');
    if (error.code === 'NO_USER') return t('errDcUser');
    if (error.code === 'DC403') return t('errDc403', { detail: error.message });
    if (error.code === 'TIMEOUT') return t('errTimeout');
    if (error.status === 401) return error.message;
    if (error.status === 403) return t('err403', { detail: error.message });
    if (error.status === 404) return t('err404');
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
};

/** A toast that always shows: the host refuses messages over 500 characters. */
export const say = (host: HostClient, kind: 'info' | 'success' | 'error', message: string) => {
  const text = message.trim();
  return host.toast({ kind, message: text.length > 500 ? `${text.slice(0, 497)}…` : text }).catch(() => {});
};

/** The repository a PR from a list belongs to, read from its destination. */
export const repoOfPullRequest = (pr: PullRequest): Repo | null => {
  const [owner, slug, extra] = (pr.destination.repository?.full_name ?? '').split('/');
  if (!owner || !slug || extra !== undefined) return null;
  return { instance: pr.instance, owner, slug };
};

/** The state of the current user's review on a PR. */
export const myReview = (pr: PullRequest, userId: string) => {
  const mine = pr.participants.find((participant) => participant.user.id === userId);
  return { approved: Boolean(mine?.approved), changesRequested: mine?.state === 'changes_requested' };
};

export const reviewSummary = (pr: PullRequest) => ({
  approvals: pr.participants.filter((participant) => participant.approved).map((participant) => participant.user.display_name),
  changes: pr.participants.filter((participant) => participant.state === 'changes_requested').map((participant) => participant.user.display_name),
});

export type PipelineState = 'passed' | 'failed' | 'running' | 'stopped' | 'pending';

/** One state for the PR's commit statuses (Pipelines and other CI), worst first. */
export const pipelineSummary = (statuses: CommitStatus[]): { state: PipelineState; tone: 'success' | 'error' | 'info' | 'warning'; url?: string } | null => {
  if (statuses.length === 0) return null;
  const first = (state: CommitStatus['state']) => statuses.find((status) => status.state === state);
  const failed = first('FAILED');
  if (failed) return { state: 'failed', tone: 'error', url: failed.url };
  const running = first('INPROGRESS');
  if (running) return { state: 'running', tone: 'info', url: running.url };
  const stopped = first('STOPPED');
  if (stopped) return { state: 'stopped', tone: 'warning', url: stopped.url };
  return { state: 'passed', tone: 'success', url: statuses[0]?.url };
};

export const pipelineStateLabel = (state: PipelineState) => t(`pipeline_${state}`);

/** The composer chip that hands a PR to the agent: description plus as much diff as fits. */
export const pullRequestChip = (repo: Repo, pr: PullRequest, diff: string) => {
  const LIMIT = 15_500;
  const header = [
    `Bitbucket pull request ${repoKey(repo)}#${pr.id}: ${pr.title}`,
    `URL: ${pr.links.html.href}`,
    `Branches: ${pr.source.branch.name} → ${pr.destination.branch.name}`,
    `Author: ${pr.author.display_name}. State: ${pr.draft ? 'DRAFT' : pr.state}.`,
    '',
    pr.description || '(no description)',
    '',
    'Diff:',
  ].join('\n');
  const room = LIMIT - header.length - 120;
  const cut = diff.length > room;
  const body = cut
    ? `${diff.slice(0, Math.max(0, room))}\n\n[Diff cut here: ${diff.length} characters in total. Read the rest with git or from the URL above.]`
    : diff;
  return {
    providerId: 'bitbucket',
    id: `${repoKey(repo)}#${pr.id}`.slice(0, 128),
    title: `${pr.title} (#${pr.id})`.slice(0, 200),
    url: pr.links.html.href,
    kind: 'pull' as const,
    author: pr.author.display_name.slice(0, 80),
    branches: { head: pr.source.branch.name, base: pr.destination.branch.name },
    text: `${header}\n${body}`,
    data: { workspace: repo.owner, slug: repo.slug, id: pr.id },
  };
};
