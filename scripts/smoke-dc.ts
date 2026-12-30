// Live check of the provider-backed service API against a real instance. It
// needs a server and an HTTP access token in the environment; it never prints
// the token. Development only, not part of `bun run check`.
//
//   BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… \
//   BITBUCKET_REPO=PROJECT/repo [BITBUCKET_BRANCH=feature] bun run smoke:dc

import type { CommitStatus, PullRequest, Repo, User } from '../src/client/core.ts';
import { parseBitbucketUrl, parseRepoInput } from '../src/client/repo.ts';
import type { ConfigStore } from '../service/connection/config.ts';
import { createWorkStatusHandler } from '../service/work-status/api.ts';
import { forward, normalizeServer } from '../service/connection/proxy.ts';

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
const workStatus = createWorkStatusHandler({ config, forward });

const call = <T>(body: Parameters<typeof workStatus>[0]) => workStatus(body) as Promise<T>;

const show = (label: string, value: unknown) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);

const run = async () => {
  const typed = process.env.BITBUCKET_REPO ?? '';
  const repo: Repo | null = typed ? parseRepoInput(typed, origin) : null;
  if (!repo) throw new Error('Set BITBUCKET_REPO=PROJECT/repo.');
  show('repository', `${repo.owner}/${repo.slug}`);

  const me = await call<User>({ action: 'me', repo });
  show('me', `${me.display_name} (${me.id})`);

  const info = await call<{ full_name: string; mainbranch?: { name: string } }>({ action: 'repository', repo });
  show('main branch', info.mainbranch?.name ?? '(none)');

  const branch = (process.env.BITBUCKET_BRANCH ?? '').trim();
  if (!branch) {
    console.log('No branch given; repository and account checks done.');
    return;
  }
  const pr = await call<PullRequest | null>({ action: 'pullRequestForBranch', repo, branch });
  if (!pr) {
    show('PR for branch', 'none');
    return;
  }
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

  const strategies = await call<{ strategies: string[]; fallback: string }>({
    action: 'mergeStrategies',
    repo,
    branch: pr.destination.branch.name,
  });
  show('merge strategies', `${strategies.strategies.join(', ')} (default ${strategies.fallback})`);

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

  const parsed = parseBitbucketUrl(`ssh://git@${new URL(origin).hostname}/${repo.owner}/${repo.slug}.git`, origin);
  show('parsed remote', parsed ? `${parsed.instance.kind} ${parsed.owner}/${parsed.slug}` : 'no');

  const html = await fetch(pr.links.html.href, { method: 'HEAD' }).then((answer) => answer.status).catch(() => 0);
  show('PR web URL', `${pr.links.html.href} (${html})`);
};

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
