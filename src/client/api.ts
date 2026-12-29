import type { HostClient } from '@openchamber/sdk';
import { createProviderApi } from './provider-api.ts';
import type { BuildReport, Comment, CommentInput, CommitStatus, MergeCheck, MergeStrategy, PullRequest, Repo, User } from './core.ts';

// One API for the self-hosted Data Center server. Every call goes through the
// local service, which owns the panel/Work Status server URL and HTTP access
// token. The panel and Work Status section use the provider-backed /panel
// endpoint; there is no second raw Data Center client in the guest bundle.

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

export const createApi = (host: HostClient): Api => createProviderApi(host);
