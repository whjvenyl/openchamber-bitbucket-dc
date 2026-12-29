import type { SourceControlJsonObject } from '@openchamber/sdk';

import type {
  Call,
  ChangeRequest,
  DcActivity,
  DcComment,
  DcCommit,
  DcPullRequest,
  DcRepository,
  DcStatus,
  DcUser,
  MappedCI,
  MappedComment,
  MappedReview,
  MappedReviewComment,
  MappedReviewerState,
  MappedVerdict,
  Project,
  ReviewerState,
  User,
} from './types.ts';
import { httpUrl, isoTime, normalizeOwner, webPath } from './util.ts';

export const compact = (project: Project) => ({ id: project.id, owner: project.owner, name: project.name });

const IMAGE_SIZE_ATTRIBUTE = /(!\[[^\]]*\]\([^)\n]*\))\{(?=[^}\n]*(?:height|width)=\d+)[^}\n]*\}/g;

/** Bitbucket appends `{height=20}`/`{width=...}` to Markdown images; native renderers show it literally. */
export const normalizeBitbucketMarkdown = (value: string) => value.replace(IMAGE_SIZE_ATTRIBUTE, '$1');

export const mapProject = (call: Call, raw: DcRepository, remoteName?: string, ownerHint?: string): Project => {
  const owner = normalizeOwner(raw.project?.key ?? ownerHint ?? '');
  const name = raw.slug;
  const project: Project = {
    ...call.identity,
    id: String(raw.id),
    owner,
    name,
    url: `${call.session.instance}${webPath(owner, name)}`,
    cloneUrl: `${call.session.instance}/scm/${encodeURIComponent(owner)}/${encodeURIComponent(name)}.git`,
  };
  if (remoteName !== undefined) project.remoteName = remoteName;
  return project;
};

export const mapUser = (call: Call, raw: DcUser | undefined): User | null => {
  if (!raw) return null;
  const login = raw.name ?? raw.slug ?? String(raw.id ?? '');
  const displayName = raw.displayName?.trim() || login;
  const user: User = {
    ...call.identity,
    id: login,
    username: displayName,
  };
  if (raw.displayName) user.name = raw.displayName;
  if (raw.emailAddress) user.email = raw.emailAddress;
  return user;
};

export const mapPull = (call: Call, raw: DcPullRequest, project: Project): ChangeRequest => {
  const state: ChangeRequest['state'] = raw.state === 'OPEN' ? 'open' : raw.state === 'MERGED' ? 'merged' : 'closed';
  const createdAt = raw.createdDate ? new Date(raw.createdDate).toISOString() : undefined;
  const updatedAt = raw.updatedDate ? new Date(raw.updatedDate).toISOString() : undefined;
  const request: ChangeRequest = {
    ...call.identity,
    id: `${project.id}#${raw.id}`,
    number: raw.id,
    project,
    title: raw.title,
    url: `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${raw.id}`,
    state,
    draft: raw.draft === true,
    base: raw.toRef.displayId,
    head: raw.fromRef.displayId,
    author: mapUser(call, raw.author?.user),
    labels: [],
  };
  if (raw.description !== undefined) request.body = normalizeBitbucketMarkdown(raw.description);
  if (raw.fromRef.latestCommit) request.headSha = raw.fromRef.latestCommit;
  if (createdAt) request.createdAt = createdAt;
  if (updatedAt) request.updatedAt = updatedAt;
  return request;
};

export const mapComment = (call: Call, raw: DcComment, pullUrl: string): MappedComment | null => {
  if (raw.id === undefined) return null;
  const sessionLogin = call.session.user?.login ?? '';
  const authorLogin = raw.author?.name ?? raw.author?.slug ?? '';
  const mine = Boolean(sessionLogin && authorLogin && sessionLogin === authorLogin);
  const comment: MappedComment = {
    ...call.identity,
    id: String(raw.id),
    url: `${pullUrl}#comment-${raw.id}`,
    body: normalizeBitbucketMarkdown(raw.text ?? ''),
    author: mapUser(call, raw.author),
    canUpdate: mine,
    canDelete: mine,
  };
  const createdAt = isoTime(raw.createdDate);
  const updatedAt = isoTime(raw.updatedDate);
  if (createdAt) comment.createdAt = createdAt;
  if (updatedAt) comment.updatedAt = updatedAt;
  return comment;
};

