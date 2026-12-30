import type { SourceControlForgeUser, SourceControlJson, SourceControlProbeData } from '@openchamber/sdk';

import { jiraLinksFor, jiraOptionsFromSettings, jiraReferencesFor } from '../../src/shared/jira-links.ts';
import { createApi, type Forge, type ServiceContext } from './client.ts';
import { reviewDraftKey, type DraftStore } from './drafts.ts';
import { CallError } from './errors.ts';
import { findCurrentUser } from './identity.ts';
import { compact, mapCI, mapCommits, mapPull, mapPullComments, mapReviewData, mapReviewThreads } from './mapping.ts';
import {
  findBranchPull,
  gitRemoteUrl,
  pullQuery,
  readActivities,
  readBuildStatusesSafe,
  readCommits,
  readDefaultBranchSafe,
  readMergeCheckSafe,
  readPull,
  remoteFile,
  repoPathOf,
  resolveRepo,
  type RemoteUrl,
} from './repository.ts';
import { normalizeDiff, splitDiff } from './diff.ts';
import type { DcAppProperties, DcPullRequest, DcUser, Handler, Input } from './types.ts';
import { isRecord, integer, normalizeOwner, pageOf, recordOf, recordsOf, restPrefix, selectorOf, text, webPath } from './util.ts';

export type ReadDependencies = {
  forge: Forge;
  remoteUrl?: RemoteUrl;
  drafts: DraftStore;
  readSettings?: () => Promise<Record<string, string>>;
};

const PAGE_SIZE = 20;
const SCAN_PAGE_SIZE = 100;
const SCAN_TTL_MS = 2 * 60_000;
const SCAN_CACHE_MAX = 16;
const SCAN_PAGES_MAX = 1_000;

type FilteredPullScan = {
  matches: DcPullRequest[];
  seen: Set<number>;
  nextStart: number;
  exhausted: boolean;
  expiresAt: number;
};

