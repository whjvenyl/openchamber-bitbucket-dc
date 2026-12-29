// Live check of the Data Center client against a real instance. It needs a
// server and an HTTP access token in the environment; it never prints the
// token. Development only, not part of `bun run check`.
//
//   BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… bun run smoke:dc

import type { HostClient } from '@openchamber/sdk';
import { repoOfPullRequest, type Repo } from '../src/client/core.ts';
import { createDcApi } from '../src/client/dc.ts';
import { ForwardError, forward, normalizeServer } from '../service/proxy.ts';
import { parseBitbucketUrl, parseRepoInput } from '../src/client/repo.ts';

const rawServer = process.env.BITBUCKET_SERVER ?? '';
const token = process.env.BITBUCKET_PAT ?? '';
const server = normalizeServer(rawServer);
if (!server || !token) {
  console.error('Set BITBUCKET_SERVER (https) and BITBUCKET_PAT.');
  process.exit(2);
}

// The page would post to the local service; here the same forwarder runs in
// process, with the settings from the environment instead of the host.
const host = {
  serviceRequest: async (request: { method: string; path: string; body?: string }) => {
    const payload = JSON.parse(request.body ?? '{}') as {
      method: 'GET' | 'POST' | 'PUT' | 'DELETE';
      path: string;
      query?: Record<string, string>;
      accept?: string;
      body?: string;
    };
    try {
      const result = await forward({ server, token, method: payload.method, path: payload.path, query: payload.query, accept: payload.accept, body: payload.body });
      return { status: 200, body: JSON.stringify(result) };
    } catch (error) {
      if (error instanceof ForwardError) {
        return { status: error.status, body: JSON.stringify({ error: { code: error.code, message: error.message } }) };
      }
      throw error;
    }
  },
} as unknown as HostClient;

const api = createDcApi(host);
const origin = server;

const show = (label: string, value: unknown) => console.log(`${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);

const run = async () => {
  const dashboard = await api.dashboard(origin);
  show('dashboard open authored PRs', dashboard.length);
  const typed = process.env.BITBUCKET_REPO ?? '';
  const typedRepo = typed ? parseRepoInput(typed, origin) : null;
  let repo: Repo | null = typedRepo ?? (dashboard[0] ? repoOfPullRequest(dashboard[0]) : null);
  if (!repo) throw new Error('No authored PR to locate a repository; set BITBUCKET_REPO=PROJECT/repo.');
  show('repository', `${repo.owner}/${repo.slug}`);

  const me = await api.me(repo);
  show('me', `${me.display_name} (${me.id})`);

  const info = await api.repository(repo);
  show('main branch', info.mainbranch?.name ?? '(none)');

  const open = await api.listPullRequests(repo, 'open');
  await api.listPullRequests(repo, 'mine');
  await api.listPullRequests(repo, 'review');
  show('open / mine / await review', `${open.counts.open} / ${open.counts.mine} / ${open.counts.review}`);

  // An explicitly named repository is checked on its own first PR, not on the dashboard's.
  const target = (typed ? open.prs[0] : dashboard[0]) ?? open.prs[0];
  if (!target) {
    console.log('No PR in this repository; repository-only checks done.');
    return;
  }
  const pr = await api.pullRequest(repo, target.id);
  show('PR', `#${pr.id} ${pr.title} [${pr.state}] ${pr.source.branch.name} → ${pr.destination.branch.name}`);
  show('participants', pr.participants.map((entry) => `${entry.user.display_name}:${entry.approved ? 'approved' : entry.state ?? 'none'}`));

  const statuses = await api.statuses(repo, pr).catch((error) => {
    show('statuses failed', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('statuses', statuses.map((status) => `${status.name}:${status.state}`));

  const diff = await api.diff(repo, pr);
  show('diff bytes', diff.length);

  const comments = await api.comments(repo, pr.id);
  show('general comments', comments.length);

  const strategies = await api.mergeStrategies(repo, pr.destination.branch.name);
  show('merge strategies', `${strategies.strategies.join(', ')} (default ${strategies.fallback})`);

  const members = await api.members(repo).catch((error) => {
    show('members unavailable', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('members', members.length);

  const defaults = await api.defaultReviewers(repo, pr.source.branch.name, pr.destination.branch.name).catch((error) => {
    show('default reviewers failed', error instanceof Error ? error.message : String(error));
    return [];
  });
  show('default reviewers', defaults.map((user) => user.display_name));

  const branch = await api.branchPullRequest(repo, pr.source.branch.name);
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
