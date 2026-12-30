import { execFile } from 'node:child_process';

import { parseBitbucketRemote } from '../../src/shared/bitbucket-url.ts';
import { timeoutWithin } from '../util/timeout.ts';
import { CallError } from './errors.ts';
import { mapProject } from './mapping.ts';
import type { ServiceContext } from './client.ts';
import type { DcActivity, DcCommit, DcMergeCheck, DcPullRequest, DcRepository, DcStatus, Project } from './types.ts';
import { isRecord, normalizeOwner, pageOf, recordOf, restPrefix } from './util.ts';

export type RemoteUrl = (directory: string, remote: string) => Promise<string>;

export const gitRemoteUrl: RemoteUrl = (directory, remote) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-C', directory, 'remote', 'get-url', '--', remote],
      { timeout: timeoutWithin(5_000), env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout) => {
        if (error) reject(new CallError(`The remote "${remote}" could not be read`, 404, 'REMOTE_NOT_FOUND'));
        else resolve(stdout.trim());
      },
    );
  });

export const repoPathOf = (project: Pick<Project, 'owner' | 'name'>) => restPrefix(project.owner, project.name);

export const resolveRepo = async (
  ctx: ServiceContext,
  directory: string,
  remote: string,
  selector?: { owner: string; name: string },
): Promise<{ raw: DcRepository; project: Project }> => {
  let owner: string;
  let name: string;
  if (selector) {
    owner = normalizeOwner(selector.owner);
    name = selector.name;
  } else {
    const parsed = parseBitbucketRemote(await ctx.remoteUrl(directory, remote), ctx.call.session.instance);
    if (!parsed) throw new CallError(`The remote "${remote}" is not a repository on ${ctx.call.session.instance}`, 404, 'REMOTE_NOT_ON_INSTANCE');
    owner = parsed.owner;
    name = parsed.slug;
  }
  const value = await ctx.api.json<unknown>('GET', restPrefix(owner, name));
  const raw = recordOf<DcRepository>(value, 'repository answer');
  if (typeof raw.slug !== 'string' || !raw.slug) throw new CallError('Bitbucket returned an incomplete repository.', 502, 'BAD_RESPONSE');
  const remoteName = selector ? undefined : remote;
  return { raw, project: mapProject(ctx.call, raw, remoteName, owner) };
};

export const readPull = async (ctx: ServiceContext, project: Pick<Project, 'owner' | 'name'>, number: number) => {
  const value = await ctx.api.json<unknown>('GET', `${repoPathOf(project)}/pull-requests/${number}`);
  const raw = recordOf<DcPullRequest>(value, 'pull request answer');
  if (typeof raw.id !== 'number' || !Number.isFinite(raw.id)) {
    throw new CallError('Bitbucket returned an incomplete pull request.', 502, 'BAD_RESPONSE');
  }
  if (!isRecord(raw.fromRef) || !isRecord(raw.toRef)) {
    throw new CallError('Bitbucket returned an incomplete pull request.', 502, 'BAD_RESPONSE');
  }
  return raw;
};

export const readDefaultBranchSafe = async (ctx: ServiceContext, project: Pick<Project, 'owner' | 'name'>): Promise<string | undefined> => {
  try {
    const branch = await ctx.api.json<unknown>('GET', `${repoPathOf(project)}/branches/default`);
    return isRecord(branch) && typeof branch.displayId === 'string' && branch.displayId ? branch.displayId : undefined;
  } catch (error) {
    if (error instanceof CallError && error.status === 401) throw error;
    return undefined;
  }
};

export const readMergeCheckSafe = async (
  ctx: ServiceContext,
  project: Pick<Project, 'owner' | 'name'>,
  number: number,
): Promise<{ mergeable: boolean | null; mergeableState: string | null }> => {
  try {
    const value = await ctx.api.json<unknown>('GET', `${repoPathOf(project)}/pull-requests/${number}/merge`);
    if (!isRecord(value)) return { mergeable: null, mergeableState: null };
    const answer = value as DcMergeCheck;
    if (typeof answer.canMerge !== 'boolean') return { mergeable: null, mergeableState: null };
    const conflicted = answer.conflicted === true || answer.outcome === 'CONFLICTED';
    const mergeable = answer.canMerge && !conflicted;
    const outcome = typeof answer.outcome === 'string' ? answer.outcome.trim() : '';
    const mergeableState = mergeable
      ? 'clean'
      : conflicted
        ? 'dirty'
        : outcome && outcome.toUpperCase() !== 'CLEAN'
          ? outcome.toLowerCase()
          : 'blocked';
    return { mergeable, mergeableState };
  } catch (error) {
    if (error instanceof CallError && error.status === 401) throw error;
    return { mergeable: null, mergeableState: null };
  }
};