export const createReadHandlers = ({ forge, remoteUrl = gitRemoteUrl, drafts, readSettings }: ReadDependencies): Record<string, Handler> => {
  const ctxOf = (call: ServiceContext['call']): ServiceContext => ({ call, api: createApi(call, forge), remoteUrl });
  // Filtered PR listing has no server-side title/people search in Bitbucket
  // Data Center, so keep a short-lived scan cursor per filter. Page N resumes
  // the Bitbucket scan instead of restarting or stopping at a fixed item cap.
  const filteredScans = new Map<string, FilteredPullScan>();
  const pruneScans = (now: number) => {
    for (const [key, scan] of filteredScans) {
      if (scan.expiresAt <= now) filteredScans.delete(key);
    }
    while (filteredScans.size >= SCAN_CACHE_MAX) {
      const oldest = filteredScans.keys().next().value;
      if (oldest === undefined) break;
      filteredScans.delete(oldest);
    }
  };

  const labelsUnsupported = async (): Promise<SourceControlJson> => {
    throw new CallError('Bitbucket Data Center has no pull request labels.', 501, 'UNSUPPORTED');
  };

  return {
    'auth.verify': async (call) => {
      const user = await findCurrentUser(ctxOf(call));
      const forgeUser: SourceControlForgeUser = {
        id: Number(user.id ?? 0),
        login: user.name ?? user.slug ?? String(user.id ?? ''),
      };
      if (user.displayName) forgeUser.name = user.displayName;
      if (user.emailAddress) forgeUser.email = user.emailAddress;
      return { user: forgeUser };
    },

    'auth.probe': async (call): Promise<SourceControlProbeData> => {
      const ctx = ctxOf(call);
      try {
        const value = await ctx.api.json<unknown>('GET', '/rest/api/1.0/application-properties');
        const properties = recordOf<DcAppProperties>(value, 'application-properties answer');
        if (typeof properties.version === 'string' || properties.displayName === 'Bitbucket') {
          return { supported: true, ...(typeof properties.version === 'string' && properties.version ? { version: properties.version } : {}) };
        }
        return { supported: false, message: 'This server does not identify as Bitbucket Data Center.' };
      } catch (error) {
        if (error instanceof CallError && (error.status === 401 || error.status === 403)) {
          return { supported: true, message: 'The server requires a token.' };
        }
        if (error instanceof CallError && error.status === 404) return { supported: false, message: 'This server does not expose the Bitbucket REST API.' };
        throw error;
      }
    },

    changeRequestStatus: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'));
      const branch = text(input, 'branch');
      const found = await findBranchPull(ctx, project, branch);
      const [defaultBranch, statuses, merge] = await Promise.all([
        project.defaultBranch ? Promise.resolve(project.defaultBranch) : readDefaultBranchSafe(ctx, project),
        found?.fromRef.latestCommit ? readBuildStatusesSafe(ctx, found.fromRef.latestCommit) : Promise.resolve([]),
        found?.state === 'OPEN' ? readMergeCheckSafe(ctx, project, found.id) : Promise.resolve({ mergeable: null, mergeableState: null }),
      ]);
      const projectWithBranch = defaultBranch ? { ...project, defaultBranch } : project;
      const changeRequest = found ? mapPull(call, found, projectWithBranch) : null;
      if (changeRequest && merge.mergeable !== null) {
        changeRequest.mergeable = merge.mergeable;
        changeRequest.mergeableState = merge.mergeableState;
      }
      const ci = mapCI(call, statuses, false);
      return {
        identity: call.identity,
        project: projectWithBranch,
        branch,
        changeRequest,
        ci,
        ...(changeRequest?.state === 'open' && merge.mergeable !== null ? { canMerge: merge.mergeable } : {}),
        resolvedRemoteName: text(input, 'remote') || null,
        defaultBranch: defaultBranch ?? null,
      };
    },

    listChangeRequests: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'));
      const page = Math.max(1, integer(input, 'page') || 1);
      const state = text(input, 'state') || 'open';
      const stateQuery = pullQuery(state);
      const query = text(input, 'query').trim().toLowerCase();
      const people = text(input, 'people') || 'any';
      const login = call.session.user?.login?.toLowerCase() ?? '';
      const rawLogin = (user?: DcUser) => {
        const value = user?.name ?? user?.slug ?? '';
        return typeof value === 'string' ? value.toLowerCase() : '';
      };
      const matches = (pull: DcPullRequest) => {
        if (query && !(typeof pull.title === 'string' ? pull.title : '').toLowerCase().includes(query)) return false;
        if (people === 'any') return true;
        if (!login) return false;
        if (people === 'created') return rawLogin(pull.author?.user) === login;
        const reviewers = recordsOf<{ user?: DcUser }>(pull.reviewers).some((entry) => rawLogin(entry.user) === login);
        if (people === 'reviewRequested') return reviewers;
        if (people === 'assigned') return reviewers || recordsOf<{ user?: DcUser }>(pull.participants).some((entry) => rawLogin(entry.user) === login);
        return true;
      };
      const listPath = `${repoPathOf(project)}/pull-requests`;
      if (!query && people === 'any') {
        const start = (page - 1) * PAGE_SIZE;
        const response = pageOf<DcPullRequest>(
          await ctx.api.json('GET', listPath, {
            query: { state: stateQuery, limit: String(PAGE_SIZE), start: String(start), order: 'NEWEST' },
          }),
          'pull request page',
        );
        const pulls = response.values.filter((pull) => typeof pull.id === 'number' && Number.isFinite(pull.id));
        return { items: pulls.map((pull) => mapPull(call, pull, project)), page, hasMore: !response.isLastPage };
      }

      const scanKey = JSON.stringify([
        call.session.instance,
        String(call.session.user?.id ?? ''),
        login,
        project.owner,
        project.name,
        stateQuery,
        query,
        people,
      ]);
      const now = Date.now();
      if (page === 1) filteredScans.delete(scanKey);
      let scan = page > 1 ? filteredScans.get(scanKey) : undefined;
      if (scan && scan.expiresAt <= now) {
        filteredScans.delete(scanKey);
        scan = undefined;
      }
      if (!scan) {
        pruneScans(now);
        scan = {
          matches: [],
          seen: new Set(),
          nextStart: 0,
          exhausted: false,
          expiresAt: now + SCAN_TTL_MS,
        };
        filteredScans.set(scanKey, scan);
      } else {
        scan.expiresAt = now + SCAN_TTL_MS;
        filteredScans.delete(scanKey);
        filteredScans.set(scanKey, scan);
      }

      const offset = (page - 1) * PAGE_SIZE;
      const wanted = offset + PAGE_SIZE;
      let fetchedPages = 0;
      while (!scan.exhausted && scan.matches.length < wanted) {
        if (fetchedPages >= SCAN_PAGES_MAX) {
          throw new CallError('Bitbucket returned too many pull request pages to scan.', 502, 'BAD_RESPONSE');
        }
        fetchedPages += 1;
        const start = scan.nextStart;
        const response = pageOf<DcPullRequest>(
          await ctx.api.json('GET', listPath, {
            query: { state: stateQuery, limit: String(SCAN_PAGE_SIZE), start: String(start), order: 'NEWEST' },
          }),
          'pull request page',
        );
        for (const pull of response.values) {
          if (typeof pull.id !== 'number' || !Number.isFinite(pull.id) || scan.seen.has(pull.id)) continue;
          scan.seen.add(pull.id);
          if (matches(pull)) scan.matches.push(pull);
        }
        const next = response.isLastPage ? undefined : response.nextPageStart;
        if (next === undefined || next <= start) scan.exhausted = true;
        else scan.nextStart = next;
      }

      const items = scan.matches.slice(offset, offset + PAGE_SIZE).map((pull) => mapPull(call, pull, project));
      return {
        items,
        page,
        hasMore: scan.matches.length > offset + PAGE_SIZE || (!scan.exhausted && scan.matches.length >= offset + PAGE_SIZE),
      };
    },

    changeRequestContext: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, 'project');
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'), selector);
      const number = integer(input, 'number');
      const raw = await readPull(ctx, project, number);
      const jiraSettings = input.includeReferences === true && readSettings
        ? await readSettings().catch((): Record<string, string> => ({}))
        : {};
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const [activities, rawDiff, rawCommits, statuses] = await Promise.all([
        readActivities(ctx, project, number),
        input.includeDiff === true ? ctx.api.text(`${repoPathOf(project)}/pull-requests/${number}/diff`) : Promise.resolve(''),
        readCommits(ctx, project, number),
        raw.fromRef.latestCommit ? readBuildStatusesSafe(ctx, raw.fromRef.latestCommit) : Promise.resolve([]),
      ]);
      const diff = rawDiff ? normalizeDiff(rawDiff) : '';
      const parsed = diff ? [...splitDiff(diff).values()].map((entry) => entry.file) : [];
      const { issueComments, reviewComments } = mapPullComments(call, activities, pullUrl);
      const { reviewers, reviewerStates, reviews, verdicts } = mapReviewData(call, raw, activities, pullUrl);
      const ci = mapCI(call, statuses, input.includeCIDetails === true);
      const context: Record<string, unknown> = {
        identity: call.identity,
        project,
        changeRequest: mapPull(call, raw, project),
        issueComments,
        reviewComments,
        files: parsed,
        ci,
        commits: mapCommits(project, rawCommits.values),
        commitsComplete: rawCommits.complete,
        verdicts,
        reviewers,
        reviewerStates,
        reviews,
        fetchedAt: Date.now(),
      };
      if (diff) context.diff = diff;
      if (input.includeReferences === true) {
        const links = jiraLinksFor(
          [raw.fromRef?.displayId ?? '', typeof raw.title === 'string' ? raw.title : '', typeof raw.description === 'string' ? raw.description : ''],
          jiraOptionsFromSettings(jiraSettings),
        );
        const references = jiraReferencesFor(links);
        if (references.length > 0) context.references = references;
      }
      return context as SourceControlJson;
    },

    issueComments: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, 'project');
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'), selector);
      const number = integer(input, 'number');
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const activities = await readActivities(ctx, project, number);
      return mapPullComments(call, activities, pullUrl).issueComments;
    },

    reviewState: async (call, input) => {
      const ctx = ctxOf(call);
      if (!call.session.user?.login) throw new CallError('A review needs a signed-in account', 401);
      const selector = selectorOf(input, 'project');
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'), selector);
      const number = integer(input, 'number');
      const [pull, activities] = await Promise.all([
        readPull(ctx, project, number),
        readActivities(ctx, project, number),
      ]);
      const headSha = (typeof pull.fromRef.latestCommit === 'string' ? pull.fromRef.latestCommit : '').toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(headSha)) {
        throw new CallError('The pull request head is unavailable', 502);
      }
      const pullUrl = `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${number}`;
      const authorLogin = pull.author?.user?.name ?? pull.author?.user?.slug ?? '';
      const authorText = typeof authorLogin === 'string' ? authorLogin : '';
      const viewerIsAuthor = Boolean(authorText && authorText.toLowerCase() === call.session.user.login.toLowerCase());
      const { threads, truncated } = mapReviewThreads(call, activities, pullUrl);
      const draft = drafts.get(reviewDraftKey(call, project, number));
      return {
        connected: true,
        viewerIsAuthor,
        headSha,
        draft: draft
          ? {
              id: draft.id,
              body: draft.body,
              comments: draft.comments.map((comment) => ({
                id: comment.id,
                path: comment.path,
                side: comment.side,
                line: comment.line,
                startLine: comment.startLine,
                body: comment.body,
                author: comment.author ? { login: comment.author } : null,
              })),
            }
          : null,
        threads,
        truncated,
      };
    },

    projectUpstream: async (call) => ({ identity: call.identity, isFork: false, upstream: null }),

    projectBranches: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, 'project');
      if (!selector) throw new CallError('project is required', 400);
      const owner = normalizeOwner(selector.owner);
      const branches: string[] = [];
      let start: number | undefined;
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const page = pageOf<{ displayId?: unknown }>(
          await ctx.api.json('GET', `${restPrefix(owner, selector.name)}/branches`, {
            query: { limit: '100', ...(start === undefined ? {} : { start: String(start) }) },
          }),
          'branch page',
        );
        for (const branch of page.values) if (typeof branch.displayId === 'string' && branch.displayId) branches.push(branch.displayId);
        if (page.isLastPage || page.nextPageStart === undefined) break;
        start = page.nextPageStart;
      }
      return branches;
    },

    listLabels: labelsUnsupported,

    listReviewerCandidates: async (call, input) => {
      const ctx = ctxOf(call);
      const selector = selectorOf(input, 'project');
      if (!selector) throw new CallError('project is required', 400);
      const candidates: Array<{ id: string; login: string }> = [];
      const seen = new Set<string>();
      let start: number | undefined;
      for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
        const page = pageOf<DcUser>(
          await ctx.api.json('GET', '/rest/api/1.0/users', {
            query: { limit: '1000', ...(start === undefined ? {} : { start: String(start) }) },
          }),
          'user page',
        );
        for (const user of page.values) {
          if (user.active === false) continue;
          if (user.type !== undefined && user.type !== 'NORMAL') continue;
          const rawLogin = user.name ?? user.slug ?? (user.id !== undefined ? String(user.id) : '');
          const login = typeof rawLogin === 'string' ? rawLogin : '';
          if (!login || seen.has(login)) continue;
          seen.add(login);
          const terms = [
            typeof user.displayName === 'string' ? user.displayName.trim() : '',
            login,
            typeof user.emailAddress === 'string' ? user.emailAddress.trim() : '',
          ].filter((value): value is string => Boolean(value));
          candidates.push({ id: login, login: [...new Set(terms)].join(' · ') });
        }
        if (page.isLastPage || page.nextPageStart === undefined) break;
        start = page.nextPageStart;
      }
      return candidates.sort((left, right) => left.login.localeCompare(right.login));
    },

    readChangeRequestPatch: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'));
      const number = integer(input, 'number');
      const patch = normalizeDiff(await ctx.api.text(`${repoPathOf(project)}/pull-requests/${number}/diff`));
      return { patch, meta: { owner: project.owner, repo: project.name, number } };
    },

    readChangeRequestFile: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'));
      const number = integer(input, 'number');
      const raw = await readPull(ctx, project, number);
      const path = text(input, 'path');
      const status = text(input, 'status');
      const originalAt = raw.toRef.latestCommit;
      const modifiedAt = raw.fromRef.latestCommit;
      const [original, modified] = await Promise.all([
        status === 'A' || !originalAt ? '' : remoteFile(ctx, project, text(input, 'previousPath') || path, originalAt),
        status === 'D' || !modifiedAt ? '' : remoteFile(ctx, project, path, modifiedAt),
      ]);
      return { original, modified };
    },

    liveSummaries: async (call, input) => {
      const ctx = ctxOf(call);
      const refsOf = (key: string) => {
        const value = input[key];
        return (Array.isArray(value) ? value : []).flatMap((ref) => {
          if (Object(ref) !== ref || Array.isArray(ref) || ref === null) return [];
          const object = Object(ref) as Input;
          const owner = text(object, 'owner');
          const repo = text(object, 'repo');
          const number = integer(object, 'number');
          return owner && repo && number ? [{ owner, repo, number }] : [];
        });
      };
      const summaries = await Promise.all(
        refsOf('refs').map(async (ref) => {
          try {
            const { project } = await resolveRepo(ctx, '', '', { owner: ref.owner, name: ref.repo });
            const pull = await readPull(ctx, project, ref.number);
            const mapped = mapPull(call, pull, project);
            const [statuses, merge] = await Promise.all([
              pull.fromRef.latestCommit ? readBuildStatusesSafe(ctx, pull.fromRef.latestCommit) : Promise.resolve([]),
              pull.state === 'OPEN' ? readMergeCheckSafe(ctx, project, pull.id) : Promise.resolve({ mergeable: null, mergeableState: null }),
            ]);
            const ci = mapCI(call, statuses, false);
            return {
              owner: ref.owner,
              repo: ref.repo,
              number: mapped.number,
              state: mapped.state,
              draft: mapped.draft,
              title: mapped.title,
              mergeable: merge.mergeable,
              mergeableState: merge.mergeableState,
              checks: ci?.summary ?? null,
              headSha: mapped.headSha ?? null,
              base: mapped.base,
            };
          } catch (error) {
            if (error instanceof CallError && error.status === 401) throw error;
            return null;
          }
        }),
      );
      return { summaries: summaries.filter((item) => item !== null), issueSummaries: [] };
    },

    readChangeRequestHead: async (call, input) => {
      const ctx = ctxOf(call);
      const { project } = await resolveRepo(ctx, text(input, 'directory'), text(input, 'remote'));
      const pull = await readPull(ctx, project, integer(input, 'number'));
      return {
        project: compact(project),
        headSha: (typeof pull.fromRef.latestCommit === 'string' ? pull.fromRef.latestCommit : '').toLowerCase(),
        headBranch: typeof pull.fromRef.displayId === 'string' ? pull.fromRef.displayId : '',
        headOwner: normalizeOwner(isRecord(pull.fromRef.repository) && isRecord(pull.fromRef.repository.project) && typeof pull.fromRef.repository.project.key === 'string'
          ? pull.fromRef.repository.project.key
          : project.owner),
      };
    },
  };
};
