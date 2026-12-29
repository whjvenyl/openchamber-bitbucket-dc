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
import { httpUrl, isRecord, isoTime, normalizeOwner, recordsOf, webPath } from './util.ts';

export const compact = (project: Project) => ({ id: project.id, owner: project.owner, name: project.name });

const IMAGE_SIZE_ATTRIBUTE = /(!\[[^\]]*\]\([^)\n]*\))\{(?=[^}\n]*(?:height|width)=\d+)[^}\n]*\}/g;

/** Bitbucket appends `{height=20}`/`{width=...}` to Markdown images; native renderers show it literally. */
export const normalizeBitbucketMarkdown = (value: string) => value.replace(IMAGE_SIZE_ATTRIBUTE, '$1');

export const mapProject = (call: Call, raw: DcRepository, remoteName?: string, ownerHint?: string): Project => {
  const repo = isRecord(raw) ? raw as DcRepository : {} as DcRepository;
  const project = isRecord(repo.project) ? repo.project : undefined;
  const owner = normalizeOwner(typeof project?.key === 'string' ? project.key : ownerHint ?? '');
  const name = typeof repo.slug === 'string' ? repo.slug : '';
  const result: Project = {
    ...call.identity,
    id: repo.id !== undefined ? String(repo.id) : '',
    owner,
    name,
    url: `${call.session.instance}${webPath(owner, name)}`,
    cloneUrl: `${call.session.instance}/scm/${encodeURIComponent(owner)}/${encodeURIComponent(name)}.git`,
  };
  if (remoteName !== undefined) result.remoteName = remoteName;
  return result;
};

export const mapUser = (call: Call, raw: DcUser | undefined): User | null => {
  if (!isRecord(raw)) return null;
  const rawLogin = raw.name ?? raw.slug ?? raw.id;
  const login = typeof rawLogin === 'string' ? rawLogin : rawLogin !== undefined ? String(rawLogin) : '';
  const display = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
  const displayName = display || login;
  const user: User = {
    ...call.identity,
    id: login,
    username: displayName,
  };
  if (display) user.name = display;
  if (typeof raw.emailAddress === 'string' && raw.emailAddress) user.email = raw.emailAddress;
  return user;
};

export const mapPull = (call: Call, raw: DcPullRequest, project: Project): ChangeRequest => {
  const pull = isRecord(raw) ? raw as DcPullRequest : {} as DcPullRequest;
  const fromRef = isRecord(pull.fromRef) ? pull.fromRef : undefined;
  const toRef = isRecord(pull.toRef) ? pull.toRef : undefined;
  const state: ChangeRequest['state'] = pull.state === 'OPEN' ? 'open' : pull.state === 'MERGED' ? 'merged' : 'closed';
  const createdAt = isoTime(pull.createdDate);
  const updatedAt = isoTime(pull.updatedDate);
  const id = typeof pull.id === 'number' && Number.isFinite(pull.id) ? pull.id : 0;
  const title = typeof pull.title === 'string' ? pull.title : '';
  const request: ChangeRequest = {
    ...call.identity,
    id: `${project.id}#${id}`,
    number: id,
    project,
    title,
    url: `${call.session.instance}${webPath(project.owner, project.name)}/pull-requests/${id}`,
    state,
    draft: pull.draft === true,
    base: typeof toRef?.displayId === 'string' ? toRef.displayId : '',
    head: typeof fromRef?.displayId === 'string' ? fromRef.displayId : '',
    author: mapUser(call, isRecord(pull.author) && isRecord(pull.author.user) ? pull.author.user : undefined),
    labels: [],
  };
  if (typeof pull.description === 'string') request.body = normalizeBitbucketMarkdown(pull.description);
  if (typeof fromRef?.latestCommit === 'string' && fromRef.latestCommit) request.headSha = fromRef.latestCommit;
  if (createdAt) request.createdAt = createdAt;
  if (updatedAt) request.updatedAt = updatedAt;
  return request;
};

export const mapComment = (call: Call, raw: DcComment, pullUrl: string): MappedComment | null => {
  if (!isRecord(raw) || raw.id === undefined) return null;
  const comment = raw as DcComment;
  const sessionLogin = call.session.user?.login ?? '';
  const authorRaw = comment.author?.name ?? comment.author?.slug ?? '';
  const authorLogin = typeof authorRaw === 'string' ? authorRaw : '';
  const mine = Boolean(sessionLogin && authorLogin && sessionLogin === authorLogin);
  const mapped: MappedComment = {
    ...call.identity,
    id: String(comment.id),
    url: `${pullUrl}#comment-${comment.id}`,
    body: normalizeBitbucketMarkdown(typeof comment.text === 'string' ? comment.text : ''),
    author: mapUser(call, isRecord(comment.author) ? comment.author : undefined),
    canUpdate: mine,
    canDelete: mine,
  };
  const createdAt = isoTime(comment.createdDate);
  const updatedAt = isoTime(comment.updatedDate);
  if (createdAt) mapped.createdAt = createdAt;
  if (updatedAt) mapped.updatedAt = updatedAt;
  return mapped;
};

