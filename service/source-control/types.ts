import type { SourceControlJson, SourceControlJsonObject, SourceControlProviderSession } from '@openchamber/sdk';

// Raw Bitbucket Data Center DTOs. Keep these at the edge: handlers map them to
// the neutral provider shapes below before answering OpenChamber.

export type Identity = { provider: string; instance: string };
export type DcUser = { id?: number; name?: string; slug?: string; displayName?: string; emailAddress?: string; active?: boolean; type?: string };
export type DcProject = { id?: number; key: string; name?: string };
export type DcRepository = { id: number; slug: string; name?: string; project?: DcProject };
export type DcRef = { displayId: string; latestCommit?: string; repository?: DcRepository };
export type DcParticipant = { user?: DcUser; role?: string; approved?: boolean; status?: string };
export type DcPullRequest = {
  id: number;
  version?: number;
  title: string;
  description?: string;
  state: 'OPEN' | 'MERGED' | 'DECLINED' | 'SUPERSEDED' | string;
  draft?: boolean;
  createdDate?: number;
  updatedDate?: number;
  author?: DcParticipant;
  reviewers?: DcParticipant[];
  participants?: DcParticipant[];
  fromRef: DcRef;
  toRef: DcRef;
};
export type DcPage<T> = { values?: T[]; isLastPage?: boolean; nextPageStart?: number };
export type DcAppProperties = { version?: string; displayName?: string };
export type DcMergeCheck = { canMerge?: boolean; conflicted?: boolean; outcome?: string };
export type DcComment = {
  id?: number;
  version?: number;
  text?: string;
  author?: DcUser;
  createdDate?: number;
  updatedDate?: number;
  state?: string;
  threadResolved?: boolean;
  anchor?: { path?: string; line?: number; lineType?: string; fileType?: string; orphaned?: boolean };
  comments?: DcComment[];
};
export type DcActivity = { id?: number; action?: string; createdDate?: number; user?: DcUser; comment?: DcComment };
export type DcCommit = { id?: string; displayId?: string; message?: string; author?: DcUser; authorTimestamp?: number };
export type DcStatus = { key?: string; name?: string; state?: string; url?: string; description?: string; dateAdded?: number };
export type ReviewerState = 'pending' | 'approved' | 'changes_requested' | 'commented' | 'dismissed';

// Neutral DTOs returned to OpenChamber.

export type Project = Identity & {
  id: string;
  owner: string;
  name: string;
  url: string;
  cloneUrl?: string;
  defaultBranch?: string;
  remoteName?: string | null;
};
export type User = Identity & { id: string; username: string; name?: string; email?: string };
export type ChangeRequest = Identity & {
  id: string;
  number: number;
  project: Project;
  title: string;
  body?: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  base: string;
  head: string;
  headSha?: string;
  author: User | null;
  labels: [];
  mergeable?: boolean | null;
  mergeableState?: string | null;
  createdAt?: string;
  updatedAt?: string;
};
export type MappedFile = {
  path: string;
  status: 'added' | 'removed' | 'renamed' | 'modified';
  additions?: number;
  deletions?: number;
  changes?: number;
  patch?: string;
};
export type MappedComment = Identity & {
  id: string;
  url: string;
  body: string;
  author: User | null;
  createdAt?: string;
  updatedAt?: string;
  canUpdate: boolean;
  canDelete: boolean;
  thread?: {
    id: string;
    resolved: boolean;
    resolvable: boolean;
    first: boolean;
    outdated?: boolean;
    canReply?: boolean;
    canResolve?: boolean;
  };
};
export type MappedReviewComment = MappedComment & { path: string; line: number | null; position: number | null };
export type MappedReview = {
  id: string;
  state: ReviewerState;
  author: { login: string } | null;
  submittedAt: string | null;
};
export type MappedReviewerState = { user: User; state: ReviewerState };
export type MappedVerdict = {
  state: 'approved' | 'changes_requested';
  author?: User;
  createdAt: string | null;
  url: string;
};
export type MappedCI = {
  summary: {
    state: 'success' | 'failure' | 'pending' | 'unknown';
    total: number;
    success: number;
    failure: number;
    pending: number;
    inProgress?: number;
    startedAt?: string;
  };
  runs?: SourceControlJsonObject[];
};

export type Call = {
  session: SourceControlProviderSession;
  identity: Identity;
  /** Wall-clock deadline for the whole provider method, in epoch milliseconds. */
  deadline?: number;
};
export type Input = SourceControlJsonObject;
export type Handler = (call: Call, input: Input) => Promise<SourceControlJson>;

// Provider-managed coordinates for mutations, kept inside the service.
export type ProviderTarget = { owner: string; name: string; number?: number; headOwner?: string; headName?: string };
