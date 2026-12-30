import type { HostClient } from '@openchamber/sdk';
import { createProviderApi } from './work-status/provider-api.ts';
import type { CommitStatus, MergeCheck, MergeStrategy, PullRequest, Repo, User } from './core.ts';

// One API for the self-hosted Data Center server. Every call goes through the
// local service, which owns the Work Status server URL and HTTP access token.
// Work Status uses the provider-backed /work-status endpoint; there is no
// second raw Data Center client in the guest bundle.

export * from './core.ts';

export type Api = {
  /** Fetch a PR image through the service and return it as a data URL. */
  image: (url: string) => Promise<string>;
  me: (repo: Repo) => Promise<User>;
  repository: (repo: Repo) => Promise<{ full_name: string; mainbranch?: { name: string } }>;
  mergeStrategies: (repo: Repo, branch: string) => Promise<{ strategies: MergeStrategy[]; fallback: MergeStrategy }>;
  mergeCheck: (repo: Repo, id: number) => Promise<MergeCheck>;
  branchPullRequest: (repo: Repo, branch: string) => Promise<PullRequest | null>;
  pullRequestForBranch: (repo: Repo, branch: string) => Promise<PullRequest | null>;
  statuses: (repo: Repo, pr: PullRequest) => Promise<CommitStatus[]>;
  diff: (repo: Repo, pr: PullRequest) => Promise<string>;
  defaultReviewers: (repo: Repo, source?: string, destination?: string) => Promise<User[]>;
  createPullRequest: (
    repo: Repo,
    input: { title: string; description: string; source: string; destination: string; reviewers: string[]; draft: boolean },
  ) => Promise<PullRequest>;
  updatePullRequest: (repo: Repo, pr: PullRequest, changes: { title?: string; description?: string; draft?: boolean; reviewers?: string[] }) => Promise<PullRequest>;
  approve: (repo: Repo, id: number, on: boolean) => Promise<unknown>;
  requestChanges: (repo: Repo, id: number, on: boolean) => Promise<unknown>;
  decline: (repo: Repo, id: number) => Promise<unknown>;
  merge: (repo: Repo, id: number, strategy: MergeStrategy) => Promise<{ queued: boolean }>;
};

export const createApi = (host: HostClient): Api => createProviderApi(host);
