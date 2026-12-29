import type {
  SourceControlJson,
  SourceControlJsonObject,
  SourceControlMutationTarget,
  SourceControlReconcileData,
} from '@openchamber/sdk';

import type { ServiceContext } from './client.ts';
import { CallError } from './errors.ts';
import { compact } from './mapping.ts';
import { readActivities, readPull, repoPathOf, resolveRepo } from './repository.ts';
import type { DcComment, DcPullRequest, DcUser, Input, Project, ProviderTarget } from './types.ts';
import { integer, isRecord, objectOf, recordsOf, text } from './util.ts';

export const TARGET_KEYS = ['number', 'head', 'base', 'headSha'] as const;
export const OUTCOME_UNKNOWN: SourceControlReconcileData = { state: 'outcome-unknown' };
export const NOT_APPLIED: SourceControlReconcileData = {
  state: 'failed',
  result: { failureStatus: 409, failureCode: 'SOURCE_CONTROL_MUTATION_NOT_APPLIED' },
};

export type MergeSettings = {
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

export const mergeStrategyId = (settings: MergeSettings, method: string): string => {
  const order = MERGE_STRATEGIES[method];
  if (!order) throw new CallError('merge method must be merge, squash or rebase', 400);
  const mergeConfig = isRecord(settings) && isRecord(settings.mergeConfig) ? settings.mergeConfig : {};
  const enabled = new Set<string>();
  for (const entry of recordsOf<{ id?: unknown; enabled?: unknown }>(mergeConfig.strategies)) {
    if (typeof entry.id === 'string' && entry.id && entry.enabled !== false) enabled.add(entry.id);
  }
  const fallback = isRecord(mergeConfig.defaultStrategy) ? mergeConfig.defaultStrategy : null;
  if (fallback && typeof fallback.id === 'string' && fallback.id && fallback.enabled !== false) enabled.add(fallback.id);
  if (enabled.size === 0) return order[0]!;
  const chosen = order.find((id) => enabled.has(id));
  if (!chosen) throw new CallError(`The repository does not enable the "${method}" merge method`, 422);
  return chosen;
};

export const mergeStrategyFor = async (
  ctx: ServiceContext,
  project: Pick<Project, 'owner' | 'name'>,
  method: string,
): Promise<string> => {
  if (!MERGE_STRATEGIES[method]) throw new CallError('merge method must be merge, squash or rebase', 400);
  const settings = await ctx.api.json<MergeSettings>('GET', `${repoPathOf(project)}/settings/pull-requests`);
  return mergeStrategyId(isRecord(settings) ? settings : {}, method);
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

export const readResolved = (input: Input): { providerTarget: ProviderTarget; target: Input } => {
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

export const pullPath = (project: Pick<Project, 'owner' | 'name'>, number: number) => `${repoPathOf(project)}/pull-requests/${number}`;

export const repoRef = (owner: string, name: string): SourceControlJsonObject => (
  owner.startsWith('~')
    ? { slug: name }
    : { slug: name, project: { key: owner.toUpperCase() } }
);

export const reviewerNames = (pull: DcPullRequest) =>
  recordsOf<{ user?: DcUser }>(pull.reviewers).flatMap((entry) => {
    const login = entry.user?.name ?? entry.user?.slug;
    return typeof login === 'string' && login ? [login] : [];
  });

export const reviewStatusOf = (pull: DcPullRequest, login: string) => {
  const matches = (entry: { user?: DcUser }) => {
    const user = entry.user;
    return Boolean(user && (user.name === login || user.slug === login));
  };
  const entries = [...recordsOf<{ user?: DcUser; status?: unknown }>(pull.reviewers), ...recordsOf<{ user?: DcUser; status?: unknown }>(pull.participants)];
  const entry = entries.find(matches);
  return typeof entry?.status === 'string' ? entry.status.toUpperCase() : '';
};

export const visitComments = (
  activities: Awaited<ReturnType<typeof readActivities>>,
  visit: (comment: DcComment) => boolean | void,
) => {
  const walk = (comment: DcComment | undefined): boolean => {
    if (!comment || typeof comment !== 'object') return false;
    if (visit(comment) === true) return true;
    for (const reply of recordsOf<DcComment>(comment.comments)) if (walk(reply)) return true;
    return false;
  };
  for (const activity of recordsOf<{ action?: unknown; comment?: DcComment }>(activities)) {
    if (activity.action === 'COMMENTED' && activity.comment && walk(activity.comment)) return true;
  }
  return false;
};

export const hasComment = (activities: Awaited<ReturnType<typeof readActivities>>, login: string, body: string) => {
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

export const findPullComment = async (
  ctx: ServiceContext,
  project: Pick<Project, 'owner' | 'name'>,
  number: number,
  commentId: string,
): Promise<DcComment | null> => {
  const activities = await readActivities(ctx, project, number);
  let match: DcComment | null = null;
  visitComments(activities, (comment) => {
    if (String(comment.id ?? '') !== commentId) return false;
    match = comment;
    return true;
  });
  return match;
};

export const resolveMutationTarget = async (ctx: ServiceContext, input: Input): Promise<SourceControlJson> => {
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
  if (Object.keys(replayTarget).length > 0) return resolutionJson({ ...baseTarget, number }, replayTarget);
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