export const mapPullComments = (call: Call, activities: DcActivity[], pullUrl: string) => {
  const issueComments: MappedComment[] = [];
  const reviewComments: MappedReviewComment[] = [];
  const seen = new Set<number>();
  type ThreadInfo = { id: string; resolved: boolean };
  const push = (raw: DcComment, inherited?: DcComment['anchor'], inheritedThread?: ThreadInfo): void => {
    if (raw.state === 'DELETED') return;
    if (raw.id !== undefined) {
      if (seen.has(raw.id)) return;
      seen.add(raw.id);
    }
    const anchor = raw.anchor?.path ? raw.anchor : inherited;
    const threadInfo = inheritedThread ?? (raw.id !== undefined
      ? { id: String(raw.id), resolved: raw.threadResolved === true || raw.state === 'RESOLVED' }
      : undefined);
    const mapped = mapComment(call, raw, pullUrl);
    if (mapped) {
      const comment: MappedComment = threadInfo
        ? {
            ...mapped,
            thread: {
              id: threadInfo.id,
              resolved: threadInfo.resolved,
              resolvable: true,
              first: inheritedThread === undefined,
              ...(anchor?.path && anchor.orphaned ? { outdated: true } : {}),
            },
          }
        : mapped;
      if (anchor?.path) {
        reviewComments.push({ ...comment, path: anchor.path, line: anchor.line ?? null, position: null });
      } else {
        issueComments.push(comment);
      }
    }
    for (const reply of raw.comments ?? []) push(reply, anchor, threadInfo);
  };
  for (const activity of activities) {
    if (activity.action === 'COMMENTED' && activity.comment) push(activity.comment);
  }
  return { issueComments, reviewComments };
};

export const mapReviewThreads = (call: Call, activities: DcActivity[], pullUrl: string) => {
  const threads: SourceControlJsonObject[] = [];
  let truncated = false;
  for (const activity of activities) {
    if (activity.action !== 'COMMENTED' || !activity.comment) continue;
    const root = activity.comment;
    if (root.state === 'DELETED' || root.id === undefined || !root.anchor?.path) continue;
    if (threads.length >= 1_000) {
      truncated = true;
      break;
    }
    const comments: SourceControlJsonObject[] = [];
    const visit = (raw: DcComment): void => {
      if (raw.state === 'DELETED' || comments.length >= 1_000) {
        if (raw.state !== 'DELETED' && comments.length >= 1_000) truncated = true;
        return;
      }
      const mapped = mapComment(call, raw, pullUrl);
      if (mapped) {
        const author = mapped.author?.username ? { login: mapped.author.username } : null;
        comments.push({
          id: mapped.id,
          body: mapped.body,
          createdAt: mapped.createdAt ?? '',
          url: mapped.url,
          author,
        });
      }
      for (const reply of raw.comments ?? []) visit(reply);
    };
    visit(root);
    if (comments.length === 0) continue;
    const anchor = root.anchor;
    if (!anchor?.path) continue;
    const side: 'old' | 'new' = anchor.fileType === 'FROM' || anchor.lineType === 'REMOVED' ? 'old' : 'new';
    const resolved = root.threadResolved === true || root.state === 'RESOLVED';
    threads.push({
      id: String(root.id),
      path: anchor.path,
      side,
      line: anchor.line ?? null,
      startLine: null,
      resolved,
      ...(anchor.orphaned ? { outdated: true } : {}),
      canReply: true,
      canResolve: true,
      comments,
    });
  }
  return { threads, truncated };
};

export const mapCommits = (project: Pick<Project, 'url'>, rawCommits: DcCommit[]) =>
  rawCommits.flatMap((raw) => {
    if (!raw.id) return [];
    const headline = (raw.message ?? raw.displayId ?? raw.id).split(/\r?\n/)[0]?.trim() ?? '';
    return [
      {
        sha: raw.id,
        headline,
        authorName: raw.author?.displayName ?? raw.author?.name ?? null,
        committedAt: isoTime(raw.authorTimestamp) ?? null,
        url: httpUrl(`${project.url}/commits/${encodeURIComponent(raw.id)}`) ?? null,
      },
    ];
  });

const statusKind = (state?: string): 'success' | 'failure' | 'pending' => {
  const value = (state ?? '').toUpperCase();
  if (value === 'SUCCESSFUL') return 'success';
  if (value === 'FAILED' || value === 'ERROR' || value === 'STOPPED' || value === 'CANCELLED') return 'failure';
  return 'pending';
};

