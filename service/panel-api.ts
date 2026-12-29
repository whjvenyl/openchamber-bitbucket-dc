import type { SourceControlJsonObject } from '@openchamber/sdk';

import type { ConfigStore } from './config.ts';
import { readCurrentUser } from './current-user.ts';
import { fetchImage as defaultFetchImage, type ImageInput, type ImageResult } from './images.ts';
import { ForwardError, forward as defaultForward, normalizeServer, type ForwardInput, type ForwardResult } from './proxy.ts';
import { createApi, type Forge, type ServiceContext } from './source-control/client.ts';
import { CallError } from './source-control/errors.ts';
import { readActivities, readBuildStatusesSafe, readDefaultBranchSafe, readPull, resolveRepo } from './source-control/repository.ts';
import type { Call, Project } from './source-control/types.ts';
import {
  buildState,
  conditionsPath,
  matches,
  prPath,
  repoPath,
  strategyId,
  strategyOf,
  toComment,
  toPullRequest,
  toUser,
  type DcActivity,
  type DcComment,
  type DcCondition,
  type DcMergeCheck,
  type DcPage,
  type DcPullRequest,
  type DcRepository,
  type DcUser,
} from '../src/shared/panel-mapping.ts';
import type {
  Build,
  BuildReport,
  Comment,
  CommentInput,
  CommitStatus,
  MergeStrategy,
  PullRequest,
  Repo,
  User,
} from '../src/shared/panel-types.ts';

type Forwarder = (input: ForwardInput) => Promise<ForwardResult>;
type PanelIdentity = { login: string; user: User; providerUser: { id: number | string; login: string } };

type PanelRequest = {
  action: string;
  repo?: Repo;
  origin?: string;
  server?: string;
  token?: string;
  url?: string;
  id?: number;
  branch?: string;
  filter?: 'open' | 'mine' | 'review';
  search?: string;
  source?: string;
  destination?: string;
  pr?: PullRequest;
  changes?: { title?: string; description?: string; draft?: boolean; reviewers?: string[] };
  input?: Record<string, unknown>;
  names?: string[];
  text?: string;
  hash?: string;
  commentId?: number;
  parentId?: number;
  resolved?: boolean;
  on?: boolean;
  strategy?: MergeStrategy;
  closeSourceBranch?: boolean;
  comment?: Comment;
};

export type PanelHandler = (request: PanelRequest) => Promise<unknown>;

export type PanelHandlerOptions = {
  config: ConfigStore;
  forward?: Forwarder;
  fetchImage?: (input: ImageInput) => Promise<ImageResult>;
  emit?: (topic: string) => Promise<unknown>;
};

const fail = (error: unknown): never => {
  if (error instanceof ForwardError) throw error;
  if (error instanceof CallError) {
    const code = error.status === 403 ? 'DC403' : (error.code ?? 'REQUEST_FAILED');
    throw new ForwardError(error.message, code, error.status || 502);
  }
  throw new ForwardError(error instanceof Error ? error.message : String(error), 'REQUEST_FAILED', 502);
};

