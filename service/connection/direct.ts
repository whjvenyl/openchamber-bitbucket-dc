import { execFile } from 'node:child_process';

import { timeoutWithin } from '../util/timeout.ts';
import type { ForwardInput, ForwardResult } from './proxy.ts';
import { createApi, type Forge, type ServiceContext } from '../source-control/client.ts';
import type { Call } from '../source-control/types.ts';

// Direct Bitbucket transport used by the service features that are not host-driven
// source-control provider calls (waits and mentions) while they still use the
// service-owned Work Status connection.

export type StoredSettings = { server: string; token: string };
export type Forwarder = (input: ForwardInput) => Promise<ForwardResult>;
export type GitRunner = (directory: string, args: string[]) => Promise<string>;

export const runGit: GitRunner = (directory, args) => new Promise((resolve, reject) => {
  execFile(
    'git',
    ['-C', directory, ...args],
    { timeout: timeoutWithin(5_000), env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
    (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    },
  );
});

export const directContext = (settings: StoredSettings, forward: Forwarder): ServiceContext => {
  const forge: Forge = {
    request: async (_handle, request) => {
      const answer = await forward({
        server: settings.server,
        token: settings.token,
        method: request.method as ForwardInput['method'],
        path: request.path,
        query: request.query,
        accept: request.headers?.accept,
        body: request.body,
      });
      return { status: answer.status, headers: answer.headers ?? {}, body: answer.body };
    },
  };
  const call: Call = {
    session: { instance: settings.server, handle: 'service', user: null },
    identity: { provider: 'ext-bitbucket', instance: settings.server },
  };
  return { call, api: createApi(call, forge, { retryReads: false }), remoteUrl: async () => '' };
};
