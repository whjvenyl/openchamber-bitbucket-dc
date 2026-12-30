import type { HostClient } from '@openchamber/sdk';

import type { Api } from '../api.ts';
import { BitbucketError } from '../core.ts';
import { WORK_STATUS_PATH, serviceJson } from './service-transport.ts';
import { t } from '../../i18n/index.ts';
import type {
  CommitStatus,
  MergeCheck,
  Participant,
  PullRequest,
  Repo,
  User,
} from '../../shared/work-status-types.ts';

const SERVICE_FALLBACK = 'The Bitbucket Data Center service did not answer.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const badAnswer = () => new BitbucketError(t('errBadData'), 502, 'BAD_RESPONSE');

const recordOf = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw badAnswer();
  return value;
};

const parseUser = (value: unknown): User => {
  const raw = recordOf(value);
  const id = typeof raw.id === 'string' ? raw.id : '';
  const display = typeof raw.display_name === 'string' ? raw.display_name : '';
  if (!id && !display) throw badAnswer();
  const nickname = typeof raw.nickname === 'string' && raw.nickname ? raw.nickname : undefined;
  return {
    id: id || display,
    display_name: display || id,
    ...(nickname ? { nickname } : {}),
  };
};

const parseUsers = (value: unknown): User[] => {
  if (!Array.isArray(value)) throw badAnswer();
  return value.flatMap((entry) => {
    try {
      return [parseUser(entry)];
    } catch {
      return [];
    }
  });
};

const parseParticipants = (value: unknown): Participant[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    try {
      const user = parseUser(entry.user);
      const role = entry.role === 'REVIEWER' ? 'REVIEWER' : 'PARTICIPANT';
      const approved = entry.approved === true;
      const state = entry.state === 'approved' || entry.state === 'changes_requested' ? entry.state : null;
      return [{ user, role, approved, state }];
    } catch {
      return [];
    }
  });
};

const parsePullRequest = (value: unknown, repo: Repo): PullRequest => {
  const raw = recordOf(value);
  const id = typeof raw.id === 'number' && Number.isFinite(raw.id) ? raw.id : null;
  if (id === null) throw badAnswer();
  const state = raw.state;
  if (state !== 'OPEN' && state !== 'MERGED' && state !== 'DECLINED' && state !== 'SUPERSEDED') throw badAnswer();
  if (!isRecord(raw.source) || !isRecord(raw.source.branch) || typeof raw.source.branch.name !== 'string') throw badAnswer();
  if (!isRecord(raw.destination) || !isRecord(raw.destination.branch) || typeof raw.destination.branch.name !== 'string') throw badAnswer();
  const author = parseUser(raw.author);
  const sourceCommit = isRecord(raw.source.commit) && typeof raw.source.commit.hash === 'string'
    ? { hash: raw.source.commit.hash }
    : undefined;
  const destinationCommit = isRecord(raw.destination.commit) && typeof raw.destination.commit.hash === 'string'
    ? { hash: raw.destination.commit.hash }
    : undefined;
  const destinationRepo = isRecord(raw.destination.repository) && typeof raw.destination.repository.full_name === 'string'
    ? raw.destination.repository.full_name
    : `${repo.owner}/${repo.slug}`;
  const origin = isRecord(raw.instance) && raw.instance.kind === 'dc' && typeof raw.instance.origin === 'string' && raw.instance.origin
    ? raw.instance.origin
    : repo.instance.origin;
  const href = isRecord(raw.links) && isRecord(raw.links.html) && typeof raw.links.html.href === 'string' && raw.links.html.href
    ? raw.links.html.href
    : `${origin}/projects/${encodeURIComponent(repo.owner)}/repos/${encodeURIComponent(repo.slug)}/pull-requests/${id}`;
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    state,
    draft: raw.draft === true,
    author,
    source: {
      branch: { name: raw.source.branch.name },
      ...(sourceCommit ? { commit: sourceCommit } : {}),
    },
    destination: {
      branch: { name: raw.destination.branch.name },
      ...(destinationCommit ? { commit: destinationCommit } : {}),
      repository: { full_name: destinationRepo },
    },
    reviewers: Array.isArray(raw.reviewers) ? parseUsers(raw.reviewers) : [],
    participants: parseParticipants(raw.participants),
    comment_count: typeof raw.comment_count === 'number' && Number.isFinite(raw.comment_count) ? raw.comment_count : 0,
    task_count: typeof raw.task_count === 'number' && Number.isFinite(raw.task_count) ? raw.task_count : 0,
    created_on: typeof raw.created_on === 'string' ? raw.created_on : '',
    updated_on: typeof raw.updated_on === 'string' ? raw.updated_on : '',
    links: { html: { href } },
    instance: { kind: 'dc', origin },
    ...(typeof raw.version === 'number' && Number.isFinite(raw.version) ? { version: raw.version } : {}),
  };
};

const parseStatuses = (value: unknown): CommitStatus[] => {
  if (!Array.isArray(value)) throw badAnswer();
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const state = entry.state;
    if (state !== 'SUCCESSFUL' && state !== 'FAILED' && state !== 'INPROGRESS' && state !== 'STOPPED') return [];
    const key = typeof entry.key === 'string' ? entry.key : '';
    const name = typeof entry.name === 'string' ? entry.name : key;
    const url = typeof entry.url === 'string' ? entry.url : '';
    const status: CommitStatus = { key, name, state, url };
    if (typeof entry.description === 'string' && entry.description) status.description = entry.description;
    if (typeof entry.dateAdded === 'number' && Number.isFinite(entry.dateAdded)) status.dateAdded = entry.dateAdded;
    return [status];
  });
};

