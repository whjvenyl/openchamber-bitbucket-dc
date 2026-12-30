import type { SourceControlJsonObject } from '@openchamber/sdk';

import type { ConfigStore } from '../connection/config.ts';
import { readCurrentUser } from '../connection/current-user.ts';
import { fetchImage as defaultFetchImage, type ImageInput, type ImageResult } from '../connection/images.ts';
import { ForwardError, forward as defaultForward, normalizeServer, type ForwardInput, type ForwardResult } from '../connection/proxy.ts';
import { createApi, type Forge, type ServiceContext } from '../source-control/client.ts';
import { CallError } from '../source-control/errors.ts';
import { isRecord, pageOf, recordOf, recordsOf } from '../source-control/util.ts';
import { readBuildStatusesSafe, readDefaultBranchSafe, readPull, resolveRepo } from '../source-control/repository.ts';
import type { Call, Project } from '../source-control/types.ts';
import {
  conditionsPath,
  matches,
  prPath,
  repoPath,
  strategyId,
  strategyOf,
  toPullRequest,
  toUser,
  type DcCondition,
  type DcMergeCheck,
  type DcPullRequest,
  type DcRepository,
  type DcUser,
} from '../../src/shared/work-status-mapping.ts';
import type {
  CommitStatus,
  MergeStrategy,
  PullRequest,
  Repo,
  User,
} from '../../src/shared/work-status-types.ts';

type Forwarder = (input: ForwardInput) => Promise<ForwardResult>;
type WorkStatusIdentity = { login: string; user: User; providerUser: { id: number | string; login: string } };

type WorkStatusRequest = {
  action: string;
  repo?: Repo;
  server?: string;
  token?: string;
  url?: string;
  id?: number;
  branch?: string;
  source?: string;
  destination?: string;
  pr?: PullRequest;
  changes?: { title?: string; description?: string; draft?: boolean; reviewers?: string[] };
  input?: Record<string, unknown>;
  hash?: string;
  on?: boolean;
  strategy?: MergeStrategy;
};

export type WorkStatusHandler = (request: WorkStatusRequest) => Promise<unknown>;

