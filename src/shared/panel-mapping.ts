import {
  type BuildState,
  type Comment,
  type CommitStatus,
  type MergeStrategy,
  type Participant,
  type PullRequest,
  type Repo,
  type User,
} from './panel-types.ts';

// Raw Bitbucket Data Center DTOs and pure mappings shared by the service API.

export type DcUser = { id?: number; name: string; slug?: string; displayName?: string; active?: boolean; type?: string };
export type DcRef = { id: string; displayId: string; latestCommit: string; repository?: DcRepository };
export type DcRepository = { slug: string; id: number; name?: string; project?: { key: string; id: number } };
export type DcParticipant = { user: DcUser; role: 'AUTHOR' | 'REVIEWER' | 'PARTICIPANT'; approved?: boolean; status?: 'APPROVED' | 'UNAPPROVED' | 'NEEDS_WORK' };
export type DcPullRequest = {
  id: number;
  version: number;
  title: string;
  description?: string;
  state: PullRequest['state'];
  draft?: boolean;
  createdDate: number;
  updatedDate: number;
  author: DcParticipant;
  reviewers?: DcParticipant[];
  fromRef: DcRef;
  toRef: DcRef;
  properties?: { commentCount?: number; openTaskCount?: number; mergeResult?: { outcome?: string } };
};
export type DcComment = {
  id: number;
  version?: number;
  text?: string;
  author: DcUser;
  createdDate: number;
  state?: string;
  severity?: string;
  threadResolved?: boolean;
  anchor?: { path?: string; line?: number; lineType?: string; fileType?: string; orphaned?: boolean };
  permittedOperations?: { transitionable?: boolean };
  comments?: DcComment[];
};
export type DcActivity = { action: string; comment?: DcComment; commentAnchor?: unknown };
export type DcPage<T> = { values: T[]; isLastPage?: boolean; nextPageStart?: number };
export type DcCommit = { id: string; displayId?: string; message?: string; authorTimestamp?: number };
export type DcMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};
export type DcMatcher = { id: string; displayId?: string };
export type DcCondition = { scope: { type: 'REPOSITORY' | 'PROJECT'; resourceId: number }; sourceRefMatcher?: DcMatcher; targetRefMatcher?: DcMatcher; reviewers?: DcUser[] };
export type WireAnswer = { status: number; body: string; headers?: Record<string, string | undefined> };

export const buildState = (state: CommitStatus['state']): BuildState =>
  state === 'SUCCESSFUL' ? 'passed' : state === 'FAILED' ? 'failed' : state === 'INPROGRESS' ? 'running' : state === 'STOPPED' ? 'stopped' : 'pending';

export const toUser = (user: DcUser): User => ({
  id: user.slug ?? user.name,
  display_name: user.displayName ?? user.name,
  nickname: user.name,
});

export const toComment = (comment: DcComment): Comment => ({
  id: comment.id,
  content: { raw: comment.text ?? '' },
  user: toUser(comment.author),
  created_on: new Date(comment.createdDate).toISOString(),
  deleted: comment.state === 'DELETED',
  inline: Boolean(comment.anchor),
  ...(comment.anchor?.path
    ? {
        anchor: {
          path: comment.anchor.path,
          ...(comment.anchor.line !== undefined ? { line: comment.anchor.line } : {}),
          ...(comment.anchor.lineType ? { lineType: comment.anchor.lineType } : {}),
          ...(comment.anchor.fileType ? { fileType: comment.anchor.fileType } : {}),
          ...(comment.anchor.orphaned ? { orphaned: true } : {}),
        },
      }
    : {}),
  ...(comment.severity === 'BLOCKER' ? { task: true, taskState: comment.state === 'RESOLVED' ? ('RESOLVED' as const) : ('OPEN' as const) } : {}),
  ...(comment.threadResolved !== undefined ? { threadResolved: comment.threadResolved } : {}),
  ...(comment.version !== undefined ? { version: comment.version } : {}),
  ...(comment.permittedOperations ? { canTransition: comment.permittedOperations.transitionable !== false } : {}),
});

