// Read-only smoke test of the native source-control provider against a real
// Bitbucket Data Center instance. It never prints the token and never writes.
//
//   BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… \
//     BITBUCKET_REPO=PROJECT/repo bun run smoke:provider
//
// Optional: BITBUCKET_BRANCH=<branch>, BITBUCKET_PR=<pull request number>.

import type {
  SourceControlOutboundMethod,
  SourceControlOutboundResponse,
  SourceControlProviderSession,
} from '@openchamber/sdk';

import { parseRepoInput } from '../src/client/repo.ts';
import { forward } from '../service/connection/proxy.ts';
import { createSourceControlProvider } from '../service/source-control/index.ts';
import type { Forge } from '../service/source-control/client.ts';

const rawServer = process.env.BITBUCKET_SERVER ?? '';
const token = process.env.BITBUCKET_PAT ?? '';
const server = rawServer.replace(/\/+$/, '');
if (!server || !token) {
  console.error('Set BITBUCKET_SERVER (https) and BITBUCKET_PAT.');
  process.exit(2);
}

const typed = parseRepoInput(process.env.BITBUCKET_REPO ?? '', server);
if (!typed) {
  console.error('Set BITBUCKET_REPO=PROJECT/repo.');
  process.exit(2);
}
const project = { owner: typed.owner, name: typed.slug };

const forge: Forge = {
  request: async (_handle, request) => {
    try {
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(request.method)) {
        return { status: 400, headers: {}, body: JSON.stringify({ errors: [{ message: 'Method not allowed.' }] }) };
      }
      const answer = await forward({
        server,
        token,
        method: request.method as Exclude<SourceControlOutboundMethod, 'PATCH'>,
        path: request.path,
        query: request.query,
        accept: request.headers?.accept,
        body: request.body,
      });
      return { status: answer.status, headers: {}, body: answer.body } satisfies SourceControlOutboundResponse;
    } catch (error) {
      return {
        status: 502,
        headers: {},
        body: JSON.stringify({ errors: [{ message: error instanceof Error ? error.message : String(error) }] }),
      } satisfies SourceControlOutboundResponse;
    }
  },
};

const provider = createSourceControlProvider({
  forge,
  remoteUrl: async () => `${server}/scm/${typed.owner}/${typed.slug}.git`,
});

const baseSession: SourceControlProviderSession = {
  instance: server,
  handle: 'smoke',
  user: null,
};

const call = async (method: string, input: Record<string, unknown>, session: SourceControlProviderSession = baseSession) => {
  const result = await provider.handleSourceControl(JSON.stringify({
    v: 1,
    requestId: 'smoke',
    method,
    provider: 'ext-bitbucket',
    session,
    input,
  }));
  if (!result?.ok) throw new Error(`${method}: ${JSON.stringify(result?.error ?? 'no answer')}`);
  return result.data as Record<string, any>;
};

const main = async () => {
  const probe = await call('auth.probe', {});
  console.log('probe:', probe.supported ? `supported ${probe.version ?? ''}`.trim() : probe.message ?? 'unsupported');

  const verified = await call('auth.verify', {});
  const user = verified.user as { id: number | string; login: string; name?: string };
  console.log('account:', user.name ? `${user.name} (${user.login})` : user.login);
  const userId = Number(user.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('auth.verify did not return a numeric user id');
  const session: SourceControlProviderSession = { ...baseSession, user: { id: userId, login: user.login } };

  const list = await call('listChangeRequests', {
    context: {},
    directory: '',
    remote: 'origin',
    page: 1,
    state: 'open',
    people: 'any',
    project,
  }, session);
  console.log('open pull requests:', (list.items as unknown[]).length);

  const branch = process.env.BITBUCKET_BRANCH ?? '';
  if (branch) {
    const status = await call('changeRequestStatus', {
      context: {},
      directory: '',
      remote: 'origin',
      branch,
      force: false,
    }, session);
    console.log('branch status:', status.changeRequest ? `#${status.changeRequest.number}` : 'no pull request', 'default:', status.defaultBranch ?? '?');
  }

  const number = Number(process.env.BITBUCKET_PR ?? '');
  if (Number.isSafeInteger(number) && number > 0) {
    const context = await call('changeRequestContext', {
      context: {},
      directory: '',
      remote: 'origin',
      number,
      project,
      includeDiff: true,
      includeCIDetails: true,
      includeTimeline: true,
    }, session);
    console.log('context:', {
      number: context.changeRequest?.number,
      files: context.files?.length ?? 0,
      comments: (context.issueComments?.length ?? 0) + (context.reviewComments?.length ?? 0),
      commits: context.commits?.length ?? 0,
      checks: context.ci?.summary?.state ?? 'none',
      reviewers: context.reviewers?.length ?? 0,
      reviews: context.reviews?.length ?? 0,
    });
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