export type WorkStatusHandlerOptions = {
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

export const createWorkStatusHandler = ({
  config,
  forward = defaultForward,
  fetchImage = defaultFetchImage,
  emit = async () => undefined,
}: WorkStatusHandlerOptions): WorkStatusHandler => {
  const identities = new Map<string, Promise<WorkStatusIdentity>>();

  const identityFor = (settings: { server: string; token: string; account?: string }): Promise<WorkStatusIdentity> => {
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

  const connect = async (request: WorkStatusRequest) => {
    const current = config.read();
    const server = normalizeServer(request.server);
    const token = request.token?.trim() || current?.token || '';
    if (!server || !token) throw new ForwardError('Enter the server URL and HTTP access token.', 'NOT_CONFIGURED', 409);
    const account = await config.probe(server, token);
    config.save({ server, token, account });
    await emit('config-changed').catch(() => {});
    return config.publicView();
  };

  const image = async (request: WorkStatusRequest) => {
    const settings = config.read();
    if (!settings) throw new ForwardError('Set the server URL and HTTP access token in Work Status settings.', 'NOT_CONFIGURED', 409);
    try {
      return await fetchImage({ server: settings.server, token: settings.token, url: request.url ?? '' });
    } catch (error) {
      if (error instanceof ForwardError) throw error;
      throw new ForwardError('The image could not be loaded.', 'IMAGE_FAILED', 502);
    }
  };

  const contextFor = async (repo: Repo) => {
    const settings = config.read();
    if (!settings) throw new ForwardError('Set the server URL and HTTP access token in Work Status settings.', 'NOT_CONFIGURED', 409);
    if (!repo?.instance || normalizeServer(repo.instance.origin) !== settings.server) {
      throw new ForwardError('The server URL changed; reload Work Status.', 'SERVER_CHANGED', 409);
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
      session: { instance: settings.server, handle: 'work-status', user: identity.providerUser },
      identity: { provider: 'ext-bitbucket', instance: settings.server },
    };
    const api = createApi(call, forge, { retryReads: false });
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
    if (!answer.body) return null as T;
    try {
      return JSON.parse(answer.body) as T;
    } catch {
      throw new ForwardError('Bitbucket returned an unreadable answer.', 'BAD_RESPONSE', 502);
    }
  };

  const resolveWorkStatusRepo = async (ctx: ServiceContext, repo: Repo) => {
    try {
      return await resolveRepo(ctx, '', 'origin', { owner: repo.owner, name: repo.slug });
    } catch (error) {
      return fail(error);
    }
  };

  const pullForAction = async (ctx: ServiceContext, project: Project, repo: Repo, id: number): Promise<PullRequest> => {
    const raw = await readPull(ctx, project, id) as unknown as DcPullRequest;
    return toPullRequest(raw, repo.instance.origin);
  };

  const setReview = async (args: { ctx: ServiceContext; identity: WorkStatusIdentity; repo: Repo; project: Project; id: number; status: string }) => {
    const pr = await pullForAction(args.ctx, args.project, args.repo, args.id);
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
    try {
    if (!request.repo) throw new ForwardError('The request needs a repository.', 'BAD_REQUEST', 400);
    const repo = request.repo;
    const { ctx, identity } = await contextFor(repo);
    const project = (await resolveWorkStatusRepo(ctx, repo)).project;

    switch (request.action) {
      case 'me':
        return identity.user;

      case 'repository': {
        const info = recordOf<DcRepository>(await json<unknown>(ctx, 'GET', repoPath(repo)), 'repository answer');
        const branch = await readDefaultBranchSafe(ctx, project);
        const owner = typeof info.project?.key === 'string' && info.project.key ? info.project.key : repo.owner;
        const slug = typeof info.slug === 'string' && info.slug ? info.slug : repo.slug;
        return { full_name: `${owner}/${slug}`, ...(branch ? { mainbranch: { name: branch } } : {}) };
      }

      case 'mergeStrategies': {
        const settings = recordOf<{
          mergeConfig?: { defaultStrategy?: { id?: unknown }; strategies?: unknown };
        }>(await json<unknown>(ctx, 'GET', `${repoPath(repo)}/settings/pull-requests`, { accept: 'application/json' }), 'merge settings answer');
        const mergeConfig = isRecord(settings.mergeConfig) ? settings.mergeConfig : {};
        const entries = recordsOf<{ id?: unknown; enabled?: unknown }>(mergeConfig.strategies);
        const enabled = [...new Set(entries
          .filter((entry) => entry.enabled !== false && typeof entry.id === 'string' && entry.id)
          .map((entry) => entry.id as string))];
        const defaultId = isRecord(mergeConfig.defaultStrategy) && typeof mergeConfig.defaultStrategy.id === 'string' && mergeConfig.defaultStrategy.id
          ? mergeConfig.defaultStrategy.id
          : undefined;
        const strategies = enabled.map(strategyOf);
        const fallback = strategyOf(defaultId ?? enabled[0] ?? 'no-ff');
        if (!strategies.includes(fallback)) strategies.unshift(fallback);
        return { strategies, fallback };
      }

      case 'mergeCheck':
        return recordOf<DcMergeCheck>(
          await json<unknown>(ctx, 'GET', `${prPath(repo, request.id ?? 0)}/merge`, { accept: 'application/json' }),
          'merge check answer',
        );

      case 'branchPullRequest':
      case 'pullRequestForBranch': {
        const page = pageOf<DcPullRequest>(
          await json<unknown>(ctx, 'GET', `${repoPath(repo)}/pull-requests`, {
            query: { at: `refs/heads/${request.branch ?? ''}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
            accept: 'application/json',
          }),
          'pull request page',
        );
        const found = page.values[0];
        if (!found) return null;
        if (typeof found.id !== 'number' || !Number.isFinite(found.id) || !isRecord(found.fromRef) || !isRecord(found.toRef)) {
          throw new ForwardError('Bitbucket returned an incomplete pull request.', 'BAD_RESPONSE', 502);
        }
        return toPullRequest(found, repo.instance.origin);
      }

      case 'statuses': {
        const hash = request.hash;
        if (!hash) return [];
        const raw = await readBuildStatusesSafe(ctx, hash);
        return raw.map((status): CommitStatus => {
          const key = typeof status.key === 'string' ? status.key : '';
          const name = typeof status.name === 'string' ? status.name : key;
          const rawState = typeof status.state === 'string' ? status.state.toUpperCase() : '';
          const state: CommitStatus['state'] = rawState === 'SUCCESSFUL'
            ? 'SUCCESSFUL'
            : rawState === 'FAILED' || rawState === 'ERROR'
              ? 'FAILED'
              : rawState === 'INPROGRESS'
                ? 'INPROGRESS'
                : 'STOPPED';
          return {
            key,
            name,
            state,
            url: typeof status.url === 'string' ? status.url : '',
            ...(typeof status.description === 'string' && status.description ? { description: status.description } : {}),
            ...(typeof status.dateAdded === 'number' && Number.isFinite(status.dateAdded) ? { dateAdded: status.dateAdded } : {}),
          };
        });
      }

      case 'diff': {
        const answer = await requestApi(ctx, 'GET', `${prPath(repo, request.id ?? 0)}/diff`, { accept: 'text/plain' });
        return answer.body;
      }

      case 'defaultReviewers': {
        const [conditionsValue, rawRepoValue] = await Promise.all([
          json<unknown>(ctx, 'GET', conditionsPath(repo), { accept: 'application/json' }).catch(() => []),
          json<unknown>(ctx, 'GET', repoPath(repo)),
        ]);
        const conditions = recordsOf<DcCondition>(conditionsValue);
        const rawRepo = recordOf<DcRepository>(rawRepoValue, 'repository answer');
        const chosen = new Map<string, User>();
        for (const condition of conditions) {
          const scope = condition.scope && typeof condition.scope === 'object' ? condition.scope : undefined;
          if (!scope) continue;
          const inScope =
            scope.type === 'REPOSITORY'
              ? scope.resourceId === rawRepo.id
              : scope.type === 'PROJECT' && rawRepo.project
                ? scope.resourceId === rawRepo.project.id
                : false;
          if (!inScope || !matches(condition.sourceRefMatcher, request.source) || !matches(condition.targetRefMatcher, request.destination)) continue;
          for (const user of recordsOf<DcUser>(condition.reviewers)) {
            if (user.active === false) continue;
            const normalized = toUser(user);
            if (normalized.id) chosen.set(normalized.id, normalized);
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
        return toPullRequest(recordOf<DcPullRequest>(raw, 'pull request answer'), repo.instance.origin);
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
        return toPullRequest(recordOf<DcPullRequest>(raw, 'pull request answer'), repo.instance.origin);
      }

      case 'approve':
        return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? 'APPROVED' : 'UNAPPROVED' });

      case 'requestChanges':
        return setReview({ ctx, identity, repo, project, id: request.id ?? 0, status: request.on ? 'NEEDS_WORK' : 'UNAPPROVED' });

      case 'decline': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0);
        await requestApi(ctx, 'POST', `${prPath(repo, pr.id)}/decline`, { query: { version: String(pr.version ?? 0) } });
        return {};
      }

      case 'merge': {
        const pr = await pullForAction(ctx, project, repo, request.id ?? 0);
        const version = pr.version ?? 0;
        const answer = await requestApi(ctx, 'POST', `${prPath(repo, pr.id)}/merge`, {
          query: { version: String(version) },
          body: { version, strategyId: strategyId(request.strategy ?? 'merge_commit') },
        });
        return { queued: answer.status === 202 };
      }

      default:
        throw new ForwardError(`${request.action} is not a service action`, 'BAD_REQUEST', 400);
      }
    } catch (error) {
      return fail(error);
    }
  };
};
