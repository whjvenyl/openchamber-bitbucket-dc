// Live check of the provider-backed service API against a real instance. It
// needs a server and an HTTP access token in the environment; it never prints
// the token. Development only, not part of `bun run check`.
//
//   BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… bun run smoke:dc

import { repoOfPullRequest, type Repo } from '../src/client/core.ts';
import { parseBitbucketUrl, parseRepoInput } from '../src/client/repo.ts';
import type { Comment, CommitStatus, PullRequest, User } from '../src/shared/panel-types.ts';
import type { ConfigStore } from '../service/config.ts';
import { createPanelHandler } from '../service/panel-api.ts';
import { forward, normalizeServer } from '../service/proxy.ts';

const rawServer = process.env.BITBUCKET_SERVER ?? '';
const token = process.env.BITBUCKET_PAT ?? '';
const server = normalizeServer(rawServer);
if (!server || !token) {
  console.error('Set BITBUCKET_SERVER (https) and BITBUCKET_PAT.');
  process.exit(2);
}

const origin = server;
const config: ConfigStore = {
  read: () => ({ server: origin, token }),
  publicView: () => ({ server: origin, hasToken: true }),
  save: () => {},
  probe: async () => '',
};
const panel = createPanelHandler({ config, forward });

const call = <T>(body: Parameters<typeof panel>[0]) => panel(body) as Promise<T>;

const show = (label: string, value: unknown) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);

const run = async () => {
  const dashboard = await call<PullRequest[]>({ action: 'dashboard', origin });
  show('dashboard open authored PRs', dashboard.length);
  const typed = process.env.BITBUCKET_REPO ?? '';
  const typedRepo = typed ? parseRepoInput(typed, origin) : null;
  const repo: Repo | null = typedRepo ?? (dashboard[0] ? repoOfPullRequest(dashboard[0]) : null);
  if (!repo) throw new Error('No authored PR to locate a repository; set BITBUCKET_REPO=PROJECT/repo.');
  show('repository', `${repo.owner}/${repo.slug}`);

  const me = await call<User>({ action: 'me', repo });
  show('me', `${me.display_name} (${me.id})`);

  const info = await call<{ full_name: string; mainbranch?: { name: string } }>({ action: 'repository', repo });
  show('main branch', info.mainbranch?.name ?? '(none)');

  const open = await call<{ prs: PullRequest[]; counts: { open: number; mine: number; review: number } }>({
    action: 'listPullRequests',
    repo,
    filter: 'open',
  });
  await call({ action: 'listPullRequests', repo, filter: 'mine' });
  await call({ action: 'listPullRequests', repo, filter: 'review' });
  show('open / mine / await review', `${open.counts.open} / ${open.counts.mine} / ${open.counts.review}`);

  // An explicitly named repository is checked on its own first PR, not on the dashboard's.
  const target = (typed ? open.prs[0] : dashboard[0]) ?? open.prs[0];
  if (!target) {
    console.log('No PR in this repository; repository-only checks done.');
    return;
  }
  const pr = await call<PullRequest>({ action: 'pullRequest', repo, id: target.id });
  show('PR', `#${pr.id} ${pr.title} [${pr.state}] ${pr.source.branch.name} → ${pr.destination.branch.name}`);
  show('participants', pr.participants.map((entry) => `${entry.user.display_name}:${entry.approved ? 'approved' : entry.state ?? 'none'}`));

  const statuses = await (pr.source.commit?.hash
    ? call<CommitStatus[]>({ action: 'statuses', repo, hash: pr.source.commit.hash })
    : Promise.resolve([])
  ).catch((error) => {
    show('statuses failed', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('statuses', statuses.map((status) => `${status.name}:${status.state}`));

  const diff = await call<string>({ action: 'diff', repo, id: pr.id });
  show('diff bytes', diff.length);

  const comments = await call<Comment[]>({ action: 'comments', repo, id: pr.id });
  show('general comments', comments.length);

  const strategies = await call<{ strategies: string[]; fallback: string }>({
    action: 'mergeStrategies',
    repo,
    branch: pr.destination.branch.name,
  });
  show('merge strategies', `${strategies.strategies.join(', ')} (default ${strategies.fallback})`);

  const members = await call<User[]>({ action: 'members', repo }).catch((error) => {
    show('members unavailable', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('members', members.length);

  const defaults = await call<User[]>({
    action: 'defaultReviewers',
    repo,
    source: pr.source.branch.name,
    destination: pr.destination.branch.name,
  }).catch((error) => {
    show('default reviewers failed', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('default reviewers', defaults.map((user) => user.display_name));

  const branch = await call<PullRequest | null>({ action: 'branchPullRequest', repo, branch: pr.source.branch.name });
  show('PR for source branch', branch ? `#${branch.id}` : 'none');

  const parsed = parseBitbucketUrl(`ssh://git@${new URL(origin).hostname}/${repo.owner}/${repo.slug}.git`, origin);
  show('parsed remote', parsed ? `${parsed.instance.kind} ${parsed.owner}/${parsed.slug}` : 'no');

  const html = await fetch(pr.links.html.href, { method: 'HEAD' }).then((answer) => answer.status).catch(() => 0);
  show('PR web URL', `${pr.links.html.href} (${html})`);
};

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
