import {
  type MergeStrategy,
  type Participant,
  type PullRequest,
  type Repo,
  type User,
} from './work-status-types.ts';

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
export type DcMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};
export type DcMatcher = { id: string; displayId?: string };
export type DcCondition = { scope: { type: 'REPOSITORY' | 'PROJECT'; resourceId: number }; sourceRefMatcher?: DcMatcher; targetRefMatcher?: DcMatcher; reviewers?: DcUser[] };
export type WireAnswer = { status: number; body: string; headers?: Record<string, string | undefined> };

export const toUser = (user: DcUser): User => ({
  id: user.slug ?? user.name,
  display_name: user.displayName ?? user.name,
  nickname: user.name,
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
    created_on: new Date(pr.createdDate).toISOString(),
    updated_on: new Date(pr.updatedDate).toISOString(),
    links: { html: { href: `${origin}/projects/${project}/repos/${slug}/pull-requests/${pr.id}` } },
    instance: { kind: 'dc', origin },
    version: pr.version,
  };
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
