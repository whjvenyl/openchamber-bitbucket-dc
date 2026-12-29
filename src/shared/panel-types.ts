// Normalized models shared by the panel/status guest API and the host service
// panel backend. Keep this module free of DOM, HostClient and i18n imports.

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
  close_source_branch: boolean;
  created_on: string;
  updated_on: string;
  links: { html: { href: string } };
  instance: Instance;
  /** Data Center needs it on every write. */
  version?: number;
};

/** Where a new line comment hangs: the file and the line on one side of the diff. */
export type CommentAnchor = {
  path: string;
  line: number;
  lineType: 'ADDED' | 'REMOVED' | 'CONTEXT';
  fileType: 'TO' | 'FROM';
};

/** A general or inline comment; a task when `task` is set. */
export type CommentInput = { task?: boolean; anchor?: CommentAnchor };

export type Comment = {
  id: number;
  content: { raw: string };
  user: User;
  created_on: string;
  deleted: boolean;
  inline?: unknown;
  parent?: { id: number };
  /** Both servers: where a line comment sits. */
  anchor?: { path: string; line?: number; lineType?: string; fileType?: string; orphaned?: boolean };
  /** Data Center: BLOCKER comments are tasks. */
  task?: boolean;
  taskState?: 'OPEN' | 'RESOLVED';
  threadResolved?: boolean;
  /** Data Center needs the comment version to change its state. */
  version?: number;
  canTransition?: boolean;
};

export type CommitStatus = {
  key: string;
  name: string;
  state: 'SUCCESSFUL' | 'FAILED' | 'INPROGRESS' | 'STOPPED';
  url: string;
  description?: string;
  dateAdded?: number;
};

export type BuildState = 'passed' | 'failed' | 'running' | 'stopped' | 'pending';

export type Build = {
  id: string;
  name: string;
  state: BuildState;
  url?: string;
  branch?: string;
  commit?: string;
  commitMessage?: string;
  created?: string;
  duration?: number;
  trigger?: string;
  buildNumber?: number;
};

/** Data Center lists commit statuses for recent commits. */
export type BuildReport = { kind: 'pipelines' | 'statuses'; branch?: string; builds: Build[] };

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
