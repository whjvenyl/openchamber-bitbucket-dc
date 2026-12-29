import type { HostClient } from '@openchamber/sdk';

import type { Api } from './api.ts';
import { BitbucketError } from './core.ts';
import { WORK_STATUS_PATH, serviceJson } from './service-transport.ts';
import { t } from '../ui/i18n/index.ts';
import type {
  CommitStatus,
  MergeCheck,
  MergeStrategy,
  PullRequest,
  Repo,
  User,
} from '../shared/work-status-types.ts';

type RawMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};

const SERVICE_FALLBACK = 'The Bitbucket Data Center service did not answer.';

export const createProviderApi = (host: HostClient): Api => {
  const action = <T>(body: Record<string, unknown>) =>
    serviceJson<T>(host, { method: 'POST', path: WORK_STATUS_PATH, body }, SERVICE_FALLBACK);

  const withRepo = <T>(repo: Repo, name: string, payload: Record<string, unknown> = {}) =>
    action<T>({ action: name, repo, ...payload });

  const imageCache = new Map<string, Promise<string>>();
  const loadImage = (url: string): Promise<string> => {
    const cached = imageCache.get(url);
    if (cached) return cached;
    const pending = action<{ dataUrl?: string }>({ action: 'image', url }).then((parsed) => {
      if (!parsed.dataUrl) throw new BitbucketError(t('errService'), 0, 'UNREACHABLE');
      return parsed.dataUrl;
    });
    imageCache.set(url, pending);
    void pending.catch(() => imageCache.delete(url));
    if (imageCache.size > 32) {
      const oldest = imageCache.keys().next().value;
      if (oldest !== undefined && oldest !== url) imageCache.delete(oldest);
    }
    return pending;
  };

  const api: Api = {
    image: loadImage,

    me: (repo) => withRepo<User>(repo, 'me'),

    repository: (repo) => withRepo<{ full_name: string; mainbranch?: { name: string } }>(repo, 'repository'),

    mergeStrategies: (repo, branch) => withRepo<{ strategies: MergeStrategy[]; fallback: MergeStrategy }>(repo, 'mergeStrategies', { branch }),

    mergeCheck: async (repo, id) => {
      const raw = await withRepo<RawMergeCheck>(repo, 'mergeCheck', { id });
      const conflicted = raw.conflicted === true || raw.outcome === 'CONFLICTED';
      const blockers = (raw.vetoes ?? []).map((veto) => ({
        title: veto.summaryMessage || t('mergeBlocked'),
        ...(veto.detailedMessage ? { detail: veto.detailedMessage } : {}),
      }));
      if (conflicted) blockers.unshift({ title: t('mergeCheckConflicts') });
      return {
        canMerge: raw.canMerge ?? blockers.length === 0,
        conflicted,
        ...(raw.outcome ? { outcome: raw.outcome } : {}),
        blockers,
      } satisfies MergeCheck;
    },

    branchPullRequest: (repo, branch) => withRepo<PullRequest | null>(repo, 'branchPullRequest', { branch }),
    pullRequestForBranch: (repo, branch) => withRepo<PullRequest | null>(repo, 'pullRequestForBranch', { branch }),

    statuses: (repo, pr) => pr.source.commit?.hash
      ? withRepo<CommitStatus[]>(repo, 'statuses', { hash: pr.source.commit.hash })
      : Promise.resolve([]),

    diff: (repo, pr) => withRepo<string>(repo, 'diff', { id: pr.id }),

    defaultReviewers: (repo, source, destination) => withRepo<User[]>(repo, 'defaultReviewers', { source, destination }),

    createPullRequest: (repo, input) => withRepo<PullRequest>(repo, 'createPullRequest', { input }),

    updatePullRequest: (repo, pr, changes) => withRepo<PullRequest>(repo, 'updatePullRequest', { pr, changes }),

    approve: (repo, id, on) => withRepo<unknown>(repo, 'approve', { id, on }),
    requestChanges: (repo, id, on) => withRepo<unknown>(repo, 'requestChanges', { id, on }),
    decline: (repo, id) => withRepo<unknown>(repo, 'decline', { id }),
    merge: (repo, id, strategy) => withRepo<{ queued: boolean }>(repo, 'merge', { id, strategy }),
  };

  return api;
};
