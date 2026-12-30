import type { SourceControlOutboundRequest, SourceControlOutboundResponse } from '@openchamber/sdk';

import type { Forge } from './client.ts';
import { createSourceControlProvider, type SourceControlProviderOptions } from './index.ts';

export const instance = 'https://bitbucket.example.com';
export const baseSession = { instance, handle: 'handle', user: { id: 7, login: 'mona' } };
export const anonymousSession = { ...baseSession, user: null };
export const providerId = 'ext-bitbucket';

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): SourceControlOutboundResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
});

export const text = (body: string, status = 200): SourceControlOutboundResponse => ({
  status,
  headers: {},
  body,
});

const fakeForge = (handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse | Promise<SourceControlOutboundResponse>) => {
  const requests: SourceControlOutboundRequest[] = [];
  const forge: Forge = {
    request: async (_handle, request) => {
      requests.push(request);
      return handler(request);
    },
  };
  return { forge, requests };
};

export const mona = { id: 7, name: 'mona', slug: 'mona', displayName: 'Mona Lisa', emailAddress: 'mona@example.com' };
export const linus = { id: 8, name: 'linus', slug: 'linus', displayName: 'Linus' };
export const ada = { id: 9, name: 'ada', slug: 'ada', displayName: 'Ada' };

export const repoRaw = { id: 42, slug: 'repo', project: { id: 1, key: 'PROJ', name: 'Project' } };
export const pullRaw = {
  id: 5,
  version: 3,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: false,
  createdDate: Date.parse('2026-01-02T03:04:05Z'),
  updatedDate: Date.parse('2026-01-03T03:04:05Z'),
  author: { user: mona, role: 'AUTHOR' },
  reviewers: [
    { user: linus, role: 'REVIEWER', status: 'APPROVED' },
    { user: ada, role: 'REVIEWER', status: 'UNAPPROVED' },
  ],
  participants: [],
  fromRef: { displayId: 'feature', latestCommit: 'a'.repeat(40), repository: repoRaw },
  toRef: { displayId: 'main', latestCommit: 'b'.repeat(40), repository: repoRaw },
};

export const activities = [
  {
    action: 'COMMENTED',
    comment: {
      id: 100,
      version: 5,
      text: 'Looks good',
      author: mona,
      createdDate: Date.parse('2026-01-04T00:00:00Z'),
    },
  },
  {
    action: 'COMMENTED',
    comment: {
      id: 101,
      version: 7,
      text: 'Nit',
      author: linus,
      createdDate: Date.parse('2026-01-04T01:00:00Z'),
      anchor: { path: 'src/a.ts', line: 10 },
      comments: [
        {
          id: 102,
          text: 'Fixed',
          author: mona,
          createdDate: Date.parse('2026-01-04T02:00:00Z'),
        },
      ],
    },
  },
  {
    id: 201,
    action: 'APPROVED',
    createdDate: Date.parse('2026-01-05T00:00:00Z'),
    user: linus,
  },
];

export const statuses = {
  values: [
    {
      key: 'ci',
      name: 'Build',
      state: 'SUCCESSFUL',
      url: 'https://ci.example.com/1',
      description: 'passed',
      dateAdded: Date.parse('2026-01-01T00:00:00Z'),
    },
    {
      key: 'tests',
      name: 'Tests',
      state: 'INPROGRESS',
      dateAdded: Date.parse('2026-01-01T01:00:00Z'),
    },
  ],
  isLastPage: true,
};

export const diffText = [
  'diff --git src://src/a.ts dst://src/a.ts',
  '--- src://src/a.ts',
  '+++ dst://src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '',
].join('\n');

export const providerFor = (
  handler: (request: SourceControlOutboundRequest) => SourceControlOutboundResponse | Promise<SourceControlOutboundResponse>,
  remote = 'https://bitbucket.example.com/scm/PROJ/repo.git',
  options: Pick<SourceControlProviderOptions, 'timeoutFor' | 'readSettings'> = {},
) => {
  const remoteCalls: Array<{ directory: string; remote: string }> = [];
  const { forge, requests } = fakeForge(handler);
  const provider = createSourceControlProvider({
    forge,
    remoteUrl: async (directory, name) => {
      remoteCalls.push({ directory, remote: name });
      return remote;
    },
    ...options,
  });
  return { provider, requests, remoteCalls };
};

export const call = async (
  provider: ReturnType<typeof createSourceControlProvider>,
  method: string,
  input: Record<string, unknown>,
  session: Record<string, unknown> | null = baseSession,
) => {
  const result = await provider.handleSourceControl(JSON.stringify({
    v: 1,
    requestId: 'test',
    method,
    provider: providerId,
    session,
    input,
  }));
  if (!result) throw new Error('source-control answer was rejected');
  return result;
};

export const mutationContext = {
  directory: '/repo',
  remote: 'origin',
  repositoryId: 'repo-id',
  bindingRevision: 1,
  primaryRemote: 'origin',
  idempotencyKey: 'key',
  target: {
    project: { owner: 'PROJ', name: 'repo' },
    number: 5,
    head: 'feature',
    base: 'main',
    headSha: 'a'.repeat(40),
  },
};
export const resolvedTarget = {
  repositoryId: 'repo-id',
  bindingRevision: 1,
  primaryRemote: 'origin',
  project: { id: '42', owner: 'PROJ', name: 'repo' },
  number: 5,
  head: 'feature',
  base: 'main',
  headSha: 'a'.repeat(40),
};
export const mutationResolved = {
  providerTarget: { owner: 'PROJ', name: 'repo', number: 5 },
  target: resolvedTarget,
};
export const pullPath = '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests/5';
export const repoPath = '/rest/api/1.0/projects/PROJ/repos/repo';