export const mapCI = (call: Call, statuses: DcStatus[], includeRuns: boolean): MappedCI | null => {
  if (statuses.length === 0) return null;
  let success = 0;
  let failure = 0;
  let pending = 0;
  let inProgress = 0;
  let startedAt: string | undefined;
  for (const status of statuses) {
    const kind = statusKind(status.state);
    if (kind === 'success') success += 1;
    else if (kind === 'failure') failure += 1;
    else pending += 1;
    if ((status.state ?? '').toUpperCase() === 'INPROGRESS') inProgress += 1;
    const added = isoTime(status.dateAdded);
    if (added && (!startedAt || added < startedAt)) startedAt = added;
  }
  const state: MappedCI['summary']['state'] = failure > 0 ? 'failure' : pending > 0 ? 'pending' : success === statuses.length ? 'success' : 'unknown';
  const summary: MappedCI['summary'] = { state, total: statuses.length, success, failure, pending };
  if (inProgress > 0) summary.inProgress = inProgress;
  if (startedAt) summary.startedAt = startedAt;
  const ci: MappedCI = { summary };
  if (includeRuns) {
    ci.runs = statuses.map((status, index) => {
      const rawState = (status.state ?? '').toUpperCase();
      const running = rawState === 'INPROGRESS';
      const queued = rawState === 'PENDING' || rawState === 'QUEUED';
      const failed = rawState === 'FAILED' || rawState === 'ERROR';
      const cancelled = rawState === 'STOPPED' || rawState === 'CANCELLED';
      const added = isoTime(status.dateAdded);
      const conclusion = running || queued ? null : failed ? 'failure' : cancelled ? 'cancelled' : rawState === 'SUCCESSFUL' ? 'success' : 'neutral';
      const run: SourceControlJsonObject = {
        ...call.identity,
        id: `${status.key ?? status.name ?? 'build'}-${index}`,
        name: status.name?.trim() || status.key?.trim() || 'Bitbucket build',
        status: running ? 'in_progress' : queued ? 'queued' : 'completed',
        conclusion,
      };
      if (added) {
        run.startedAt = added;
        if (!running && !queued) run.completedAt = added;
      }
      const detailsUrl = httpUrl(status.url);
      if (detailsUrl) run.detailsUrl = detailsUrl;
      const description = status.description?.trim();
      if (description) run.output = { summary: description };
      return run;
    });
  }
  return ci;
};

const reviewStateOf = (status?: string, role?: string): ReviewerState | null => {
  const value = (status ?? '').toUpperCase();
  if (value === 'APPROVED') return 'approved';
  if (value === 'NEEDS_WORK') return 'changes_requested';
  if (value === 'UNAPPROVED') return role === 'PARTICIPANT' ? null : 'pending';
  return role === 'REVIEWER' ? 'pending' : null;
};

export const mapReviewData = (call: Call, raw: DcPullRequest, activities: DcActivity[], pullUrl: string) => {
  const author = mapUser(call, raw.author?.user);
  const authorKey = author?.id ?? '';
  const commented = new Set<string>();
  for (const activity of activities) {
    if (activity.action !== 'COMMENTED') continue;
    const commentAuthor = mapUser(call, activity.comment?.author ?? activity.user);
    if (commentAuthor?.id) commented.add(commentAuthor.id);
  }
  const reviewers: User[] = [];
  const reviewerSeen = new Set<string>();
  const states = new Map<string, MappedReviewerState>();
  const addState = (user: User, state: ReviewerState) => {
    const key = user.id || user.username;
    if (!key || states.has(key)) return;
    states.set(key, { user, state });
  };
  for (const entry of raw.reviewers ?? []) {
    const user = mapUser(call, entry.user);
    if (!user || !user.id || !user.username) continue;
    if (!reviewerSeen.has(user.id)) {
      reviewerSeen.add(user.id);
      reviewers.push(user);
    }
    addState(user, reviewStateOf(entry.status, entry.role ?? 'REVIEWER') ?? 'pending');
  }
  for (const entry of raw.participants ?? []) {
    const user = mapUser(call, entry.user);
    if (!user || !user.id || !user.username || user.id === authorKey) continue;
    const explicit = reviewStateOf(entry.status, entry.role ?? 'PARTICIPANT');
    const state = explicit ?? (commented.has(user.id) ? 'commented' : null);
    if (state) addState(user, state);
  }
  const reviews: MappedReview[] = [];
  const verdicts: MappedVerdict[] = [];
  const reviewActivityAuthors = new Set<string>();
  for (const activity of activities) {
    if (activity.action !== 'APPROVED' && activity.action !== 'NEEDS_WORK') continue;
    const reviewer = mapUser(call, activity.user);
    if (!reviewer || !reviewer.username) continue;
    const state: MappedReview['state'] = activity.action === 'APPROVED' ? 'approved' : 'changes_requested';
    const submittedAt = isoTime(activity.createdDate) ?? null;
    reviews.push({
      id: `review-${activity.id ?? `${reviewer.id}-${state}`}`,
      state,
      author: { login: reviewer.username },
      submittedAt,
    });
    reviewActivityAuthors.add(reviewer.username);
    verdicts.push({
      state,
      author: reviewer,
      createdAt: submittedAt,
      url: `${pullUrl}#activity-${activity.id ?? ''}`,
    });
  }
  for (const entry of states.values()) {
    if ((entry.state !== 'approved' && entry.state !== 'changes_requested') || reviewActivityAuthors.has(entry.user.username)) continue;
    reviews.push({
      id: `review-${entry.user.id}-${entry.state}`,
      state: entry.state,
      author: { login: entry.user.username },
      submittedAt: null,
    });
  }
  reviews.sort((left, right) => (right.submittedAt ?? '').localeCompare(left.submittedAt ?? ''));
  return { reviewers, reviewerStates: [...states.values()], reviews, verdicts };
};
