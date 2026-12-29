// Normalized models shared by the Work Status guest API and the host service
// backend. Keep this module free of DOM, HostClient and i18n imports.

/** The self-hosted Data Center server a repository lives on. */
export type Instance = { kind: 'dc'; origin: string };

/** `owner` is a Data Center project key. */
export type Repo = { instance: Instance; owner: string; slug: string };

/** `user` in both APIs, with `id` being the Data Center user slug. */
export type User = { id: string; display_name: string; nickname?: string };

export type Participant = {
  user: User;
  role: 'PARTICIPANT' | 'REVIEWER';
  approved: boolean;
  state: 'approved' | 'changes_requested' | null;
};

export type PullRequest = {
  id: number;
  title: string;
  description: string;
  state: 'OPEN' | 'MERGED' | 'DECLINED' | 'SUPERSEDED';
  draft: boolean;
  author: User;
  source: { branch: { name: string }; commit?: { hash: string } };
  destination: { branch: { name: string }; commit?: { hash: string }; repository?: { full_name: string } };
  reviewers: User[];
  participants: Participant[];
  comment_count: number;
  task_count: number;
  created_on: string;
  updated_on: string;
  links: { html: { href: string } };
  instance: Instance;
  /** Data Center needs it on every write. */
  version?: number;
};

export type CommitStatus = {
  key: string;
  name: string;
  state: 'SUCCESSFUL' | 'FAILED' | 'INPROGRESS' | 'STOPPED';
  url: string;
  description?: string;
  dateAdded?: number;
};

/** Data Center strategy id mapped onto display names. */
export type MergeStrategy = string;

/** One reason the server currently refuses the merge. */
export type MergeBlocker = { title: string; detail?: string };

/** The server's answer to "can this merge now?" before the merge is attempted. */
export type MergeCheck = {
  canMerge: boolean;
  conflicted?: boolean;
  outcome?: string;
  blockers: MergeBlocker[];
};