export const mapPullComments = (call: Call, activities: DcActivity[], pullUrl: string) => {
  const issueComments: MappedComment[] = [];
  const reviewComments: MappedReviewComment[] = [];
  const seen = new Set<number>();
  type ThreadInfo = { id: string; resolved: boolean };
  const push = (raw: DcComment, inherited?: DcComment['anchor'], inheritedThread?: ThreadInfo): void => {
    if (!isRecord(raw)) return;
    const comment = raw as DcComment;
    if (comment.state === 'DELETED') return;
    if (typeof comment.id === 'number') {
      if (seen.has(comment.id)) return;
      seen.add(comment.id);
    }
    const anchor = isRecord(comment.anchor) && typeof comment.anchor.path === 'string' && comment.anchor.path ? comment.anchor : inherited;
    const threadInfo = inheritedThread ?? (typeof comment.id === 'number'
      ? { id: String(comment.id), resolved: comment.threadResolved === true || comment.state === 'RESOLVED' }
      : undefined);
    const mapped = mapComment(call, comment, pullUrl);
    if (mapped) {
      const item: MappedComment = threadInfo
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
        reviewComments.push({ ...item, path: anchor.path, line: typeof anchor.line === 'number' ? anchor.line : null, position: null });
      } else {
        issueComments.push(item);
      }
    }
    for (const reply of recordsOf<DcComment>(comment.comments)) push(reply, anchor, threadInfo);
  };
  for (const activity of recordsOf<DcActivity>(activities)) {
    if (activity.action === 'COMMENTED' && isRecord(activity.comment)) push(activity.comment as DcComment);
  }
  return { issueComments, reviewComments };
};

