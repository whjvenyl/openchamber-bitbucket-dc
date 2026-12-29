import type { HostClient } from '@openchamber/sdk';
import { WORK_STATUS_PATH, serviceJson } from './service-transport.ts';

// Work Status keeps its Data Center server and token in the local service,
// apart from the native provider account. The page can read whether a token
// exists and the account it belongs to, but never the token itself.

export type ServerConfig = { server: string; hasToken: boolean; account?: string };

const SERVICE_FALLBACK = 'The Bitbucket Data Center service did not answer.';

const call = (host: HostClient, action: 'config' | 'connect', input?: { server: string; token: string }) =>
  serviceJson<ServerConfig>(host, { method: 'POST', path: WORK_STATUS_PATH, body: { action, ...input } }, SERVICE_FALLBACK);

export const readServerConfig = (host: HostClient) => call(host, 'config');

/** Saves the server and token, but only after the service has proved they work. */
export const connectServer = (host: HostClient, input: { server: string; token: string }) => call(host, 'connect', input);
