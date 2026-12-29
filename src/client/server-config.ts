import type { HostClient } from '@openchamber/sdk';
import { BitbucketError } from './core.ts';

// The Data Center server and token are owned by the local service now, not
// by the host integration card. The page can read whether a token exists and
// the account it belongs to, but never the token itself.

export type ServerConfig = { server: string; hasToken: boolean; account?: string };

const call = async (host: HostClient, method: 'GET' | 'PUT', input?: { server: string; token: string }): Promise<ServerConfig> => {
  const result = await host.serviceRequest({
    method,
    path: '/config',
    body: input ? JSON.stringify(input) : undefined,
  });
  if (result.status !== 200) {
    let message = '';
    try {
      const parsed = JSON.parse(result.body) as { error?: { message?: string } };
      message = parsed.error?.message ?? '';
    } catch {
      // the service answered something else
    }
    throw new BitbucketError(message || 'The Bitbucket DC service did not answer.', 0);
  }
  try {
    return JSON.parse(result.body) as ServerConfig;
  } catch {
    throw new BitbucketError('The Bitbucket DC service answered something unreadable.', 0);
  }
};

export const readServerConfig = (host: HostClient) => call(host, 'GET');

/** Saves the server and token, but only after the service has proved they work. */
export const connectServer = (host: HostClient, input: { server: string; token: string }) => call(host, 'PUT', input);
