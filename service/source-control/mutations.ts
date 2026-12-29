import type {
  SourceControlJson,
  SourceControlJsonObject,
  SourceControlMutationResult,
  SourceControlMutationTarget,
  SourceControlReconcileData,
} from '@openchamber/sdk';

import { createApi, type Forge, type ServiceContext } from './client.ts';
import { CallError } from './errors.ts';
import { compact } from './mapping.ts';
import { gitRemoteUrl, readActivities, readPull, repoPathOf, resolveRepo, type RemoteUrl } from './repository.ts';
import type { Call, DcComment, DcPage, DcPullRequest, DcUser, Handler, Input, Project, ProviderTarget } from './types.ts';
import { integer, objectOf, text } from './util.ts';

export type MutationDependencies = {
  forge: Forge;
  remoteUrl?: RemoteUrl;
};

const TARGET_KEYS = ['number', 'head', 'base', 'headSha'] as const;
const OUTCOME_UNKNOWN: SourceControlReconcileData = { state: 'outcome-unknown' };
const NOT_APPLIED: SourceControlReconcileData = {
  state: 'failed',
  result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' },
};

type MergeSettings = {
  mergeConfig?: {
    defaultStrategy?: { id?: string; enabled?: boolean };
    strategies?: Array<{ id?: string; enabled?: boolean }>;
  };
};

const MERGE_STRATEGIES: Record<string, string[]> = {
  merge: ['no-ff', 'ff', 'ff-only'],
  squash: ['squash', 'squash-ff-only'],
  rebase: ['rebase-no-ff', 'rebase-ff-only'],
};

const mergeStrategyFor = async (
  ctx: ServiceContext,
  project: Pick<Project, 'owner' | 'name'>,
  method: string,
): Promise<string> => {
  const order = MERGE_STRATEGIES[method];
  if (!order) throw new CallError('merge method must be merge, squash or rebase', 400);
  const settings = await ctx.api.json<MergeSettings>('GET', `${repoPathOf(project)}/settings/pull-requests`);
  const enabled = new Set<string>();
  for (const entry of settings.mergeConfig?.strategies ?? []) {
    if (entry.id && entry.enabled !== false) enabled.add(entry.id);
  }
  const fallback = settings.mergeConfig?.defaultStrategy;
  if (fallback?.id && fallback.enabled !== false) enabled.add(fallback.id);
  if (enabled.size === 0) return order[0]!;
  const chosen = order.find((id) => enabled.has(id));
  if (!chosen) throw new CallError(`The repository does not enable the "${method}" merge method`, 422);
  return chosen;
};

const providerTargetJson = (target: ProviderTarget): SourceControlJsonObject => {
  const value: SourceControlJsonObject = { owner: target.owner, name: target.name };
  if (target.number !== undefined) value.number = target.number;
  if (target.headOwner) value.headOwner = target.headOwner;
  if (target.headName) value.headName = target.headName;
  return value;
};

const resolutionJson = (providerTarget: ProviderTarget, target: SourceControlMutationTarget | Input): SourceControlJson => ({
  providerTarget: providerTargetJson(providerTarget),
  target: target as SourceControlJsonObject,
});

const mutationTarget = (
  context: Input,
  project: Project,
  fields: Partial<Pick<SourceControlMutationTarget, (typeof TARGET_KEYS)[number]>>,
): SourceControlMutationTarget => {
  const target: SourceControlMutationTarget = {
    repositoryId: text(context, 'repositoryId'),
    bindingRevision: integer(context, 'bindingRevision'),
    primaryRemote: text(context, 'primaryRemote'),
    project: compact(project),
  };
  for (const key of TARGET_KEYS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (key === 'number') target.number = Number(value);
    else target[key] = String(value);
  }
  return target;
};

