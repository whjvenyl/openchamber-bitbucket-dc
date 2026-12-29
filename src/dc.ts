import type { HostClient } from '@openchamber/sdk';
import {
  BitbucketError,
  repoId,
  type Build,
  type BuildState,
  type Comment,
  type CommentInput,
  type CommitStatus,
  type MergeCheck,
  type MergeStrategy,
  type Participant,
  type PullRequest,
  type Repo,
  type User,
} from './core.ts';
import { t } from './i18n/index.ts';

// Bitbucket Data Center (formerly Server). The host cannot send these calls:
// its `request` proxy is pinned to the configured Data Center origin in the manifest. A
// small local service forwards them to the server entered in Settings →
// Integrations, with the HTTP access token and no redirects.

type DcUser = { name: string; slug?: string; displayName?: string; active?: boolean; type?: string };
type DcRef = { id: string; displayId: string; latestCommit: string; repository?: DcRepository };
type DcRepository = { slug: string; id: number; name?: string; project?: { key: string; id: number } };
type DcParticipant = { user: DcUser; role: 'AUTHOR' | 'REVIEWER' | 'PARTICIPANT'; approved?: boolean; status?: 'APPROVED' | 'UNAPPROVED' | 'NEEDS_WORK' };
type DcPullRequest = {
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
type DcComment = {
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
type DcActivity = { action: string; comment?: DcComment; commentAnchor?: unknown };
type DcPage<T> = { values: T[]; isLastPage?: boolean; nextPageStart?: number };
type DcCommit = { id: string; displayId?: string; message?: string; authorTimestamp?: number };
type DcMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};

const buildState = (state: CommitStatus['state']): BuildState =>
  state === 'SUCCESSFUL' ? 'passed' : state === 'FAILED' ? 'failed' : state === 'INPROGRESS' ? 'running' : state === 'STOPPED' ? 'stopped' : 'pending';
type DcMatcher = { id: string; displayId?: string };
type DcCondition = { scope: { type: 'REPOSITORY' | 'PROJECT'; resourceId: number }; sourceRefMatcher?: DcMatcher; targetRefMatcher?: DcMatcher; reviewers?: DcUser[] };
type WireAnswer = { status: number; body: string; headers?: Record<string, string | undefined> };

const toUser = (user: DcUser): User => ({
  id: user.slug ?? user.name,
  display_name: user.displayName ?? user.name,
  nickname: user.name,
});

const toComment = (comment: DcComment): Comment => ({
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

const participant = (entry: DcParticipant): Participant => ({
  user: toUser(entry.user),
  role: entry.role === 'REVIEWER' ? 'REVIEWER' : 'PARTICIPANT',
  approved: entry.status === 'APPROVED' || entry.approved === true,
  state: entry.status === 'APPROVED' ? 'approved' : entry.status === 'NEEDS_WORK' ? 'changes_requested' : null,
});

const toPullRequest = (pr: DcPullRequest, origin: string): PullRequest => {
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

const readError = (status: number, body: string): string => {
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
const strategyOf = (id: string): MergeStrategy => DC_STRATEGIES[id] ?? id;
const strategyId = (strategy: MergeStrategy): string => Object.entries(DC_STRATEGIES).find(([, name]) => name === strategy)?.[0] ?? strategy;

/** `/rest/api/1.0/projects/KEY/repos/slug`, or the users route for a personal repository. */
const repoPath = (repo: Repo) =>
  repo.owner.startsWith('~')
    ? `/rest/api/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}`
    : `/rest/api/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}`;

const prPath = (repo: Repo, id: number) => `${repoPath(repo)}/pull-requests/${id}`;

const conditionsPath = (repo: Repo) =>
  repo.owner.startsWith('~')
    ? `/rest/default-reviewers/1.0/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}/conditions`
    : `/rest/default-reviewers/1.0/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}/conditions`;

export const createDcApi = (host: HostClient) => {
  const originOf = (repo: Repo) => repo.instance.origin;

  const call = async (
    origin: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: { query?: Record<string, string>; body?: unknown; accept?: string } = {},
  ) => {
    const answer = await host.serviceRequest({
      method: 'POST',
      path: '/request',
      body: JSON.stringify({
        origin,
        method,
        path,
        query: options.query,
        accept: options.accept,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
    });
    if (answer.status !== 200) {
      let code = 'REQUEST_FAILED';
      let message = '';
      try {
        const parsed = JSON.parse(answer.body) as { error?: { code?: string; message?: string } };
        code = parsed.error?.code ?? code;
        message = parsed.error?.message ?? '';
      } catch {
        // the service answered something else
      }
      throw new BitbucketError(message || t('errService'), answer.status, code);
    }
    let wire: WireAnswer;
    try {
      wire = JSON.parse(answer.body) as WireAnswer;
    } catch {
      throw new BitbucketError(t('errService'), 0, 'UNREACHABLE');
    }
    if (wire.status < 200 || wire.status >= 300) {
      throw new BitbucketError(readError(wire.status, wire.body), wire.status, wire.status === 403 ? 'DC403' : undefined);
    }
    return wire;
  };

  const json = async <T>(origin: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: { query?: Record<string, string>; body?: unknown; accept?: string } = {}): Promise<T> => {
    const answer = await call(origin, method, path, options);
    return (answer.body ? JSON.parse(answer.body) : null) as T;
  };

  const meByOrigin = new Map<string, Promise<User>>();
  const getMe = (repo: Repo) => {
    const origin = originOf(repo);
    let cached = meByOrigin.get(origin);
    if (!cached) {
      cached = (async () => {
        // The REST answer carries X-AUSERNAME; the service passes it on.
        const probe = await call(origin, 'GET', '/rest/api/1.0/application-properties', { accept: 'application/json' });
        const login = probe.headers?.['x-ausername'];
        if (!login) throw new BitbucketError(t('errDcUser'), 0, 'NO_USER');
        return toUser(await json<DcUser>(origin, 'GET', `/rest/api/1.0/users/${encodeURIComponent(login)}`));
      })().catch((error) => {
        meByOrigin.delete(origin);
        throw error;
      });
      meByOrigin.set(origin, cached);
    }
    return cached;
  };

  const infoByRepo = new Map<string, Promise<DcRepository>>();
  const repoInfo = (repo: Repo) => {
    const key = repoId(repo);
    let cached = infoByRepo.get(key);
    if (!cached) {
      cached = json<DcRepository>(originOf(repo), 'GET', repoPath(repo)).catch((error) => {
        infoByRepo.delete(key);
        throw error;
      });
      infoByRepo.set(key, cached);
    }
    return cached;
  };

  const getPullRequest = async (repo: Repo, id: number, withCounts = false) => {
    const raw = await json<DcPullRequest>(originOf(repo), 'GET', prPath(repo, id));
    const pr = toPullRequest(raw, originOf(repo));
    // The detail endpoint can answer properties: null. The blocker-comments
    // count is then the only reliable number of open tasks.
    if (withCounts && !raw.properties) {
      const counts = await json<{ OPEN?: number; RESOLVED?: number }>(originOf(repo), 'GET', `${prPath(repo, id)}/blocker-comments`, {
        query: { count: 'true' },
        accept: 'application/json',
      }).catch(() => null);
      if (counts) pr.task_count = counts.OPEN ?? 0;
    }
    return pr;
  };

  const setReview = async (repo: Repo, id: number, status: 'APPROVED' | 'NEEDS_WORK' | 'UNAPPROVED') => {
    const [pr, me] = await Promise.all([getPullRequest(repo, id), getMe(repo)]);
    await call(originOf(repo), 'PUT', `${prPath(repo, id)}/participants/${encodeURIComponent(me.id)}`, {
      query: { version: String(pr.version ?? 0) },
      body: { status },
    });
    return { status };
  };

  const matches = (matcher: DcMatcher | undefined, branch: string | undefined) => {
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

  const imageCache = new Map<string, Promise<string>>();
  const loadImage = (url: string): Promise<string> => {
    const cached = imageCache.get(url);
    if (cached) return cached;
    const pending = (async () => {
      const answer = await host.serviceRequest({ method: 'POST', path: '/image', body: JSON.stringify({ url }) });
      if (answer.status !== 200) {
        let message = '';
        try {
          const parsed = JSON.parse(answer.body) as { error?: { message?: string } };
          message = parsed.error?.message ?? '';
        } catch {
          // the service answered something else
        }
        throw new BitbucketError(message || t('errService'), answer.status);
      }
      let parsed: { dataUrl?: string };
      try {
        parsed = JSON.parse(answer.body) as { dataUrl?: string };
      } catch {
        throw new BitbucketError(t('errService'), 0, 'UNREACHABLE');
      }
      if (!parsed.dataUrl) throw new BitbucketError(t('errService'), 0, 'UNREACHABLE');
      return parsed.dataUrl;
    })();
    imageCache.set(url, pending);
    void pending.catch(() => imageCache.delete(url));
    if (imageCache.size > 32) {
      const oldest = imageCache.keys().next().value;
      if (oldest !== undefined && oldest !== url) imageCache.delete(oldest);
    }
    return pending;
  };

  return {
    me: getMe,
    image: loadImage,

    repository: async (repo: Repo) => {
      const info = await repoInfo(repo);
      const branch = await json<{ displayId: string }>(originOf(repo), 'GET', `${repoPath(repo)}/branches/default`, { accept: 'application/json' }).catch(() => null);
      return { full_name: `${info.project?.key ?? repo.owner}/${info.slug}`, mainbranch: branch ? { name: branch.displayId } : undefined };
    },

    mergeStrategies: async (repo: Repo, _branch?: string) => {
      const settings = await json<{
        mergeConfig?: { defaultStrategy?: { id: string }; strategies?: { id: string; enabled?: boolean }[] };
      }>(originOf(repo), 'GET', `${repoPath(repo)}/settings/pull-requests`, { accept: 'application/json' });
      const enabled = [...new Set((settings.mergeConfig?.strategies ?? []).filter((entry) => entry.enabled !== false).map((entry) => entry.id))];
      const strategies = enabled.map(strategyOf);
      const fallback = strategyOf(settings.mergeConfig?.defaultStrategy?.id ?? enabled[0] ?? 'no-ff');
      if (!strategies.includes(fallback)) strategies.unshift(fallback);
      return { strategies, fallback };
    },

    /** The server's pre-merge check: conflicts and every veto, without merging. */
    mergeCheck: async (repo: Repo, id: number): Promise<MergeCheck> => {
      const answer = await json<DcMergeCheck>(originOf(repo), 'GET', `${prPath(repo, id)}/merge`, { accept: 'application/json' });
      const conflicted = answer.conflicted === true || answer.outcome === 'CONFLICTED';
      const blockers = (answer.vetoes ?? []).map((veto) => ({
        title: veto.summaryMessage || t('mergeBlocked'),
        ...(veto.detailedMessage ? { detail: veto.detailedMessage } : {}),
      }));
      if (conflicted) blockers.unshift({ title: t('mergeCheckConflicts') });
      return {
        canMerge: answer.canMerge ?? blockers.length === 0,
        conflicted,
        ...(answer.outcome ? { outcome: answer.outcome } : {}),
        blockers,
      };
    },

    listPullRequests: async (repo: Repo, filter: 'open' | 'mine' | 'review', search = '') => {
      const [me, page] = await Promise.all([
        getMe(repo),
        json<DcPage<DcPullRequest>>(originOf(repo), 'GET', `${repoPath(repo)}/pull-requests`, {
          query: { state: 'OPEN', limit: '50', order: 'NEWEST' },
          accept: 'application/json',
        }),
      ]);
      const all = page.values.map((entry) => toPullRequest(entry, originOf(repo)));
      const mine = all.filter((pr) => pr.author.id === me.id);
      const review = all.filter((pr) => pr.reviewers.some((user) => user.id === me.id));
      let prs = all;
      if (filter === 'mine') prs = mine;
      if (filter === 'review') prs = review;
      const query = search.trim().toLowerCase();
      if (query) prs = prs.filter((pr) => pr.title.toLowerCase().includes(query));
      return { prs, counts: { open: all.length, mine: mine.length, review: review.length } };
    },

    /** The signed-in user's open PRs across the whole instance. */
    dashboard: async (origin: string) => {
      const page = await json<DcPage<DcPullRequest>>(origin, 'GET', '/rest/api/1.0/dashboard/pull-requests', {
        query: { state: 'OPEN', role: 'AUTHOR', limit: '50' },
        accept: 'application/json',
      });
      return page.values.map((entry) => toPullRequest(entry, origin));
    },

    pullRequestForBranch: async (repo: Repo, branch: string) => {
      const page = await json<DcPage<DcPullRequest>>(originOf(repo), 'GET', `${repoPath(repo)}/pull-requests`, {
        query: { at: `refs/heads/${branch}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
        accept: 'application/json',
      });
      const found = page.values[0];
      return found ? toPullRequest(found, originOf(repo)) : null;
    },

    branchPullRequest: async (repo: Repo, branch: string) => {
      const page = await json<DcPage<DcPullRequest>>(originOf(repo), 'GET', `${repoPath(repo)}/pull-requests`, {
        query: { at: `refs/heads/${branch}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
        accept: 'application/json',
      });
      const found = page.values[0];
      return found ? toPullRequest(found, originOf(repo)) : null;
    },

    pullRequest: (repo: Repo, id: number) => getPullRequest(repo, id, true),

    statuses: async (repo: Repo, pr: PullRequest) => {
      const hash = pr.source.commit?.hash;
      if (!hash) return [];
      const page = await json<DcPage<CommitStatus>>(originOf(repo), 'GET', `/rest/build-status/1.0/commits/${encodeURIComponent(hash)}`, {
        query: { limit: '100' },
        accept: 'application/json',
      });
      return page.values ?? [];
    },

    /**
     * Data Center has no pipeline runs: it stores CI statuses per commit. The
     * last ten commits of the branch are read, then each commit's statuses.
     */
    builds: async (repo: Repo, branch?: string) => {
      const origin = originOf(repo);
      const target =
        branch ??
        (await json<{ displayId: string }>(origin, 'GET', `${repoPath(repo)}/branches/default`, { accept: 'application/json' }).catch(() => null))?.displayId;
      if (!target) return { kind: 'statuses' as const, builds: [] };

      const page = await json<DcPage<DcCommit>>(origin, 'GET', `${repoPath(repo)}/commits`, {
        query: { until: `refs/heads/${target}`, limit: '10' },
        accept: 'application/json',
      });
      const results = await Promise.all(
        (page.values ?? []).map(async (commit) => {
          const statuses = await json<DcPage<CommitStatus>>(origin, 'GET', `/rest/build-status/1.0/commits/${encodeURIComponent(commit.id)}`, {
            query: { limit: '20' },
            accept: 'application/json',
          }).catch(() => null);
          return { commit, statuses: statuses?.values ?? [] };
        }),
      );

      const builds: Build[] = [];
      for (const { commit, statuses } of results) {
        for (const status of statuses) {
          builds.push({
            id: `${commit.id}:${status.key}`,
            name: status.name || status.key,
            state: buildState(status.state),
            ...(status.url ? { url: status.url } : {}),
            branch: target,
            commit: commit.id,
            ...(commit.message ? { commitMessage: commit.message } : {}),
            ...(status.dateAdded
              ? { created: new Date(status.dateAdded).toISOString() }
              : commit.authorTimestamp
                ? { created: new Date(commit.authorTimestamp).toISOString() }
                : {}),
            ...(status.description ? { description: status.description } : {}),
          });
        }
      }
      return { kind: 'statuses' as const, branch: target, builds };
    },

    comments: async (repo: Repo, id: number) => {
      const origin = originOf(repo);
      const activities: DcActivity[] = [];
      let start: number | undefined;
      for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
        const page = await json<DcPage<DcActivity>>(origin, 'GET', `${prPath(repo, id)}/activities`, {
          query: { limit: '100', ...(start === undefined ? {} : { start: String(start) }) },
          accept: 'application/json',
        });
        activities.push(...page.values);
        if (page.isLastPage !== false || page.nextPageStart === undefined) break;
        start = page.nextPageStart;
      }
      const comments: Comment[] = [];
      const seen = new Set<number>();
      const push = (comment: DcComment, parent?: number) => {
        if (comment.state === 'DELETED' || seen.has(comment.id)) return;
        seen.add(comment.id);
        comments.push({ ...toComment(comment), ...(parent === undefined ? {} : { parent: { id: parent } }) });
        for (const reply of comment.comments ?? []) push(reply, comment.id);
      };
      for (const activity of activities) {
        if (activity.action !== 'COMMENTED' || !activity.comment) continue;
        push(activity.comment);
      }
      return comments;
    },

    /** Unified diff: the same endpoint with `Accept: text/plain` answers it. */
    diff: async (repo: Repo, pr: PullRequest) => {
      const answer = await call(originOf(repo), 'GET', `${prPath(repo, pr.id)}/diff`, { accept: 'text/plain' });
      return answer.body;
    },

    members: async (repo: Repo) => {
      const page = await json<DcPage<DcUser>>(originOf(repo), 'GET', '/rest/api/1.0/users', {
        query: { limit: '100' },
        accept: 'application/json',
      });
      return page.values
        .filter((user) => user.active !== false && (user.type === undefined || user.type === 'NORMAL'))
        .map(toUser)
        .sort((a, b) => a.display_name.localeCompare(b.display_name));
    },

    /**
     * The instance's user search (`filter` matches name, display name and email).
     * A two-word query is split so "Lukas Ernst" still finds "Ernst Lukas BIT".
     */
    searchUsers: async (repo: Repo, query: string) => {
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 3);
      if (tokens.length === 0) return [];
      const pages = await Promise.all(
        tokens.map((token) =>
          json<DcPage<DcUser>>(originOf(repo), 'GET', '/rest/api/1.0/users', {
            query: { filter: token, limit: '100' },
            accept: 'application/json',
          }),
        ),
      );
      const users = new Map<string, User>();
      for (const page of pages) {
        for (const raw of page.values ?? []) {
          if (raw.active === false || (raw.type !== undefined && raw.type !== 'NORMAL')) continue;
          const user = toUser(raw);
          const text = `${user.display_name} ${user.nickname ?? ''}`.toLowerCase();
          if (tokens.every((token) => text.includes(token))) users.set(user.id, user);
        }
      }
      return [...users.values()].sort((a, b) => a.display_name.localeCompare(b.display_name)).slice(0, 20);
    },

    /**
     * The reviewers Data Center would add by default. Conditions are matched
     * here, as the server does: repository or project scope, source matcher,
     * destination matcher.
     */
    defaultReviewers: async (repo: Repo, source?: string, destination?: string) => {
      const [conditions, info] = await Promise.all([
        json<DcCondition[]>(originOf(repo), 'GET', conditionsPath(repo), { accept: 'application/json' }).catch(() => []),
        repoInfo(repo),
      ]);
      const chosen = new Map<string, User>();
      for (const condition of conditions) {
        const scope =
          condition.scope.type === 'REPOSITORY'
            ? condition.scope.resourceId === info.id
            : condition.scope.type === 'PROJECT' && info.project
              ? condition.scope.resourceId === info.project.id
              : false;
        if (!scope || !matches(condition.sourceRefMatcher, source) || !matches(condition.targetRefMatcher, destination)) continue;
        for (const user of condition.reviewers ?? []) {
          if (user.active === false) continue;
          const normalized = toUser(user);
          chosen.set(normalized.id, normalized);
        }
      }
      return [...chosen.values()];
    },

    createPullRequest: async (
      repo: Repo,
      input: { title: string; description: string; source: string; destination: string; reviewers: string[]; draft: boolean; closeSourceBranch: boolean },
    ) => {
      const repository = repo.owner.startsWith('~') ? { slug: repo.slug } : { slug: repo.slug, project: { key: repo.owner.toUpperCase() } };
      const ref = (name: string) => ({ id: `refs/heads/${name}`, repository });
      const pr = await json<DcPullRequest>(originOf(repo), 'POST', `${repoPath(repo)}/pull-requests`, {
        body: {
          title: input.title,
          description: input.description,
          fromRef: ref(input.source),
          toRef: ref(input.destination),
          reviewers: input.reviewers.map((id) => ({ user: { name: id } })),
          ...(input.draft ? { draft: true } : {}),
        },
      });
      return toPullRequest(pr, originOf(repo));
    },

    updatePullRequest: async (repo: Repo, pr: PullRequest, changes: { title?: string; description?: string; draft?: boolean; reviewers?: string[] }) => {
      const version = pr.version ?? (await getPullRequest(repo, pr.id)).version ?? 0;
      const updated = await json<DcPullRequest>(originOf(repo), 'PUT', prPath(repo, pr.id), {
        query: { version: String(version) },
        body: {
          version,
          title: changes.title ?? pr.title,
          description: changes.description ?? pr.description,
          reviewers: (changes.reviewers ?? pr.reviewers.map((user) => user.id)).map((id) => ({ user: { name: id } })),
          // Omitted unless it changes: older servers reject a key they do not know.
          ...(changes.draft === undefined ? {} : { draft: changes.draft }),
        },
      });
      return toPullRequest(updated, originOf(repo));
    },

    approve: (repo: Repo, id: number, on: boolean) => setReview(repo, id, on ? 'APPROVED' : 'UNAPPROVED'),
    requestChanges: (repo: Repo, id: number, on: boolean) => setReview(repo, id, on ? 'NEEDS_WORK' : 'UNAPPROVED'),

    decline: async (repo: Repo, id: number) => {
      const pr = await getPullRequest(repo, id);
      return call(originOf(repo), 'POST', `${prPath(repo, id)}/decline`, { query: { version: String(pr.version ?? 0) } });
    },

    merge: async (repo: Repo, id: number, strategy: MergeStrategy, _closeSourceBranch: boolean) => {
      const pr = await getPullRequest(repo, id);
      const version = pr.version ?? 0;
      const answer = await call(originOf(repo), 'POST', `${prPath(repo, id)}/merge`, {
        query: { version: String(version) },
        body: { version, strategyId: strategyId(strategy) },
      });
      return { queued: answer.status === 202 };
    },

    comment: async (repo: Repo, id: number, text: string, input: CommentInput = {}) => {
      const pr = await getPullRequest(repo, id);
      const comment = await json<DcComment>(originOf(repo), 'POST', `${prPath(repo, id)}/comments`, {
        query: { version: String(pr.version ?? 0) },
        body: {
          text,
          ...(input.anchor ? { anchor: input.anchor } : {}),
          ...(input.task ? { severity: 'BLOCKER' } : {}),
        },
      });
      return toComment(comment);
    },

    editComment: async (repo: Repo, pr: PullRequest, comment: Comment, text: string) => {
      const version = comment.version ?? 0;
      const answer = await json<DcComment>(originOf(repo), 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
        query: { version: String(version) },
        body: { text, version },
      });
      return toComment(answer);
    },

    deleteComment: async (repo: Repo, pr: PullRequest, comment: Comment) => {
      const version = comment.version ?? 0;
      await call(originOf(repo), 'DELETE', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
        query: { version: String(version) },
      });
    },

    reply: async (repo: Repo, id: number, parentId: number, text: string) => {
      const pr = await getPullRequest(repo, id);
      const comment = await json<DcComment>(originOf(repo), 'POST', `${prPath(repo, id)}/comments`, {
        query: { version: String(pr.version ?? 0) },
        body: { text, parent: { id: parentId } },
      });
      return toComment(comment);
    },

    /** Tasks are BLOCKER comments; their state is OPEN or RESOLVED. */
    setTask: async (repo: Repo, pr: PullRequest, comment: Comment, resolved: boolean) => {
      const version = comment.version ?? 0;
      // Only the state may change when the signed-in user is not the author;
      // sending text would be refused by Bitbucket.
      const answer = await json<DcComment>(originOf(repo), 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
        query: { version: String(version) },
        body: { version, state: resolved ? 'RESOLVED' : 'OPEN' },
      });
      return toComment(answer);
    },

    /** Resolving a whole comment thread is its own field, for comments without a task. */
    setThreadResolved: async (repo: Repo, pr: PullRequest, comment: Comment, resolved: boolean) => {
      const version = comment.version ?? 0;
      const answer = await json<DcComment>(originOf(repo), 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
        query: { version: String(version) },
        body: { version, threadResolved: resolved },
      });
      return toComment(answer);
    },
  };
};

export type DcApi = ReturnType<typeof createDcApi>;
