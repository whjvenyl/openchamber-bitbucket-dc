import type { HostClient } from '@openchamber/sdk';
import { createApi, describeError, type Api, type PullRequest, type Repo } from './api.ts';
import { readServerConfig } from './work-status/server-config.ts';
import { detectRepos, preferredRepo } from './repo.ts';
import { t } from '../i18n/index.ts';

// Shared lookup for lightweight background actions and slash commands: find
// the pull request of the session's branch without mounting a frame UI.

export type BranchPull = {
  repo: Repo;
  pr: PullRequest;
  branch: string;
  /** Project path of the repository: '' for the root, else a submodule path. */
  localPath: string;
  api: Api;
};

export const pullForDirectory = async (host: HostClient, directory: string | null, branchArg = ''): Promise<BranchPull> => {
  let config: Awaited<ReturnType<typeof readServerConfig>>;
  try {
    config = await readServerConfig(host);
  } catch (error) {
    throw new Error(describeError(error));
  }
  if (!config.server || !config.hasToken) throw new Error(t('connectBody'));
  if (!directory) throw new Error(t('openProject'));

  const detection = await detectRepos(host, config.server);
  if (detection.repos.length === 0) throw new Error(t(detection.note ?? 'noRepo'));
  const wanted = branchArg.trim();
  const local = (wanted ? detection.repos.find((entry) => entry.branch === wanted) : undefined)
    ?? detection.repos.find((entry) => entry.path === '')
    ?? preferredRepo(detection.repos)
    ?? detection.repos[0]!;
  const branch = wanted || local.branch;
  if (!branch) throw new Error(t('detached'));

  const api = createApi(host);
  const pr = await api.pullRequestForBranch(local.repo, branch);
  if (!pr) throw new Error(t('noPr', { branch }));
  return { repo: local.repo, pr, branch, localPath: local.path, api };
};
