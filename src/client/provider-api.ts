import type { HostClient } from '@openchamber/sdk';

import type { AccountSource, Api, PullRequestCounts, PullRequestList } from './api.ts';
import { BitbucketError } from './core.ts';
import { parseServiceJson, serviceFailure, serviceJson, serviceRequest } from './service-transport.ts';
import { t } from '../ui/i18n/index.ts';
import type {
  BuildReport,
  Comment,
  CommentInput,
  CommitStatus,
  MergeCheck,
  MergeStrategy,
  PullRequest,
  Repo,
  User,
} from '../shared/panel-types.ts';

type RawMergeCheck = {
  canMerge?: boolean;
  conflicted?: boolean;
  outcome?: string;
  vetoes?: { summaryMessage?: string; detailedMessage?: string }[];
};

const SERVICE_FALLBACK = 'The Bitbucket DC service did not answer.';

export const createProviderApi = (host: HostClient): Api => {
  const action = <T>(body: Record<string, unknown>) =>
    serviceJson<T>(host, { method: 'POST', path: '/panel', body }, SERVICE_FALLBACK);

  const withRepo = <T>(repo: Repo, name: string, payload: Record<string, unknown> = {}) =>
    action<T>({ action: name, repo, ...payload });

  const imageCache = new Map<string, Promise<string>>();
  const loadImage = (url: string): Promise<string> => {
    const cached = imageCache.get(url);
    if (cached) return cached;
    const pending = (async () => {
      const response = await serviceRequest(host, { method: 'POST', path: '/image', body: { url } });
      if (response.status !== 200) throw serviceFailure(response, t('errService'));
      const parsed = parseServiceJson<{ dataUrl?: string }>(response, t('errService'));
      if (!parsed.dataUrl) throw new BitbucketError(t('errService'), 0, 'UNREACHABLE');
      return parsed.dataUrl;
    })();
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

    listPullRequests: async (repo, filter, search = '') => {
      const result = await withRepo<{ prs: PullRequest[]; counts: PullRequestCounts }>(repo, 'listPullRequests', { filter, search });
      return result satisfies PullRequestList;
    },

    branchPullRequest: (repo, branch) => withRepo<PullRequest | null>(repo, 'branchPullRequest', { branch }),
    pullRequestForBranch: (repo, branch) => withRepo<PullRequest | null>(repo, 'pullRequestForBranch', { branch }),
    pullRequest: (repo, id) => withRepo<PullRequest>(repo, 'pullRequest', { id }),

    statuses: (repo, pr) => pr.source.commit?.hash
      ? withRepo<CommitStatus[]>(repo, 'statuses', { hash: pr.source.commit.hash })
      : Promise.resolve([]),

    builds: (repo, branch) => withRepo<BuildReport>(repo, 'builds', branch ? { branch } : {}),

    comments: (repo, id) => withRepo<Comment[]>(repo, 'comments', { id }),

    diff: (repo, pr) => withRepo<string>(repo, 'diff', { id: pr.id }),

    members: (repo) => withRepo<User[]>(repo, 'members'),

    searchUsers: (repo, query) => withRepo<User[]>(repo, 'searchUsers', { search: query }),

    defaultReviewers: (repo, source, destination) => withRepo<User[]>(repo, 'defaultReviewers', { source, destination }),

    createPullRequest: (repo, input) => withRepo<PullRequest>(repo, 'createPullRequest', { input }),

    updatePullRequest: (repo, pr, changes) => withRepo<PullRequest>(repo, 'updatePullRequest', { pr, changes }),

    approve: (repo, id, on) => withRepo<unknown>(repo, 'approve', { id, on }),
    requestChanges: (repo, id, on) => withRepo<unknown>(repo, 'requestChanges', { id, on }),
    decline: (repo, id) => withRepo<unknown>(repo, 'decline', { id }),
    merge: (repo, id, strategy, closeSourceBranch) => withRepo<{ queued: boolean }>(repo, 'merge', { id, strategy, closeSourceBranch }),

    comment: (repo, id, text, input: CommentInput = {}) => withRepo<Comment>(repo, 'comment', { id, text, input }),
    editComment: (repo, pr, comment, text) => withRepo<Comment>(repo, 'editComment', { pr, comment, text }),
    deleteComment: (repo, pr, comment) => withRepo<unknown>(repo, 'deleteComment', { pr, comment }),
    reply: (repo, id, parentId, text) => withRepo<Comment>(repo, 'reply', { id, parentId, text }),
    setTask: (repo, pr, comment, resolved) => withRepo<Comment>(repo, 'setTask', { pr, comment, resolved }),
    setThreadResolved: (repo, pr, comment, resolved) => withRepo<Comment>(repo, 'setThreadResolved', { pr, comment, resolved }),

    accountSources: async (dcOrigin = '') => {
      if (!dcOrigin) return [];
      const source: AccountSource = {
        label: dcOrigin.replace(/^https?:\/\//, ''),
        load: () => action<PullRequest[]>({ action: 'dashboard', origin: dcOrigin }),
      };
      return [source];
    },
  };

  return api;
};