export const createPanelHandler = ({
  config,
  forward = defaultForward,
  fetchImage = defaultFetchImage,
  emit = async () => undefined,
}: PanelHandlerOptions): PanelHandler => {
  const identities = new Map<string, Promise<PanelIdentity>>();

  const identityFor = (settings: { server: string; token: string; account?: string }): Promise<PanelIdentity> => {
    const key = `${settings.server}\0${settings.token}`;
    const cached = identities.get(key);
    if (cached) return cached;
    const pending = (async () => {
      const { login, raw } = await readCurrentUser(forward, settings.server, settings.token);
      const user = raw?.name ? toUser(raw) : { id: login, display_name: settings.account || login, nickname: login };
      return {
        login,
        user,
        providerUser: { id: typeof raw?.id === 'number' ? raw.id : login, login },
      };
    })().catch((error) => {
      identities.delete(key);
      throw error;
    });
    identities.set(key, pending);
    return pending;
  };

  const connect = async (request: PanelRequest) => {
    const current = config.read();
    const server = normalizeServer(request.server);
    const token = request.token?.trim() || current?.token || '';
    if (!server || !token) throw new ForwardError('Enter the server URL and HTTP access token.', 'NOT_CONFIGURED', 409);
    const account = await config.probe(server, token);
    config.save({ server, token, account });
    await emit('config-changed').catch(() => {});
    return config.publicView();
  };

  const image = async (request: PanelRequest) => {
    const settings = config.read();
    if (!settings) throw new ForwardError('Set the server URL and HTTP access token in the Bitbucket Data Center panel.', 'NOT_CONFIGURED', 409);
    try {
      return await fetchImage({ server: settings.server, token: settings.token, url: request.url ?? '' });
    } catch (error) {
      if (error instanceof ForwardError) throw error;
      throw new ForwardError('The image could not be loaded.', 'IMAGE_FAILED', 502);
    }
  };

  const contextFor = async (repo: Repo) => {
    const settings = config.read();
    if (!settings) throw new ForwardError('Set the server URL and HTTP access token in the Bitbucket Data Center panel.', 'NOT_CONFIGURED', 409);
    if (!repo?.instance || normalizeServer(repo.instance.origin) !== settings.server) {
      throw new ForwardError('The server URL changed; reopen the panel.', 'SERVER_CHANGED', 409);
    }
    const identity = await identityFor(settings);
    const synthetic = `${settings.server}/scm/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.slug)}.git`;
    const forge: Forge = {
      request: async (_handle, request) => {
        const answer = await forward({
          server: settings.server,
          token: settings.token,
          method: request.method as ForwardInput['method'],
          path: request.path,
          query: request.query,
          accept: request.headers?.accept,
          body: request.body,
        });
        return { status: answer.status, headers: answer.headers ?? {}, body: answer.body };
      },
    };
    const call: Call = {
      session: { instance: settings.server, handle: 'panel', user: identity.providerUser },
      identity: { provider: 'ext-bitbucket', instance: settings.server },
    };
    const api = createApi(call, forge);
    const ctx: ServiceContext = { call, api, remoteUrl: async () => synthetic };
    return { ctx, identity, settings };
  };

  const requestApi = async (
    ctx: ServiceContext,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: { query?: Record<string, string>; body?: unknown; accept?: string } = {},
  ) => {
    try {
      return await ctx.api.request(method, path, {
        ...(options.query ? { query: options.query } : {}),
        ...(options.accept ? { accept: options.accept } : {}),
        ...(options.body !== undefined ? { body: options.body as SourceControlJsonObject } : {}),
      });
    } catch (error) {
      return fail(error);
    }
  };

  const json = async <T>(
    ctx: ServiceContext,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: { query?: Record<string, string>; body?: unknown; accept?: string } = {},
  ): Promise<T> => {
    const answer = await requestApi(ctx, method, path, options);
    return (answer.body ? JSON.parse(answer.body) : null) as T;
  };

  const resolvePanelRepo = async (ctx: ServiceContext, repo: Repo) => {
    try {
      return await resolveRepo(ctx, '', 'origin', { owner: repo.owner, name: repo.slug });
    } catch (error) {
      return fail(error);
    }
  };

  const pullForAction = async (ctx: ServiceContext, project: Project, repo: Repo, id: number, withCounts = true): Promise<PullRequest> => {
    const raw = await readPull(ctx, project, id) as unknown as DcPullRequest;
    const mapped = toPullRequest(raw, repo.instance.origin);
    if (withCounts && !raw.properties) {
      const counts = await json<{ OPEN?: number }>(ctx, 'GET', `${prPath(repo, id)}/blocker-comments`, {
        query: { count: 'true' },
        accept: 'application/json',
      }).catch(() => null);
      if (counts) mapped.task_count = counts.OPEN ?? 0;
    }
    return mapped;
  };

  const userSearch = async (ctx: ServiceContext, query: string) => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 3);
    if (tokens.length === 0) return [];
    const pages = await Promise.all(tokens.map((token) => json<DcPage<DcUser>>(ctx, 'GET', '/rest/api/1.0/users', {
      query: { filter: token, limit: '100' },
      accept: 'application/json',
    })));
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
  };

  const setReview = async (args: { ctx: ServiceContext; identity: PanelIdentity; repo: Repo; project: Project; id: number; status: string }) => {
    const pr = await pullForAction(args.ctx, args.project, args.repo, args.id, false);
    await requestApi(args.ctx, 'PUT', `${prPath(args.repo, args.id)}/participants/${encodeURIComponent(args.identity.user.id)}`, {
      query: { version: String(pr.version ?? 0) },
      body: { status: args.status },
    });
    return { status: args.status };
  };

  return async (request) => {
    if (request.action === 'ping') return { ok: true };
    if (request.action === 'config') return config.publicView();
    if (request.action === 'connect') return connect(request);
    if (request.action === 'image') return image(request);
    const isDashboard = request.action === 'dashboard';
    if (!request.repo && !isDashboard) throw new ForwardError('The panel request needs a repository.', 'BAD_REQUEST', 400);
    const repo: Repo = request.repo ?? { instance: { kind: 'dc', origin: request.origin ?? '' }, owner: '', slug: '' };
    const { ctx, identity } = await contextFor(repo);
    const project = request.repo && !isDashboard
      ? (await resolvePanelRepo(ctx, repo)).project
      : null as unknown as Project;

    switch (request.action) {
      case 'me':
        return identity.user;

      case 'repository': {
        const info = await json<DcRepository>(ctx, 'GET', repoPath(repo));
        const branch = await readDefaultBranchSafe(ctx, project);
        return { full_name: `${info.project?.key ?? repo.owner}/${info.slug}`, ...(branch ? { mainbranch: { name: branch } } : {}) };
      }

      case 'mergeStrategies': {
        const settings = await json<{
          mergeConfig?: { defaultStrategy?: { id: string }; strategies?: { id: string; enabled?: boolean }[] };
        }>(ctx, 'GET', `${repoPath(repo)}/settings/pull-requests`, { accept: 'application/json' });
        const enabled = [...new Set((settings.mergeConfig?.strategies ?? []).filter((entry) => entry.enabled !== false).map((entry) => entry.id))];
        const strategies = enabled.map(strategyOf);
        const fallback = strategyOf(settings.mergeConfig?.defaultStrategy?.id ?? enabled[0] ?? 'no-ff');
        if (!strategies.includes(fallback)) strategies.unshift(fallback);
        return { strategies, fallback };
      }

      case 'mergeCheck':
        return json<DcMergeCheck>(ctx, 'GET', `${prPath(repo, request.id ?? 0)}/merge`, { accept: 'application/json' });

      case 'listPullRequests': {
        const query = (request.search ?? '').trim().toLowerCase();
        const raw: DcPullRequest[] = [];
        let start: number | undefined;
        let lastPage = true;
        for (let scanned = 0; scanned < 500; scanned += 100) {
          const page = await json<DcPage<DcPullRequest>>(ctx, 'GET', `${repoPath(repo)}/pull-requests`, {
            query: { state: 'OPEN', limit: '100', order: 'NEWEST', ...(start === undefined ? {} : { start: String(start) }) },
            accept: 'application/json',
          });
          raw.push(...(page.values ?? []));
          lastPage = page.isLastPage !== false || page.nextPageStart === undefined;
          if (lastPage) break;
          start = page.nextPageStart;
        }
        const all = raw.map((entry) => toPullRequest(entry, repo.instance.origin));
        const mine = all.filter((pr) => pr.author.id === identity.user.id);
        const review = all.filter((pr) => pr.reviewers.some((user) => user.id === identity.user.id));
        let prs = request.filter === 'mine' ? mine : request.filter === 'review' ? review : all;
        if (query) prs = prs.filter((pr) => pr.title.toLowerCase().includes(query));
        return { prs, counts: { open: all.length, mine: mine.length, review: review.length } };
      }

      case 'dashboard': {
        if (normalizeServer(request.origin) !== ctx.call.session.instance) {
          throw new ForwardError('The server URL changed; reopen the panel.', 'SERVER_CHANGED', 409);
        }
        const page = await json<DcPage<DcPullRequest>>(ctx, 'GET', '/rest/api/1.0/dashboard/pull-requests', {
          query: { state: 'OPEN', role: 'AUTHOR', limit: '50' },
          accept: 'application/json',
        });
        return (page.values ?? []).map((entry) => toPullRequest(entry, ctx.call.session.instance));
      }

      case 'branchPullRequest':
      case 'pullRequestForBranch': {
        const page = await json<DcPage<DcPullRequest>>(ctx, 'GET', `${repoPath(repo)}/pull-requests`, {
          query: { at: `refs/heads/${request.branch ?? ''}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
          accept: 'application/json',
        });
        const found = page.values?.[0];
        return found ? toPullRequest(found, repo.instance.origin) : null;
      }

      case 'pullRequest':
        return pullForAction(ctx, project, repo, request.id ?? 0, true);

      case 'statuses': {
        const hash = request.hash;
        if (!hash) return [];
        const raw = await readBuildStatusesSafe(ctx, hash);
        return raw.map((status): CommitStatus => ({
          key: status.key ?? '',
          name: status.name ?? status.key ?? '',
          state: (status.state ?? 'STOPPED') as CommitStatus['state'],
          url: status.url ?? '',
          ...(status.description ? { description: status.description } : {}),
          ...(status.dateAdded ? { dateAdded: status.dateAdded } : {}),
        }));
      }

      case 'builds': {
        const target = request.branch ?? await readDefaultBranchSafe(ctx, project);
        if (!target) return { kind: 'statuses', builds: [] } satisfies BuildReport;
        const page = await json<DcPage<{ id: string; message?: string; authorTimestamp?: number }>>(ctx, 'GET', `${repoPath(repo)}/commits`, {
          query: { until: `refs/heads/${target}`, limit: '10' },
          accept: 'application/json',
        });
        const results = await Promise.all((page.values ?? []).map(async (commit) => {
          const statuses = await readBuildStatusesSafe(ctx, commit.id).catch(() => []);
          return { commit, statuses };
        }));
        const builds: Build[] = [];
        for (const { commit, statuses } of results) {
          for (const status of statuses) {
            builds.push({
              id: `${commit.id}:${status.key ?? status.name ?? 'build'}`,
              name: status.name ?? status.key ?? 'Bitbucket build',
              state: buildState((status.state ?? '') as CommitStatus['state']),
              ...(status.url ? { url: status.url } : {}),
              branch: target,
              commit: commit.id,
              ...(commit.message ? { commitMessage: commit.message } : {}),
              ...(status.dateAdded
                ? { created: new Date(status.dateAdded).toISOString() }
                : commit.authorTimestamp
                  ? { created: new Date(commit.authorTimestamp).toISOString() }
                  : {}),
            });
          }
        }
        return { kind: 'statuses', branch: target, builds } satisfies BuildReport;
      }

      case 'comments': {
        const rawActivities = await readActivities(ctx, project, request.id ?? 0) as unknown as DcActivity[];
        const comments: Comment[] = [];
        const seen = new Set<number>();
        const push = (comment: DcComment, parent?: number) => {
          if (comment.state === 'DELETED' || seen.has(comment.id)) return;
          seen.add(comment.id);
          comments.push({ ...toComment(comment), ...(parent === undefined ? {} : { parent: { id: parent } }) });
          for (const reply of comment.comments ?? []) push(reply, comment.id);
        };
        for (const activity of rawActivities) {
          if (activity.action !== 'COMMENTED' || !activity.comment) continue;
          push(activity.comment);
        }
        return comments;
      }

      case 'diff': {
        const answer = await requestApi(ctx, 'GET', `${prPath(repo, request.id ?? 0)}/diff`, { accept: 'text/plain' });
        return answer.body;
      }

      case 'members': {
        const page = await json<DcPage<DcUser>>(ctx, 'GET', '/rest/api/1.0/users', {
          query: { limit: '100' },
          accept: 'application/json',
        });
        return (page.values ?? [])
          .filter((user) => user.active !== false && (user.type === undefined || user.type === 'NORMAL'))
          .map(toUser)
          .sort((a, b) => a.display_name.localeCompare(b.display_name));
      }

      case 'searchUsers':
        return userSearch(ctx, request.search ?? '');

      case 'defaultReviewers': {
        const [conditions, rawRepo] = await Promise.all([
          json<DcCondition[]>(ctx, 'GET', conditionsPath(repo), { accept: 'application/json' }).catch(() => []),
          json<DcRepository>(ctx, 'GET', repoPath(repo)),
        ]);
        const chosen = new Map<string, User>();
        for (const condition of conditions) {
          const scope =
            condition.scope.type === 'REPOSITORY'
              ? condition.scope.resourceId === rawRepo.id
              : condition.scope.type === 'PROJECT' && rawRepo.project
                ? condition.scope.resourceId === rawRepo.project.id
                : false;
          if (!scope || !matches(condition.sourceRefMatcher, request.source) || !matches(condition.targetRefMatcher, request.destination)) continue;
          for (const user of condition.reviewers ?? []) {
            if (user.active === false) continue;
            const normalized = toUser(user);
            chosen.set(normalized.id, normalized);
          }
        }
        return [...chosen.values()];
      }

      case 'createPullRequest': {
        const input = request.input as {
          title?: string; description?: string; source?: string; destination?: string; reviewers?: string[]; draft?: boolean;
        };
        const repository = repo.owner.startsWith('~') ? { slug: repo.slug } : { slug: repo.slug, project: { key: repo.owner.toUpperCase() } };
        const ref = (name: string) => ({ id: `refs/heads/${name}`, repository });
        const raw = await json<DcPullRequest>(ctx, 'POST', `${repoPath(repo)}/pull-requests`, {
          body: {
            title: input.title ?? '',
            description: input.description ?? '',
            fromRef: ref(input.source ?? ''),
            toRef: ref(input.destination ?? ''),
            reviewers: (input.reviewers ?? []).map((id) => ({ user: { name: id } })),
            ...(input.draft ? { draft: true } : {}),
          },
        });
        return toPullRequest(raw, repo.instance.origin);
      }

      case 'updatePullRequest': {
        const pr = request.pr!;
        const changes = request.changes ?? {};
        const current = await json<DcPullRequest>(ctx, 'GET', prPath(repo, pr.id));
        const version = pr.version ?? current.version ?? 0;
        const raw = await json<DcPullRequest>(ctx, 'PUT', prPath(repo, pr.id), {
          query: { version: String(version) },
          body: {
            version,
            title: changes.title ?? pr.title,
            description: changes.description ?? pr.description,
            reviewers: (changes.reviewers ?? pr.reviewers.map((user) => user.id)).map((id) => ({ user: { name: id } })),
            ...(changes.draft === undefined ? {} : { draft: changes.draft }),
          },
        });
        return toPullRequest(raw, repo.instance.origin);
      }

      case 'approve':
        return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? 'APPROVED' : 'UNAPPROVED' });

      case 'requestChanges':
        return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? 'NEEDS_WORK' : 'UNAPPROVED' });

      case 'decline': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0, false);
        await requestApi(ctx, 'POST', `${prPath(repo, pr.id)}/decline`, { query: { version: String(pr.version ?? 0) } });
        return {};
      }

      case 'merge': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0, false);
        const version = pr.version ?? 0;
        const answer = await requestApi(ctx, 'POST', `${prPath(repo, pr.id)}/merge`, {
          query: { version: String(version) },
          body: { version, strategyId: strategyId(request.strategy ?? 'merge_commit') },
        });
        return { queued: answer.status === 202 };
      }

      case 'comment': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0, false);
        const input = (request.input ?? {}) as CommentInput;
        const raw = await json<DcComment>(ctx, 'POST', `${prPath(repo, pr.id)}/comments`, {
          query: { version: String(pr.version ?? 0) },
          body: {
            text: request.text ?? '',
            ...(input.anchor ? { anchor: input.anchor } : {}),
            ...(input.task ? { severity: 'BLOCKER' } : {}),
          },
        });
        return toComment(raw);
      }

      case 'editComment': {
        const pr = request.pr!;
        const comment = request.comment!;
        const version = comment.version ?? 0;
        const raw = await json<DcComment>(ctx, 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
          query: { version: String(version) },
          body: { text: request.text ?? '', version },
        });
        return toComment(raw);
      }

      case 'deleteComment': {
        const pr = request.pr!;
        const comment = request.comment!;
        await requestApi(ctx, 'DELETE', `${prPath(repo, pr.id)}/comments/${comment.id}`, { query: { version: String(comment.version ?? 0) } });
        return {};
      }

      case 'reply': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0, false);
        const raw = await json<DcComment>(ctx, 'POST', `${prPath(repo, pr.id)}/comments`, {
          query: { version: String(pr.version ?? 0) },
          body: { text: request.text ?? '', parent: { id: request.parentId ?? 0 } },
        });
        return toComment(raw);
      }

      case 'setTask': {
        const pr = request.pr!;
        const comment = request.comment!;
        const version = comment.version ?? 0;
        const raw = await json<DcComment>(ctx, 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
          query: { version: String(version) },
          body: { version, state: request.resolved ? 'RESOLVED' : 'OPEN' },
        });
        return toComment(raw);
      }

      case 'setThreadResolved': {
        const pr = request.pr!;
        const comment = request.comment!;
        const version = comment.version ?? 0;
        const raw = await json<DcComment>(ctx, 'PUT', `${prPath(repo, pr.id)}/comments/${comment.id}`, {
          query: { version: String(version) },
          body: { version, threadResolved: request.resolved === true },
        });
        return toComment(raw);
      }

      default:
        throw new ForwardError(`${request.action} is not a panel action`, 'BAD_REQUEST', 400);
    }
  };
};
