import type { HostClient } from '@openchamber/sdk';
import { serviceJson } from './service-transport.ts';

// The Data Center server and token are owned by the local service now, not
// by the host integration card. The page can read whether a token exists and
// the account it belongs to, but never the token itself.

export type ServerConfig = { server: string; hasToken: boolean; account?: string };

const SERVICE_FALLBACK = 'The Bitbucket DC service did not answer.';

const call = (host: HostClient, method: 'GET' | 'PUT', input?: { server: string; token: string }) =>
  serviceJson<ServerConfig>(host, { method, path: '/config', body: input }, SERVICE_FALLBACK);

export const readServerConfig = (host: HostClient) => call(host, 'GET');

/** Saves the server and token, but only after the service has proved they work. */
export const connectServer = (host: HostClient, input: { server: string; token: string }) => call(host, 'PUT', input);