export const pullQuery = (state: string) => {
  switch (state) {
    case 'merged':
      return 'MERGED';
    case 'closed':
      return 'DECLINED';
    case 'all':
      return 'ALL';
    default:
      return 'OPEN';
  }
};

export const findBranchPull = async (ctx: ServiceContext, project: Project, branch: string): Promise<DcPullRequest | null> => {
  const base = `${repoPathOf(project)}/pull-requests`;
  const open = pageOf<DcPullRequest>(
    await ctx.api.json('GET', base, {
      query: { at: `refs/heads/${branch}`, direction: 'OUTGOING', state: 'OPEN', limit: '1' },
    }),
    'pull request page',
  );
  const openFind = open.values.find((pull) => typeof pull.id === 'number' && Number.isFinite(pull.id));
  if (openFind) return openFind;
  const recent = pageOf<DcPullRequest>(
    await ctx.api.json('GET', base, {
      query: { at: `refs/heads/${branch}`, direction: 'OUTGOING', state: 'ALL', limit: '1', order: 'NEWEST' },
    }),
    'pull request page',
  );
  const recentFind = recent.values.find((pull) => typeof pull.id === 'number' && Number.isFinite(pull.id));
  return recentFind ?? null;
};

const ACTIVITY_PAGE_LIMIT = 100;
const ACTIVITY_PAGE_MAX = 3;

export const readActivities = async (ctx: ServiceContext, project: Pick<Project, 'owner' | 'name'>, number: number): Promise<DcActivity[]> => {
  const path = `${repoPathOf(project)}/pull-requests/${number}/activities`;
  const activities: DcActivity[] = [];
  let start: number | undefined;
  for (let pageIndex = 0; pageIndex < ACTIVITY_PAGE_MAX; pageIndex += 1) {
    const page = pageOf<DcActivity>(
      await ctx.api.json('GET', path, {
        query: { limit: String(ACTIVITY_PAGE_LIMIT), ...(start === undefined ? {} : { start: String(start) }) },
      }),
      'activity page',
    );
    activities.push(...page.values);
    if (page.isLastPage || page.nextPageStart === undefined) break;
    start = page.nextPageStart;
  }
  return activities;
};

const COMMIT_PAGE_LIMIT = 100;
const COMMIT_PAGE_MAX = 3;

export const readCommits = async (
  ctx: ServiceContext,
  project: Pick<Project, 'owner' | 'name'>,
  number: number,
): Promise<{ values: DcCommit[]; complete: boolean }> => {
  const path = `${repoPathOf(project)}/pull-requests/${number}/commits`;
  const values: DcCommit[] = [];
  let start: number | undefined;
  let hasMore = false;
  for (let pageIndex = 0; pageIndex < COMMIT_PAGE_MAX; pageIndex += 1) {
    const page = pageOf<DcCommit>(
      await ctx.api.json('GET', path, {
        query: { limit: String(COMMIT_PAGE_LIMIT), ...(start === undefined ? {} : { start: String(start) }) },
      }),
      'commit page',
    );
    values.push(...page.values);
    hasMore = !page.isLastPage && page.nextPageStart !== undefined;
    if (!hasMore) break;
    start = page.nextPageStart;
  }
  return { values, complete: !hasMore };
};

export const readBuildStatusesSafe = async (ctx: ServiceContext, sha: string): Promise<DcStatus[]> => {
  const path = `/rest/build-status/1.0/commits/${encodeURIComponent(sha)}`;
  const statuses: DcStatus[] = [];
  try {
    let start: number | undefined;
    for (let pageIndex = 0; pageIndex < 2; pageIndex += 1) {
      const page = pageOf<DcStatus>(
        await ctx.api.json('GET', path, {
          query: { limit: '100', ...(start === undefined ? {} : { start: String(start) }) },
        }),
        'build status page',
      );
      statuses.push(...page.values);
      if (page.isLastPage || page.nextPageStart === undefined) break;
      start = page.nextPageStart;
    }
    return statuses;
  } catch (error) {
    if (error instanceof CallError && error.status === 401) throw error;
    return [];
  }
};

export const remoteFile = async (ctx: ServiceContext, project: Project, path: string, at: string): Promise<string> => {
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) throw new CallError(`"${path}" is not a file path`, 400);
  return ctx.api.text(`${repoPathOf(project)}/raw/${segments.map(encodeURIComponent).join('/')}`, { query: { at } });
};