export const createProviderApi = (host: HostClient): Api => {
  const action = <T>(body: Record<string, unknown>) =>
    serviceJson<T>(host, { method: 'POST', path: WORK_STATUS_PATH, body }, SERVICE_FALLBACK);

  const withRepo = <T>(repo: Repo, name: string, payload: Record<string, unknown> = {}) =>
    action<T>({ action: name, repo, ...payload });

  const imageCache = new Map<string, Promise<string>>();
  const loadImage = (url: string): Promise<string> => {
    const cached = imageCache.get(url);
    if (cached) return cached;
    const pending = action<unknown>({ action: 'image', url }).then((value) => {
      const parsed = recordOf(value);
      if (typeof parsed.dataUrl !== 'string' || !parsed.dataUrl.startsWith('data:image/')) throw badAnswer();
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

    me: async (repo) => parseUser(await withRepo<unknown>(repo, 'me')),

    repository: async (repo) => {
      const raw = recordOf(await withRepo<unknown>(repo, 'repository'));
      const fullName = typeof raw.full_name === 'string' && raw.full_name ? raw.full_name : `${repo.owner}/${repo.slug}`;
      const mainbranch = isRecord(raw.mainbranch) && typeof raw.mainbranch.name === 'string' && raw.mainbranch.name
        ? { name: raw.mainbranch.name }
        : undefined;
      return { full_name: fullName, ...(mainbranch ? { mainbranch } : {}) };
    },

    mergeStrategies: async (repo, branch) => {
      const raw = recordOf(await withRepo<unknown>(repo, 'mergeStrategies', { branch }));
      const values = Array.isArray(raw.strategies)
        ? raw.strategies.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
        : [];
      const strategies = [...new Set(values)];
      if (strategies.length === 0) throw badAnswer();
      const fallback = typeof raw.fallback === 'string' && raw.fallback ? raw.fallback : strategies[0]!;
      if (!strategies.includes(fallback)) strategies.unshift(fallback);
      return { strategies, fallback };
    },

    mergeCheck: async (repo, id) => {
      const raw = recordOf(await withRepo<unknown>(repo, 'mergeCheck', { id }));
      const outcome = typeof raw.outcome === 'string' ? raw.outcome : undefined;
      const conflicted = raw.conflicted === true || outcome === 'CONFLICTED';
      const vetoes = Array.isArray(raw.vetoes) ? raw.vetoes.filter(isRecord) : [];
      const blockers = vetoes.map((veto) => ({
        title: typeof veto.summaryMessage === 'string' && veto.summaryMessage ? veto.summaryMessage : t('mergeBlocked'),
        ...(typeof veto.detailedMessage === 'string' && veto.detailedMessage ? { detail: veto.detailedMessage } : {}),
      }));
      if (conflicted) blockers.unshift({ title: t('mergeCheckConflicts') });
      const rawCanMerge = typeof raw.canMerge === 'boolean' ? raw.canMerge : null;
      return {
        canMerge: !conflicted && blockers.length === 0 && rawCanMerge !== false,
        conflicted,
        ...(outcome ? { outcome } : {}),
        blockers,
      } satisfies MergeCheck;
    },

    branchPullRequest: async (repo, branch) => {
      const value = await withRepo<unknown>(repo, 'branchPullRequest', { branch });
      return value === null || value === undefined ? null : parsePullRequest(value, repo);
    },
    pullRequestForBranch: async (repo, branch) => {
      const value = await withRepo<unknown>(repo, 'pullRequestForBranch', { branch });
      return value === null || value === undefined ? null : parsePullRequest(value, repo);
    },

    statuses: async (repo, pr) => pr.source.commit?.hash
      ? parseStatuses(await withRepo<unknown>(repo, 'statuses', { hash: pr.source.commit.hash }))
      : [],
    diff: async (repo, pr) => {
      const value = await withRepo<unknown>(repo, 'diff', { id: pr.id });
      if (typeof value !== 'string') throw badAnswer();
      return value;
    },

    defaultReviewers: async (repo, source, destination) =>
      parseUsers(await withRepo<unknown>(repo, 'defaultReviewers', { source, destination })),

    createPullRequest: async (repo, input) => parsePullRequest(await withRepo<unknown>(repo, 'createPullRequest', { input }), repo),

    updatePullRequest: async (repo, pr, changes) => parsePullRequest(await withRepo<unknown>(repo, 'updatePullRequest', { pr, changes }), repo),

    approve: (repo, id, on) => withRepo<unknown>(repo, 'approve', { id, on }),
    requestChanges: (repo, id, on) => withRepo<unknown>(repo, 'requestChanges', { id, on }),
    decline: (repo, id) => withRepo<unknown>(repo, 'decline', { id }),
    merge: async (repo, id, strategy) => {
      const raw = recordOf(await withRepo<unknown>(repo, 'merge', { id, strategy }));
      return { queued: raw.queued === true };
    },
  };

  return api;
};
