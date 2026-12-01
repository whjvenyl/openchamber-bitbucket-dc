import type { HostClient } from '@openchamber/sdk';
import type { Repo } from './core.ts';
import type { MessageKey } from './i18n/en.ts';

// Finds the Bitbucket repositories of the open project by reading git's own
// files with the `files` capability: the project itself and its submodules
// (`.git/modules/<name>`). Paths stay inside the project, so a linked
// worktree, whose `.git` file points outside it, is not read.
//
// A self-hosted Data Center remote is recognized only when its host matches
// the server configured in the extension; the rest of the URL is the same
// clone URL Bitbucket has always used.

export type LocalRepo = {
  repo: Repo;
  /** Where it sits in the project: '' for the project itself, else the submodule path. */
  path: string;
  /** Checked-out branch, null on a detached HEAD or when it could not be read. */
  branch: string | null;
};

/** `note` says, as a message key, why nothing was found. */
export type Detection = { repos: LocalRepo[]; note: MessageKey | null };

const REMOTE_URL = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?[:/](?:scm\/)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

const dcHost = (origin: string): string => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/** A Data Center remote on the configured host, such as `ssh://git@host:7999/PROJECT/repo.git`. */
export const parseBitbucketUrl = (url: string, dcOrigin?: string): Repo | null => {
  if (!dcOrigin) return null;
  const match = REMOTE_URL.exec(url.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  if (match[1].toLowerCase() !== dcHost(dcOrigin)) return null;
  const owner = decodeURIComponent(match[2]);
  return {
    instance: { kind: 'dc', origin: dcOrigin },
    owner: owner.startsWith('~') ? owner : owner.toUpperCase(),
    slug: decodeURIComponent(match[3]),
  };
};

const dcOwner = (owner: string) => (owner.startsWith('~') ? owner : owner.toUpperCase());
const cleanSlug = (slug: string) => decodeURIComponent(slug).replace(/\.git$/i, '');

/** A repository typed by hand: `PROJECT/repo` or a full Data Center clone URL. */
export const parseRepoInput = (value: string, dcOrigin?: string): Repo | null => {
  if (!dcOrigin) return null;
  const text = value.trim();
  if (!text) return null;
  if (/^[a-z+]+:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0]?.toLowerCase() === 'scm') parts.shift();
      return repoFromParts(url.hostname.toLowerCase(), parts, dcOrigin);
    } catch {
      return null;
    }
  }
  const parts = text.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length >= 3 && /[.:]/.test(parts[0]!)) {
    const rest = parts.slice(1);
    if (rest[0]?.toLowerCase() === 'scm') rest.shift();
    return repoFromParts(parts[0]!.replace(/:\d+$/, '').toLowerCase(), rest, dcOrigin);
  }
  if (parts.length !== 2) return null;
  const [owner, slug] = parts as [string, string];
  if (!owner || !slug) return null;
  return { instance: { kind: 'dc', origin: dcOrigin }, owner: dcOwner(owner), slug: cleanSlug(slug) };
};

const repoFromParts = (host: string, rawParts: string[], dcOrigin?: string): Repo | null => {
  let parts = rawParts;
  if (dcOrigin && host === dcHost(dcOrigin)) {
    try {
      const base = new URL(dcOrigin).pathname.split('/').filter(Boolean);
      if (base.length > 0 && base.every((segment, index) => parts[index] === segment)) parts = parts.slice(base.length);
    } catch {
      // the settings validator rejects a bad origin before this
    }
  }
  if (parts[0]?.toLowerCase() === 'scm') parts = parts.slice(1);
  if (dcOrigin && host === dcHost(dcOrigin)) {
    if (parts.length !== 2) return null;
    const [owner, slug] = parts as [string, string];
    if (!owner || !slug) return null;
    return { instance: { kind: 'dc', origin: dcOrigin }, owner: dcOwner(owner), slug: cleanSlug(slug) };
  }
  return null;
};

/** What the extension stores for a manually added repository. */
export const repoInput = (repo: Repo) =>
  JSON.stringify({ k: 'dc', o: repo.instance.origin, w: repo.owner, s: repo.slug });

/** Reads a stored repository, or a plain `PROJECT/repo` entry from an older install. */
export const parseStoredRepo = (value: string, dcOrigin?: string): Repo | null => {
  try {
    const data = JSON.parse(value) as { k?: string; o?: string; w?: string; s?: string };
    if (data.k === 'dc' && data.w && data.s) {
      return { instance: { kind: 'dc', origin: data.o ?? dcOrigin ?? '' }, owner: data.w, slug: data.s };
    }
  } catch {
    // older entries are plain text
  }
  return parseRepoInput(value, dcOrigin);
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
