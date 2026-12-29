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

const textValue = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const knownState = (value: unknown): PullRequest['state'] =>
  value === 'MERGED' || value === 'DECLINED' || value === 'SUPERSEDED' ? value : 'OPEN';
const isoDate = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || Math.abs(value) > 8.64e15) return '';
  try {
    return new Date(value).toISOString();
  } catch {
    return '';
  }
};

export const toUser = (user?: DcUser | null): User => {
  const raw = user && typeof user === 'object' ? user : undefined;
  const name = textValue(raw?.name);
  const slug = textValue(raw?.slug);
  const id = slug || name || (raw?.id !== undefined ? String(raw.id) : '');
  const display = textValue(raw?.displayName) || name || id;
  return {
    id,
    display_name: display,
    ...(name ? { nickname: name } : {}),
  };
};

export const participant = (entry: DcParticipant | undefined): Participant => {
  const raw = entry && typeof entry === 'object' ? entry : undefined;
  const status = raw?.status;
  return {
    user: toUser(raw?.user),
    role: raw?.role === 'REVIEWER' ? 'REVIEWER' : 'PARTICIPANT',
    approved: status === 'APPROVED' || raw?.approved === true,
    state: status === 'APPROVED' ? 'approved' : status === 'NEEDS_WORK' ? 'changes_requested' : null,
  };
};

export const toPullRequest = (pr: DcPullRequest, origin: string): PullRequest => {
  const pull = (pr && typeof pr === 'object' ? pr : {}) as DcPullRequest;
  const fromRef = pull.fromRef && typeof pull.fromRef === 'object' ? pull.fromRef : undefined;
  const toRef = pull.toRef && typeof pull.toRef === 'object' ? pull.toRef : undefined;
  const repository = toRef?.repository && typeof toRef.repository === 'object' ? toRef.repository : undefined;
  const project = repository?.project && typeof repository.project === 'object' ? repository.project : undefined;
  const projectKey = textValue(project?.key);
  const slug = textValue(repository?.slug);
  const id = typeof pull.id === 'number' && Number.isFinite(pull.id) ? pull.id : 0;
  const fromCommit = textValue(fromRef?.latestCommit);
  const toCommit = textValue(toRef?.latestCommit);
  const authorEntry = pull.author && typeof pull.author === 'object' ? pull.author : undefined;
  const author = authorEntry?.user && typeof authorEntry.user === 'object' ? authorEntry.user : undefined;
  const reviewers = Array.isArray(pull.reviewers)
    ? pull.reviewers.filter((entry): entry is DcParticipant => Boolean(entry && typeof entry === 'object'))
    : [];
  const commentCount = pull.properties && typeof pull.properties === 'object' && typeof pull.properties.commentCount === 'number' && Number.isFinite(pull.properties.commentCount)
    ? pull.properties.commentCount
    : 0;
  const taskCount = pull.properties && typeof pull.properties === 'object' && typeof pull.properties.openTaskCount === 'number' && Number.isFinite(pull.properties.openTaskCount)
    ? pull.properties.openTaskCount
    : 0;
  return {
    id,
    title: textValue(pull.title),
    description: textValue(pull.description),
    state: knownState(pull.state),
    draft: pull.draft === true,
    author: toUser(author),
    source: {
      branch: { name: textValue(fromRef?.displayId) },
      ...(fromCommit ? { commit: { hash: fromCommit } } : {}),
    },
    destination: {
      branch: { name: textValue(toRef?.displayId) },
      ...(toCommit ? { commit: { hash: toCommit } } : {}),
      repository: { full_name: `${projectKey}/${slug}` },
    },
    reviewers: reviewers.map((entry) => toUser(entry.user)),
    participants: [authorEntry, ...reviewers].filter((entry): entry is DcParticipant => Boolean(entry && typeof entry === 'object')).map(participant),
    comment_count: commentCount,
    task_count: taskCount,
    created_on: isoDate(pull.createdDate),
    updated_on: isoDate(pull.updatedDate),
    links: { html: { href: `${origin}/projects/${projectKey}/repos/${slug}/pull-requests/${id}` } },
    instance: { kind: 'dc', origin },
    ...(typeof pull.version === 'number' && Number.isFinite(pull.version) ? { version: pull.version } : {}),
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