export const participant = (entry: DcParticipant): Participant => ({
  user: toUser(entry.user),
  role: entry.role === 'REVIEWER' ? 'REVIEWER' : 'PARTICIPANT',
  approved: entry.status === 'APPROVED' || entry.approved === true,
  state: entry.status === 'APPROVED' ? 'approved' : entry.status === 'NEEDS_WORK' ? 'changes_requested' : null,
});

export const toPullRequest = (pr: DcPullRequest, origin: string): PullRequest => {
  const project = pr.toRef.repository?.project?.key ?? '';
  const slug = pr.toRef.repository?.slug ?? '';
  return {
    id: pr.id,
    title: pr.title,
    description: pr.description ?? '',
    state: pr.state,
    draft: Boolean(pr.draft),
    author: toUser(pr.author.user),
    source: { branch: { name: pr.fromRef.displayId }, commit: { hash: pr.fromRef.latestCommit } },
    destination: {
      branch: { name: pr.toRef.displayId },
      commit: { hash: pr.toRef.latestCommit },
      repository: { full_name: `${project}/${slug}` },
    },
    reviewers: (pr.reviewers ?? []).map((entry) => toUser(entry.user)),
    participants: [pr.author, ...(pr.reviewers ?? [])].map(participant),
    comment_count: pr.properties?.commentCount ?? 0,
    task_count: pr.properties?.openTaskCount ?? 0,
    // Data Center deletes the source branch by repository setting, not per merge.
    close_source_branch: false,
    created_on: new Date(pr.createdDate).toISOString(),
    updated_on: new Date(pr.updatedDate).toISOString(),
    links: { html: { href: `${origin}/projects/${project}/repos/${slug}/pull-requests/${pr.id}` } },
    instance: { kind: 'dc', origin },
    version: pr.version,
  };
};

export const readError = (status: number, body: string): string => {
  try {
    const parsed = JSON.parse(body) as { errors?: { message?: string }[]; message?: string };
    const message = parsed.errors?.[0]?.message ?? parsed.message;
    if (message) return message;
  } catch {
    // not JSON
  }
  return `Bitbucket answered ${status}`;
};

const DC_STRATEGIES: Record<string, MergeStrategy> = {
  'no-ff': 'merge_commit',
  squash: 'squash',
  ff: 'fast_forward',
  'ff-only': 'fast_forward_only',
  'rebase-no-ff': 'rebase_merge',
  'rebase-ff-only': 'rebase_fast_forward',
  'squash-ff-only': 'squash_fast_forward',
};
export const strategyOf = (id: string): MergeStrategy => DC_STRATEGIES[id] ?? id;
export const strategyId = (strategy: MergeStrategy): string => Object.entries(DC_STRATEGIES).find(([, name]) => name === strategy)?.[0] ?? strategy;

/** `/rest/api/1.0/projects/KEY/repos/slug`, or the users route for a personal repository. */
export const repoPath = (repo: Repo) =>
  repo.owner.startsWith('~')
    ? `/rest/api/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}`
    : `/rest/api/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}`;

export const prPath = (repo: Repo, id: number) => `${repoPath(repo)}/pull-requests/${id}`;

export const conditionsPath = (repo: Repo) =>
  repo.owner.startsWith('~')
    ? `/rest/default-reviewers/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}/conditions`
    : `/rest/default-reviewers/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}/conditions`;

export const matches = (matcher: DcMatcher | undefined, branch: string | undefined) => {
  if (!matcher) return false;
  if (matcher.id === 'ANY_REF_MATCHER_ID') return true;
  if (!branch) return false;
  for (const ref of [branch, `refs/heads/${branch}`, matcher.displayId ?? '']) {
    if (!ref) continue;
    if (matcher.id === ref) return true;
    if (matcher.id.includes('*')) {
      const pattern = `^${matcher.id.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`;
      if (new RegExp(pattern).test(ref)) return true;
    }
  }
  return false;
};
