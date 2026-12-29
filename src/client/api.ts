import type { HostClient } from '@openchamber/sdk';
import { createDcApi } from './dc.ts';
import { createProviderApi } from './provider-api.ts';
import { serviceRequest } from './service-transport.ts';
import type { BuildReport, Comment, CommentInput, CommitStatus, MergeCheck, MergeStrategy, PullRequest, Repo, User } from './core.ts';

// One API for the self-hosted Data Center server. Every call goes through the
// local service, which owns the server URL and the HTTP access token. The
// panel and the Work Status section prefer the provider-backed /panel service
// endpoint and fall back to the legacy raw adapter for older services and the
// static demo host.

export * from './core.ts';

/** The "All my PRs" screen's only row: the instance-wide Data Center dashboard. */
export type AccountSource = { label: string; load: () => Promise<PullRequest[]> };
export type PullRequestCounts = { open: number; mine: number; review: number };
export type PullRequestList = { prs: PullRequest[]; counts: PullRequestCounts };

export type Api = {
  /** Fetch a PR image through the service and return it as a data URL. */
  image: (url: string) => Promise<string>;
  me: (repo: Repo) => Promise<User>;
  repository: (repo: Repo) => Promise<{ full_name: string; mainbranch?: { name: string } }>;
  mergeStrategies: (repo: Repo, branch: string) => Promise<{ strategies: MergeStrategy[]; fallback: MergeStrategy }>;
  mergeCheck: (repo: Repo, id: number) => Promise<MergeCheck>;
  listPullRequests: (repo: Repo, filter: 'open' | 'mine' | 'review', search?: string) => Promise<PullRequestList>;
  branchPullRequest: (repo: Repo, branch: string) => Promise<PullRequest | null>;
  pullRequestForBranch: (repo: Repo, branch: string) => Promise<PullRequest | null>;
  pullRequest: (repo: Repo, id: number) => Promise<PullRequest>;
  statuses: (repo: Repo, pr: PullRequest) => Promise<CommitStatus[]>;
  builds: (repo: Repo, branch?: string) => Promise<BuildReport>;
  comments: (repo: Repo, id: number) => Promise<Comment[]>;
  diff: (repo: Repo, pr: PullRequest) => Promise<string>;
  members: (repo: Repo) => Promise<User[]>;
  /** Users matching a name or username, for the reviewer picker. */
  searchUsers: (repo: Repo, query: string) => Promise<User[]>;
  defaultReviewers: (repo: Repo, source?: string, destination?: string) => Promise<User[]>;
  createPullRequest: (
    repo: Repo,
    input: { title: string; description: string; source: string; destination: string; reviewers: string[]; draft: boolean; closeSourceBranch: boolean },
  ) => Promise<PullRequest>;
  updatePullRequest: (repo: Repo, pr: PullRequest, changes: { title?: string; description?: string; draft?: boolean; reviewers?: string[] }) => Promise<PullRequest>;
  approve: (repo: Repo, id: number, on: boolean) => Promise<unknown>;
  requestChanges: (repo: Repo, id: number, on: boolean) => Promise<unknown>;
  decline: (repo: Repo, id: number) => Promise<unknown>;
  merge: (repo: Repo, id: number, strategy: MergeStrategy, closeSourceBranch: boolean) => Promise<{ queued: boolean }>;
  comment: (repo: Repo, id: number, text: string, input?: CommentInput) => Promise<Comment>;
  editComment: (repo: Repo, pr: PullRequest, comment: Comment, text: string) => Promise<Comment>;
  deleteComment: (repo: Repo, pr: PullRequest, comment: Comment) => Promise<unknown>;
  reply: (repo: Repo, id: number, parentId: number, text: string) => Promise<Comment>;
  setTask: (repo: Repo, pr: PullRequest, comment: Comment, resolved: boolean) => Promise<Comment>;
  setThreadResolved: (repo: Repo, pr: PullRequest, comment: Comment, resolved: boolean) => Promise<Comment>;
  /** The instance-wide dashboard behind "All my PRs", when the server is known. */
  accountSources: (dcOrigin?: string) => Promise<AccountSource[]>;
};

