import type { HostClient } from '@openchamber/sdk';
import type { Repo } from './core.ts';
import type { MessageKey } from '../ui/i18n/en.ts';
import {
  parseBitbucketRemote,
  parseBitbucketRepoInput,
  parseStoredBitbucketRepo,
  serializeBitbucketRepo,
} from '../shared/bitbucket-url.ts';

// Finds the Bitbucket repositories of the open project by reading git's own
// files with the `files` capability: the project itself and its submodules
// (`.git/modules/<name>`). Paths stay inside the project, so a linked
// worktree, whose `.git` file points outside it, is not read.
//
// A self-hosted Data Center remote is recognized only when its host matches
// the server configured in the extension; the rest of the URL is the same
// clone URL Bitbucket has always used. URL parsing itself lives in
// src/shared/bitbucket-url.ts so the host service can use the same rules.

export type LocalRepo = {
  repo: Repo;
  /** Where it sits in the project: '' for the project itself, else the submodule path. */
  path: string;
  /** Checked-out branch, null on a detached HEAD or when it could not be read. */
  branch: string | null;
};

/** `note` says, as a message key, why nothing was found. */
export type Detection = { repos: LocalRepo[]; note: MessageKey | null };

const withOrigin = (target: { owner: string; slug: string }, origin: string): Repo => ({
  instance: { kind: 'dc', origin },
  owner: target.owner,
  slug: target.slug,
});

/** A Data Center remote on the configured host, such as `ssh://git@host:7999/PROJECT/repo.git`. */
export const parseBitbucketUrl = (url: string, dcOrigin?: string): Repo | null => {
  if (!dcOrigin) return null;
  const target = parseBitbucketRemote(url, dcOrigin);
  return target ? withOrigin(target, dcOrigin) : null;
};

/** A repository typed by hand: `PROJECT/repo` or a full Data Center clone URL. */
export const parseRepoInput = (value: string, dcOrigin?: string): Repo | null => {
  if (!dcOrigin) return null;
  const target = parseBitbucketRepoInput(value, dcOrigin);
  return target ? withOrigin(target, dcOrigin) : null;
};

/** What the extension stores for a manually added repository. */
export const repoInput = (repo: Repo) => serializeBitbucketRepo({ origin: repo.instance.origin, owner: repo.owner, slug: repo.slug });

/** Reads a stored repository, or a plain `PROJECT/repo` entry from an older install. */
export const parseStoredRepo = (value: string, dcOrigin?: string): Repo | null => {
  const stored = parseStoredBitbucketRepo(value, dcOrigin);
  if (!stored) return null;
  return withOrigin(stored, stored.origin ?? dcOrigin ?? '');
};

/** The url of `[remote "origin"]`, or of the first remote when there is no origin. */
export const originUrl = (config: string): string | null => {
  let section = '';
  const remotes = new Map<string, string>();
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header?.[1]) {
      section = header[1];
      continue;
    }
    const remote = /^remote\s+"(.+)"$/.exec(section);
    const value = /^url\s*=\s*(.+)$/.exec(line);
    if (remote?.[1] && value?.[1] && !remotes.has(remote[1])) remotes.set(remote[1], value[1]);
  }
  return remotes.get('origin') ?? remotes.values().next().value ?? null;
};

export const branchOf = (head: string): string | null => /^ref:\s*refs\/heads\/(.+)$/.exec(head.trim())?.[1] ?? null;

/** Submodule name → path from `.gitmodules`. */
const submodulePaths = (gitmodules: string) => {
  const paths = new Map<string, string>();
  let name: string | null = null;
  for (const raw of gitmodules.split('\n')) {
    const line = raw.trim();
    const header = /^\[submodule\s+"(.+)"\]$/.exec(line);
    if (header?.[1]) {
      name = header[1];
      continue;
    }
    const value = /^path\s*=\s*(.+)$/.exec(line);
    if (name && value?.[1]) paths.set(name, value[1]);
  }
  return paths;
};

/** A host that looks like Bitbucket Data Center, so the settings hint makes sense. */
const looksLikeDataCenter = (url: string) => /\/scm\//i.test(url) || /:7999[:/]/.test(url) || /bitbucket/i.test(url);

export const detectRepos = async (host: HostClient, dcOrigin?: string): Promise<Detection> => {
  const read = (path: string) => host.readFile(path).then((file) => file.content, () => null);

  const dotGit = await host.stat('.git').catch(() => null);
  if (!dotGit || dotGit.kind === 'missing') return { repos: [], note: 'noGit' };
  if (dotGit.kind !== 'directory') {
    return { repos: [], note: 'linkedWorktree' };
  }

  const repos: LocalRepo[] = [];
  let sawDataCenter = false;
  const rootConfig = await read('.git/config');
  const rootUrl = rootConfig ? originUrl(rootConfig) : null;
  const rootRepo = rootUrl ? parseBitbucketUrl(rootUrl, dcOrigin) : null;
  if (!rootRepo && rootUrl && looksLikeDataCenter(rootUrl)) sawDataCenter = true;
  if (rootRepo) {
    const head = await read('.git/HEAD');
    repos.push({ repo: rootRepo, path: '', branch: head ? branchOf(head) : null });
  }

  const modules = await host.listDir('.git/modules').then((list) => list.entries, () => []);
  if (modules.length > 0) {
    const gitmodules = await read('.gitmodules');
    const paths = gitmodules ? submodulePaths(gitmodules) : new Map<string, string>();
    const found = await Promise.all(
      modules
        .filter((entry) => entry.kind === 'directory')
        .map(async (entry): Promise<LocalRepo | null> => {
          const config = await read(`.git/modules/${entry.name}/config`);
          const url = config ? originUrl(config) : null;
          if (!url) return null;
          const repo = parseBitbucketUrl(url, dcOrigin);
          if (!repo) {
            if (looksLikeDataCenter(url)) sawDataCenter = true;
            return null;
          }
          const head = await read(`.git/modules/${entry.name}/HEAD`);
          return { repo, path: paths.get(entry.name) ?? entry.name, branch: head ? branchOf(head) : null };
        }),
    );
    for (const repo of found) if (repo) repos.push(repo);
  }

  if (repos.length === 0) {
    return { repos, note: !dcOrigin && sawDataCenter ? 'noDcServer' : 'noBitbucketRemote' };
  }
  return { repos, note: null };
};

const DEFAULT_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk']);

/** Long-lived branches that pull requests go into, not out of. */
export const isDefaultBranch = (branch: string) => DEFAULT_BRANCHES.has(branch);

/** The repository to show first: one with work on a feature branch, else the project itself. */
export const preferredRepo = (repos: LocalRepo[]): LocalRepo | null =>
  repos.find((local) => local.branch && !DEFAULT_BRANCHES.has(local.branch)) ?? repos[0] ?? null;

/** Storage key for the repository the user picked in a project; keys are capped at 128 characters. */
export const pickKey = (directory: string) => {
  let hash = 5381;
  for (let index = 0; index < directory.length; index += 1) hash = ((hash << 5) + hash + directory.charCodeAt(index)) | 0;
  return `repo:${(hash >>> 0).toString(36)}:${directory.slice(-80)}`;
};

/** Id of a project repository, shared by the section and the panel: its path in the project. */
export const localId = (local: LocalRepo) => (local.path || '.').slice(0, 80);

export const localLabel = (local: LocalRepo) =>
  `${local.path || local.repo.slug}${local.branch ? ` · ${local.branch}` : ''}`;
