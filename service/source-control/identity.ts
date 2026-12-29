import type { ServiceContext } from './client.ts';
import { CallError } from './errors.ts';
import type { DcPage, DcPullRequest, DcUser } from './types.ts';
import { userKeyOf } from './util.ts';

const intersectDcUsers = (left: Map<string, DcUser>, right: Map<string, DcUser>): Map<string, DcUser> => {
  const result = new Map<string, DcUser>();
  for (const [key, user] of left) if (right.has(key)) result.set(key, user);
  return result;
};

const roleCandidates = async (
  ctx: ServiceContext,
  role: string,
  field: 'reviewers' | 'participants',
): Promise<Map<string, DcUser> | null> => {
  const page = await ctx.api.json<DcPage<DcPullRequest>>('GET', '/rest/api/1.0/dashboard/pull-requests', {
    query: { role, limit: '50' },
  });
  let candidates: Map<string, DcUser> | null = null;
  for (const pull of page.values ?? []) {
    const users = (pull[field] ?? [])
      .map((entry) => entry.user)
      .filter((user): user is DcUser => Boolean(user && userKeyOf(user)));
    if (users.length === 0) continue;
    const set = new Map(users.map((user) => [userKeyOf(user), user]));
    candidates = candidates ? intersectDcUsers(candidates, set) : set;
    if (candidates.size === 0) break;
  }
  return candidates && candidates.size > 0 ? candidates : null;
};

export const findCurrentUser = async (ctx: ServiceContext): Promise<DcUser> => {
  const dashboard = await ctx.api.json<DcPage<DcPullRequest>>('GET', '/rest/api/1.0/dashboard/pull-requests', {
    query: { role: 'AUTHOR', limit: '1' },
  });
  const author = dashboard.values?.[0]?.author?.user;
  if (author && userKeyOf(author)) return author;
  const ignore = (error: unknown) => {
    if (error instanceof CallError && error.status === 401) throw error;
    return null;
  };
  const [reviewer, participant] = await Promise.all([
    roleCandidates(ctx, 'REVIEWER', 'reviewers').catch(ignore),
    roleCandidates(ctx, 'PARTICIPANT', 'participants').catch(ignore),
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
    `Could not determine the signed-in Bitbucket user: Bitbucket reports it in X-AUSERNAME, which the provider proxy does not relay, and this account has no authored pull request${names ? `; reviewer and participant activity matched several users (${names})` : ' or review activity'}.`,
    502,
    'NO_USER',
  );
};