const createLegacyApi = (host: HostClient): Api => {
  const dc = createDcApi(host);
  return {
    image: (url) => dc.image(url),
    me: (repo) => dc.me(repo),
    repository: (repo) => dc.repository(repo),
    mergeStrategies: (repo, branch) => dc.mergeStrategies(repo, branch),
    mergeCheck: (repo, id) => dc.mergeCheck(repo, id),
    listPullRequests: (repo, filter, search) => dc.listPullRequests(repo, filter, search),
    branchPullRequest: (repo, branch) => dc.branchPullRequest(repo, branch),
    pullRequestForBranch: (repo, branch) => dc.pullRequestForBranch(repo, branch),
    pullRequest: (repo, id) => dc.pullRequest(repo, id),
    statuses: (repo, pr) => dc.statuses(repo, pr),
    builds: (repo, branch) => dc.builds(repo, branch),
    comments: (repo, id) => dc.comments(repo, id),
    diff: (repo, pr) => dc.diff(repo, pr),
    members: (repo) => dc.members(repo),
    searchUsers: (repo, query) => dc.searchUsers(repo, query),
    defaultReviewers: (repo, source, destination) => dc.defaultReviewers(repo, source, destination),
    createPullRequest: (repo, input) => dc.createPullRequest(repo, input),
    updatePullRequest: (repo, pr, changes) => dc.updatePullRequest(repo, pr, changes),
    approve: (repo, id, on) => dc.approve(repo, id, on),
    requestChanges: (repo, id, on) => dc.requestChanges(repo, id, on),
    decline: (repo, id) => dc.decline(repo, id),
    merge: (repo, id, strategy, closeSourceBranch) => dc.merge(repo, id, strategy, closeSourceBranch),
    comment: (repo, id, text, input) => dc.comment(repo, id, text, input),
    editComment: (repo, pr, comment, text) => dc.editComment(repo, pr, comment, text),
    deleteComment: (repo, pr, comment) => dc.deleteComment(repo, pr, comment),
    reply: (repo, id, parentId, text) => dc.reply(repo, id, parentId, text),
    setTask: (repo, pr, comment, resolved) => dc.setTask(repo, pr, comment, resolved),
    setThreadResolved: (repo, pr, comment, resolved) => dc.setThreadResolved(repo, pr, comment, resolved),
    accountSources: async (dcOrigin = '') => (dcOrigin ? [{
      label: dcOrigin.replace(/^https?:\/\//, ''),
      load: () => dc.dashboard(dcOrigin),
    }] : []),
  };
};

export const createApi = (host: HostClient): Api => {
  let resolved: Promise<Api> | null = null;
  const resolve = (): Promise<Api> => {
    if (resolved) return resolved;
    resolved = (async () => {
      try {
        const response = await serviceRequest(host, { method: 'POST', path: '/panel', body: { action: 'ping' } });
        if (response.status === 200) {
          const parsed = JSON.parse(response.body) as { ok?: boolean };
          if (parsed?.ok === true) return createProviderApi(host);
        }
      } catch {
        // Older service bundles and the static demo host do not expose /panel.
      }
      return createLegacyApi(host);
    })();
    return resolved;
  };
  const dispatch = <K extends keyof Api>(key: K) =>
    (...args: Parameters<Api[K]>): ReturnType<Api[K]> =>
      resolve().then((api) => {
        const method = api[key] as unknown as (...input: Parameters<Api[K]>) => ReturnType<Api[K]>;
        return method(...args);
      }) as ReturnType<Api[K]>;
  return {
    image: dispatch('image'),
    me: dispatch('me'),
    repository: dispatch('repository'),
    mergeStrategies: dispatch('mergeStrategies'),
    mergeCheck: dispatch('mergeCheck'),
    listPullRequests: dispatch('listPullRequests'),
    branchPullRequest: dispatch('branchPullRequest'),
    pullRequestForBranch: dispatch('pullRequestForBranch'),
    pullRequest: dispatch('pullRequest'),
    statuses: dispatch('statuses'),
    builds: dispatch('builds'),
    comments: dispatch('comments'),
    diff: dispatch('diff'),
    members: dispatch('members'),
    searchUsers: dispatch('searchUsers'),
    defaultReviewers: dispatch('defaultReviewers'),
    createPullRequest: dispatch('createPullRequest'),
    updatePullRequest: dispatch('updatePullRequest'),
    approve: dispatch('approve'),
    requestChanges: dispatch('requestChanges'),
    decline: dispatch('decline'),
    merge: dispatch('merge'),
    comment: dispatch('comment'),
    editComment: dispatch('editComment'),
    deleteComment: dispatch('deleteComment'),
    reply: dispatch('reply'),
    setTask: dispatch('setTask'),
    setThreadResolved: dispatch('setThreadResolved'),
    accountSources: dispatch('accountSources'),
  };
};