const readResolved = (input: Input): { providerTarget: ProviderTarget; target: Input } => {
  const resolved = objectOf(input, 'resolved');
  const raw = objectOf(resolved, 'providerTarget');
  const providerTarget: ProviderTarget = { owner: text(raw, 'owner'), name: text(raw, 'name') };
  const number = integer(raw, 'number');
  if (number) providerTarget.number = number;
  const headOwner = text(raw, 'headOwner');
  if (headOwner) providerTarget.headOwner = headOwner;
  const headName = text(raw, 'headName');
  if (headName) providerTarget.headName = headName;
  return { providerTarget, target: objectOf(resolved, 'target') };
};

const pullPath = (project: Pick<Project, 'owner' | 'name'>, number: number) => `${repoPathOf(project)}/pull-requests/${number}`;

const repoRef = (owner: string, name: string): SourceControlJsonObject => (
  owner.startsWith('~')
    ? { slug: name }
    : { slug: name, project: { key: owner.toUpperCase() } }
);

const reviewerNames = (pull: DcPullRequest) =>
  (pull.reviewers ?? []).flatMap((entry) => {
    const login = entry.user?.name ?? entry.user?.slug;
    return login ? [login] : [];
  });

const reviewStatusOf = (pull: DcPullRequest, login: string) => {
  const matches = (entry: { user?: DcUser }) => {
    const user = entry.user;
    return Boolean(user && (user.name === login || user.slug === login));
  };
  const entry = [...(pull.reviewers ?? []), ...(pull.participants ?? [])].find(matches);
  return (entry?.status ?? '').toUpperCase();
};

const visitComments = (
  activities: Awaited<ReturnType<typeof readActivities>>,
  visit: (comment: DcComment) => boolean | void,
) => {
  const walk = (comment: DcComment | undefined): boolean => {
    if (!comment) return false;
    if (visit(comment) === true) return true;
    for (const reply of comment.comments ?? []) if (walk(reply)) return true;
    return false;
  };
  for (const activity of activities) {
    if (activity.action === 'COMMENTED' && activity.comment && walk(activity.comment)) return true;
  }
  return false;
};

const hasComment = (activities: Awaited<ReturnType<typeof readActivities>>, login: string, body: string) => {
  let found = false;
  visitComments(activities, (comment) => {
    if ((comment.author?.name ?? comment.author?.slug) === login && (comment.text ?? '') === body) {
      found = true;
      return true;
    }
    return false;
  });
  return found;
};

const findPullComment = async (ctx: ServiceContext, project: Pick<Project, 'owner' | 'name'>, number: number, commentId: string): Promise<DcComment | null> => {
  const activities = await readActivities(ctx, project, number);
  let match: DcComment | null = null;
  visitComments(activities, (comment) => {
    if (String(comment.id ?? '') !== commentId) return false;
    match = comment;
    return true;
  });
  return match;
};