export const mapReviewThreads = (call: Call, activities: DcActivity[], pullUrl: string) => {
  const threads: SourceControlJsonObject[] = [];
  let truncated = false;
  for (const activity of recordsOf<DcActivity>(activities)) {
    if (activity.action !== 'COMMENTED' || !isRecord(activity.comment)) continue;
    const root = activity.comment as DcComment;
    if (root.state === 'DELETED' || root.id === undefined || !isRecord(root.anchor) || typeof root.anchor.path !== 'string' || !root.anchor.path) continue;
    if (threads.length >= 1_000) {
      truncated = true;
      break;
    }
    const comments: SourceControlJsonObject[] = [];
    const visit = (raw: DcComment): void => {
      if (!isRecord(raw)) return;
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
      for (const reply of recordsOf<DcComment>(raw.comments)) visit(reply);
    };
    visit(root);
    if (comments.length === 0) continue;
    const anchor = root.anchor;
    if (!isRecord(anchor) || typeof anchor.path !== 'string' || !anchor.path) continue;
    const side: 'old' | 'new' = anchor.fileType === 'FROM' || anchor.lineType === 'REMOVED' ? 'old' : 'new';
    const resolved = root.threadResolved === true || root.state === 'RESOLVED';
    threads.push({
      id: String(root.id),
      path: anchor.path,
      side,
      line: typeof anchor.line === 'number' ? anchor.line : null,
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
  recordsOf<DcCommit>(rawCommits).flatMap((raw) => {
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!id) return [];
    const message = typeof raw.message === 'string' ? raw.message : typeof raw.displayId === 'string' ? raw.displayId : id;
    const headline = message.split(/\r?\n/)[0]?.trim() ?? '';
    return [
      {
        sha: id,
        headline,
        authorName: typeof raw.author?.displayName === 'string' ? raw.author.displayName : typeof raw.author?.name === 'string' ? raw.author.name : null,
        committedAt: isoTime(raw.authorTimestamp) ?? null,
        url: httpUrl(`${project.url}/commits/${encodeURIComponent(id)}`) ?? null,
      },
    ];
  });

export const mapCI = (call: Call, statuses: DcStatus[], includeRuns: boolean): MappedCI | null => {
  const list = recordsOf<DcStatus>(statuses);
  if (list.length === 0) return null;
  const stateOf = (status: DcStatus) => (typeof status.state === 'string' ? status.state : '').toUpperCase();
  let success = 0;
  let failure = 0;
  let pending = 0;
  let inProgress = 0;
  let startedAt: string | undefined;
  for (const status of list) {
    const value = stateOf(status);
    if (value === 'SUCCESSFUL') success += 1;
    else if (value === 'FAILED' || value === 'ERROR' || value === 'STOPPED' || value === 'CANCELLED') failure += 1;
    else pending += 1;
    if (value === 'INPROGRESS') inProgress += 1;
    const added = isoTime(status.dateAdded);
    if (added && (!startedAt || added < startedAt)) startedAt = added;
  }
  const state: MappedCI['summary']['state'] = failure > 0 ? 'failure' : pending > 0 ? 'pending' : success === list.length ? 'success' : 'unknown';
  const summary: MappedCI['summary'] = { state, total: list.length, success, failure, pending };
  if (inProgress > 0) summary.inProgress = inProgress;
  if (startedAt) summary.startedAt = startedAt;
  const ci: MappedCI = { summary };
  if (includeRuns) {
    ci.runs = list.map((status, index) => {
      const rawState = stateOf(status);
      const running = rawState === 'INPROGRESS';
      const queued = rawState === 'PENDING' || rawState === 'QUEUED';
      const failed = rawState === 'FAILED' || rawState === 'ERROR';
      const cancelled = rawState === 'STOPPED' || rawState === 'CANCELLED';
      const added = isoTime(status.dateAdded);
      const conclusion = running || queued ? null : failed ? 'failure' : cancelled ? 'cancelled' : rawState === 'SUCCESSFUL' ? 'success' : 'neutral';
      const key = typeof status.key === 'string' && status.key.trim() ? status.key.trim() : '';
      const name = typeof status.name === 'string' && status.name.trim() ? status.name.trim() : '';
      const run: SourceControlJsonObject = {
        ...call.identity,
        id: `${key || name || 'build'}-${index}`,
        name: name || key || 'Bitbucket build',
        status: running ? 'in_progress' : queued ? 'queued' : 'completed',
        conclusion,
      };
      if (added) {
        run.startedAt = added;
        if (!running && !queued) run.completedAt = added;
      }
      const detailsUrl = httpUrl(typeof status.url === 'string' ? status.url : undefined);
      if (detailsUrl) run.detailsUrl = detailsUrl;
      const description = typeof status.description === 'string' ? status.description.trim() : '';
      if (description) run.output = { summary: description };
      return run;
    });
  }
  return ci;
};

const reviewStateOf = (status?: string, role?: string): ReviewerState | null => {
  const value = (typeof status === 'string' ? status : '').toUpperCase();
  if (value === 'APPROVED') return 'approved';
  if (value === 'NEEDS_WORK') return 'changes_requested';
  if (value === 'UNAPPROVED') return role === 'PARTICIPANT' ? null : 'pending';
  return role === 'REVIEWER' ? 'pending' : null;
};

export const mapReviewData = (call: Call, raw: DcPullRequest, activities: DcActivity[], pullUrl: string) => {
  const pull = isRecord(raw) ? raw as DcPullRequest : {} as DcPullRequest;
  const activityList = recordsOf<DcActivity>(activities);
  const author = mapUser(call, isRecord(pull.author) && isRecord(pull.author.user) ? pull.author.user : undefined);
  const authorKey = author?.id ?? '';
  const commented = new Set<string>();
  for (const activity of activityList) {
    if (activity.action !== 'COMMENTED') continue;
    const commentAuthor = mapUser(
      call,
      isRecord(activity.comment) && isRecord(activity.comment.author) ? activity.comment.author : isRecord(activity.user) ? activity.user : undefined,
    );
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
  for (const entry of recordsOf<{ user?: DcUser; role?: string; status?: string }>(pull.reviewers)) {
    const user = mapUser(call, isRecord(entry.user) ? entry.user : undefined);
    if (!user || !user.id || !user.username) continue;
    if (!reviewerSeen.has(user.id)) {
      reviewerSeen.add(user.id);
      reviewers.push(user);
    }
    addState(user, reviewStateOf(entry.status, entry.role ?? 'REVIEWER') ?? 'pending');
  }
  for (const entry of recordsOf<{ user?: DcUser; role?: string; status?: string }>(pull.participants)) {
    const user = mapUser(call, isRecord(entry.user) ? entry.user : undefined);
    if (!user || !user.id || !user.username || user.id === authorKey) continue;
    const explicit = reviewStateOf(entry.status, entry.role ?? 'PARTICIPANT');
    const state = explicit ?? (commented.has(user.id) ? 'commented' : null);
    if (state) addState(user, state);
  }
  const reviews: MappedReview[] = [];
  const verdicts: MappedVerdict[] = [];
  const reviewActivityAuthors = new Set<string>();
  for (const activity of activityList) {
    if (activity.action !== 'APPROVED' && activity.action !== 'NEEDS_WORK') continue;
    const reviewer = mapUser(call, isRecord(activity.user) ? activity.user : undefined);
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
