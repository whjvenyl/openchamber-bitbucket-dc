import type { ServiceContext } from './client.ts';
import { CallError } from './errors.ts';
import type { DcPullRequest, DcUser } from './types.ts';
import { pageOf, recordsOf, userKeyOf } from './util.ts';

const PULL_STATES = ['OPEN', 'MERGED', 'DECLINED'] as const;
type DashboardRole = 'AUTHOR' | 'REVIEWER' | 'PARTICIPANT';

const intersectDcUsers = (left: Map<string, DcUser>, right: Map<string, DcUser>): Map<string, DcUser> => {
  const result = new Map<string, DcUser>();
  for (const [key, user] of left) if (right.has(key)) result.set(key, user);
  return result;
};

const ignoreMissing = (error: unknown) => {
  if (error instanceof CallError && error.status === 401) throw error;
  return null;
};

const dashboardPage = async (ctx: ServiceContext, role: DashboardRole, state: string, limit: string) => (
  pageOf<DcPullRequest>(
    await ctx.api.json('GET', '/rest/api/1.0/dashboard/pull-requests', {
      query: { role, state, limit },
    }),
    'dashboard page',
  )
);

const authoredUser = async (ctx: ServiceContext): Promise<DcUser | null> => {
  const open = await dashboardPage(ctx, 'AUTHOR', 'OPEN', '1');
  const first = open.values?.[0]?.author?.user;
  if (first && userKeyOf(first)) return first;
  const closed = await Promise.all(
    PULL_STATES.slice(1).map((state) => dashboardPage(ctx, 'AUTHOR', state, '1').catch(ignoreMissing)),
  );
  for (const page of closed) {
    const author = page?.values?.[0]?.author?.user;
    if (author && userKeyOf(author)) return author;
  }
  return null;
};

const roleCandidates = async (
  ctx: ServiceContext,
  role: Exclude<DashboardRole, 'AUTHOR'>,
  field: 'reviewers' | 'participants',
): Promise<Map<string, DcUser> | null> => {
  const pages = await Promise.all(
    PULL_STATES.map((state) => dashboardPage(ctx, role, state, '50').catch(ignoreMissing)),
  );
  let candidates: Map<string, DcUser> | null = null;
  for (const page of pages) {
    for (const pull of page?.values ?? []) {
      const entries = recordsOf<{ user?: DcUser }>(pull[field]);
      const users = entries
        .map((entry) => entry.user)
        .filter((user): user is DcUser => Boolean(user && userKeyOf(user)));
      if (users.length === 0) continue;
      const set = new Map(users.map((user) => [userKeyOf(user), user]));
      candidates = candidates ? intersectDcUsers(candidates, set) : set;
      if (candidates.size === 0) return null;
    }
  }
  return candidates && candidates.size > 0 ? candidates : null;
};

export const findCurrentUser = async (ctx: ServiceContext): Promise<DcUser> => {
  const author = await authoredUser(ctx);
  if (author) return author;
  const [reviewer, participant] = await Promise.all([
    roleCandidates(ctx, 'REVIEWER', 'reviewers').catch(ignoreMissing),
    roleCandidates(ctx, 'PARTICIPANT', 'participants').catch(ignoreMissing),
  ]);
  const combined = reviewer && participant ? intersectDcUsers(reviewer, participant) : null;
  const match = combined?.size === 1
    ? combined
    : reviewer?.size === 1
      ? reviewer
      : participant?.size === 1
        ? participant
        : combined ?? reviewer ?? participant;
  if (match?.size === 1) return [...match.values()][0]!;
  const names = match ? [...match.values()].map((user) => user.name ?? user.displayName ?? String(user.id ?? '')).filter(Boolean).slice(0, 5).join(', ') : '';
  throw new CallError(
    `Could not determine the signed-in Bitbucket user: Bitbucket reports it in X-AUSERNAME, which the provider proxy does not relay, and this account has no authored, reviewed or participated pull request${names ? `; reviewer and participant activity matched several users (${names})` : ''}.`,
    502,
    'NO_USER',
  );
};