export const createMutationHandlers = ({ forge, remoteUrl = gitRemoteUrl }: MutationDependencies): Record<string, Handler> => {
  const ctxOf = (call: Call): ServiceContext => ({ call, api: createApi(call, forge), remoteUrl });

  const unsupported = async (): Promise<SourceControlJson> => {
    throw new CallError('This Bitbucket provider does not support this operation.', 501, 'UNSUPPORTED');
  };

  const resolveTarget = async (ctx: ServiceContext, input: Input): Promise<SourceControlJson> => {
    const context = objectOf(input, 'context');
    const expected = objectOf(context, 'target');
    const kind = text(input, 'kind');
    const replayOf = objectOf(input, 'replayOf');
    const primaryRemote = text(context, 'primaryRemote');
    const expectedProject = objectOf(expected, 'project');
    const selector = text(expectedProject, 'owner') && text(expectedProject, 'name')
      ? { owner: text(expectedProject, 'owner'), name: text(expectedProject, 'name') }
      : undefined;
    const { raw, project } = await resolveRepo(ctx, text(context, 'directory'), primaryRemote, selector);
    const baseTarget: ProviderTarget = { owner: project.owner, name: project.name };

    if (kind === 'change-request-create') {
      const normalized = objectOf(input, 'input');
      const remote = text(normalized, 'remote');
      if (remote && remote !== primaryRemote) {
        throw new CallError(`Pull requests open on the bound remote "${primaryRemote}", not "${remote}"`, 409, 'SOURCE_CONTROL_MUTATION_REMOTE_MISMATCH');
      }
      const headRemote = text(normalized, 'headRemote');
      if (headRemote && headRemote !== primaryRemote) {
        const head = await resolveRepo(ctx, text(context, 'directory'), headRemote);
        if (head.raw.id !== raw.id) {
          baseTarget.headOwner = head.project.owner;
          baseTarget.headName = head.project.name;
        }
      }
      return resolutionJson(
        baseTarget,
        mutationTarget(context, project, { head: text(expected, 'head'), base: text(expected, 'base') }),
      );
    }

    if (kind.startsWith('issue-')) throw new CallError('Bitbucket issues are not supported by this provider.', 501, 'UNSUPPORTED');
    const replayTarget = objectOf(replayOf, 'target');
    const number = integer(replayTarget, 'number') || integer(expected, 'number');
    if (!number) throw new CallError('target number is required', 400, 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT');
    if (Object.keys(replayTarget).length > 0) {
      return resolutionJson({ ...baseTarget, number }, replayTarget);
    }
    const pull = await readPull(ctx, project, number);
    for (const [key, actual] of [
      ['head', pull.fromRef.displayId],
      ['base', pull.toRef.displayId],
      ['headSha', pull.fromRef.latestCommit ?? ''],
    ] as const) {
      const wanted = text(expected, key);
      if (wanted && wanted !== actual) {
        throw new CallError(`The pull request ${key} changed`, 409, 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH');
      }
    }
    const fields: Partial<Pick<SourceControlMutationTarget, (typeof TARGET_KEYS)[number]>> = {
      number,
      head: pull.fromRef.displayId,
      base: pull.toRef.displayId,
    };
    if (pull.fromRef.latestCommit) fields.headSha = pull.fromRef.latestCommit;
    return resolutionJson({ ...baseTarget, number }, mutationTarget(context, project, fields));
  };

  const perform = async (ctx: ServiceContext, input: Input): Promise<SourceControlMutationResult> => {
    const kind = text(input, 'kind');
    const normalized = objectOf(input, 'input');
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    const path = providerTarget.number ? pullPath(providerTarget, number) : repoPathOf(providerTarget);

    switch (kind) {
      case 'change-request-create': {
        const head = text(target, 'head');
        const base = text(target, 'base');
        if (!head || !base) throw new CallError('head and base are required', 400, 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT');
        const body: SourceControlJsonObject = {
          title: text(normalized, 'title'),
          fromRef: { id: `refs/heads/${head}`, repository: repoRef(providerTarget.headOwner ?? providerTarget.owner, providerTarget.headName ?? providerTarget.name) },
          toRef: { id: `refs/heads/${base}`, repository: repoRef(providerTarget.owner, providerTarget.name) },
        };
        if (Object.hasOwn(normalized, 'body')) body.description = text(normalized, 'body');
        if (normalized.draft === true) body.draft = true;
        const created = await ctx.api.json<DcPullRequest>('POST', `${repoPathOf(providerTarget)}/pull-requests`, { body });
        if (!created?.id) throw new CallError('Bitbucket did not return the created pull request', 502);
        return { number: created.id };
      }

      case 'change-request-update': {
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: text(normalized, 'title'),
          description: Object.hasOwn(normalized, 'body') ? text(normalized, 'body') : pull.description ?? '',
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }

      case 'change-request-comment': {
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json('POST', `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, 'body') },
        });
        return {};
      }

      case 'change-request-comment-update': {
        const commentId = text(normalized, 'commentId');
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment) throw new CallError('The comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const version = comment.version ?? 0;
        await ctx.api.json('PUT', `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(version) },
          body: { text: text(normalized, 'body'), version },
        });
        return {};
      }

      case 'change-request-comment-delete': {
        const commentId = text(normalized, 'commentId');
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment) throw new CallError('The comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        await ctx.api.request('DELETE', `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(comment.version ?? 0) },
        });
        return {};
      }

      case 'change-request-thread-reply': {
        const threadId = text(normalized, 'threadId');
        const parentId = Number(threadId);
        if (!Number.isSafeInteger(parentId) || parentId <= 0) {
          throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        }
        const parent = await findPullComment(ctx, providerTarget, number, threadId);
        if (!parent) throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json('POST', `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, 'body'), parent: { id: parentId } },
        });
        return {};
      }

      case 'change-request-thread-resolve': {
        const threadId = text(normalized, 'threadId');
        const comment = await findPullComment(ctx, providerTarget, number, threadId);
        if (!comment) throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const version = comment.version ?? 0;
        await ctx.api.json('PUT', `${path}/comments/${encodeURIComponent(threadId)}`, {
          query: { version: String(version) },
          body: { version, threadResolved: normalized.resolved === true },
        });
        return {};
      }

      case 'change-request-review': {
        const verdict = text(normalized, 'verdict');
        if (verdict !== 'approve' && verdict !== 'request-changes') {
          throw new CallError('Bitbucket reviews take an approve or request-changes verdict', 400);
        }
        const login = ctx.call.session.user?.login;
        if (!login) throw new CallError('A review needs a signed-in account', 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be reviewed', 409);
        const wantedHead = text(target, 'headSha');
        if (wantedHead && pull.fromRef.latestCommit && pull.fromRef.latestCommit !== wantedHead) {
          throw new CallError('The pull request head changed', 409, 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH');
        }
        const status = verdict === 'approve' ? 'APPROVED' : 'NEEDS_WORK';
        await ctx.api.json('PUT', `${path}/participants/${encodeURIComponent(login)}`, {
          query: { version: String(pull.version ?? 0) },
          body: { status },
        });
        let commented = false;
        const bodyText = text(normalized, 'body');
        if (bodyText) {
          try {
            const updated = await readPull(ctx, providerTarget, number);
            await ctx.api.json('POST', `${path}/comments`, {
              query: { version: String(updated.version ?? 0) },
              body: { text: bodyText },
            });
            commented = true;
          } catch (error) {
            if (error instanceof CallError && error.status === 401) throw error;
          }
        }
        return { commented };
      }

      case 'change-request-state': {
        const state = text(normalized, 'state');
        const pull = await readPull(ctx, providerTarget, number);
        if (state === 'closed') {
          if (pull.state === 'OPEN') {
            await ctx.api.json('POST', `${path}/decline`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== 'DECLINED') {
            throw new CallError('Only open pull requests can be declined', 409);
          }
          return { state: 'closed' };
        }
        if (state === 'open') {
          if (pull.state === 'DECLINED') {
            await ctx.api.json('POST', `${path}/reopen`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== 'OPEN') {
            throw new CallError('Only declined pull requests can be reopened', 409);
          }
          return { state: 'open' };
        }
        throw new CallError('state must be open or closed', 400);
      }

      case 'change-request-reviewers': {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean) : [];
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? '',
          reviewers: names.map((name) => ({ user: { name } })),
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }

      case 'change-request-merge': {
        const method = text(normalized, 'method');
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be merged', 409);
        const strategyId = await mergeStrategyFor(ctx, providerTarget, method);
        const response = await ctx.api.request('POST', `${path}/merge`, {
          query: { version: String(pull.version ?? 0) },
          body: { version: pull.version ?? 0, strategyId },
        });
        if (response.status === 202) return { merged: false, outcome: 'queued' };
        const after = await readPull(ctx, providerTarget, number);
        return { merged: after.state === 'MERGED' };
      }

      case 'change-request-ready':
      case 'change-request-draft': {
        const draft = kind === 'change-request-draft';
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? '',
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
          draft,
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return draft ? { draft: true } : { ready: true };
      }

      default:
        throw new CallError(`${kind} is not a write this Bitbucket provider offers`, 501, 'UNSUPPORTED');
    }
  };

  const reconcile = async (ctx: ServiceContext, input: Input): Promise<SourceControlReconcileData> => {
    const kind = text(input, 'kind');
    const normalized = objectOf(input, 'input');
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    switch (kind) {
      case 'change-request-create': {
        const head = text(target, 'head');
        const base = text(target, 'base');
        const page = await ctx.api.json<DcPage<DcPullRequest>>('GET', `${repoPathOf(providerTarget)}/pull-requests`, {
          query: { state: 'OPEN', at: `refs/heads/${head}`, direction: 'OUTGOING', limit: '20' },
        });
        const match = (page.values ?? []).find((pull) => pull.fromRef.displayId === head && pull.toRef.displayId === base);
        return match ? { state: 'succeeded', result: { number: match.id } } : OUTCOME_UNKNOWN;
      }
      case 'change-request-update': {
        const pull = await readPull(ctx, providerTarget, number);
        const titleMatches = pull.title === text(normalized, 'title');
        const bodyMatches = !Object.hasOwn(normalized, 'body') || (pull.description ?? '') === text(normalized, 'body');
        return titleMatches && bodyMatches ? { state: 'succeeded', result: {} } : OUTCOME_UNKNOWN;
      }
      case 'change-request-comment-update': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'commentId'));
        return comment && (comment.text ?? '') === text(normalized, 'body')
          ? { state: 'succeeded', result: {} }
          : OUTCOME_UNKNOWN;
      }
      case 'change-request-comment-delete': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'commentId'));
        return comment ? NOT_APPLIED : { state: 'succeeded', result: {} };
      }
      case 'change-request-thread-resolve': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'threadId'));
        const resolved = comment?.threadResolved === true || comment?.state === 'RESOLVED';
        return comment && resolved === (normalized.resolved === true)
          ? { state: 'succeeded', result: {} }
          : NOT_APPLIED;
      }
      case 'change-request-review': {
        const login = ctx.call.session.user?.login;
        if (!login) return OUTCOME_UNKNOWN;
        const pull = await readPull(ctx, providerTarget, number);
        const verdict = text(normalized, 'verdict');
        const wanted = verdict === 'approve' ? 'APPROVED' : verdict === 'request-changes' ? 'NEEDS_WORK' : '';
        if (!wanted || reviewStatusOf(pull, login) !== wanted) return NOT_APPLIED;
        const bodyText = text(normalized, 'body');
        const commented = bodyText ? hasComment(await readActivities(ctx, providerTarget, number), login, bodyText) : false;
        return { state: 'succeeded', result: { commented } };
      }
      case 'change-request-state': {
        const pull = await readPull(ctx, providerTarget, number);
        const wanted = text(normalized, 'state');
        const actual = pull.state === 'OPEN' ? 'open' : pull.state === 'DECLINED' ? 'closed' : 'merged';
        return actual === wanted ? { state: 'succeeded', result: { state: wanted } } : NOT_APPLIED;
      }
      case 'change-request-reviewers': {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean).sort() : [];
        const pull = await readPull(ctx, providerTarget, number);
        const actual = reviewerNames(pull).sort();
        return actual.length === names.length && actual.every((name, index) => name === names[index])
          ? { state: 'succeeded', result: {} }
          : NOT_APPLIED;
      }
      case 'change-request-merge': {
        const pull = await readPull(ctx, providerTarget, number);
        return pull.state === 'MERGED' ? { state: 'succeeded', result: { merged: true } } : NOT_APPLIED;
      }
      case 'change-request-ready':
      case 'change-request-draft': {
        const pull = await readPull(ctx, providerTarget, number);
        const wantsDraft = kind === 'change-request-draft';
        if (pull.draft === wantsDraft) {
          return { state: 'succeeded', result: wantsDraft ? { draft: true } : { ready: true } };
        }
        return NOT_APPLIED;
      }
      default:
        return OUTCOME_UNKNOWN;
    }
  };

  return {
    'mutation.resolveTarget': async (call, input) => resolveTarget(ctxOf(call), input),
    'mutation.perform': async (call, input) => (await perform(ctxOf(call), input)) as SourceControlJson,
    'mutation.reconcile': async (call, input) => (await reconcile(ctxOf(call), input)) as SourceControlJson,
    resolveChangeRequestSource: unsupported,
  };
};
