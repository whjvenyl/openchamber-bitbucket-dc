import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForwardError, forward, normalizeServer } from './proxy.ts';

// The service owns the Data Center settings: the host integration card is
// gone, so the token lives in this extension's data folder, readable only by
// the user. The page sends it once when the user connects and never reads it
// back.

export type StoredConfig = { server: string; token: string; account?: string };
export type PublicConfig = { server: string; hasToken: boolean; account?: string };

const dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() ?? '';
const configPath = dataDir ? join(dataDir, 'settings.json') : '';

export const readConfig = (): StoredConfig | null => {
  if (!configPath) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<StoredConfig>;
    const server = normalizeServer(parsed.server);
    const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
    if (!server || !token) return null;
    return {
      server,
      token,
      ...(typeof parsed.account === 'string' && parsed.account ? { account: parsed.account } : {}),
    };
  } catch {
    return null;
  }
};

export const publicConfig = (config: StoredConfig | null): PublicConfig =>
  config
    ? { server: config.server, hasToken: true, ...(config.account ? { account: config.account } : {}) }
    : { server: '', hasToken: false };

export const saveConfig = (config: StoredConfig) => {
  if (!configPath) throw new ForwardError('The service data folder is unavailable.', 'NO_DATA_DIR', 500);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const temporary = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(config), { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, configPath);
  chmodSync(configPath, 0o600);
};

/** Reads the account behind a token so "connected" means the credential works. */
export const probe = async (server: string, token: string): Promise<string> => {
  const properties = await forward({
    server,
    token,
    method: 'GET',
    path: '/rest/api/1.0/application-properties',
    accept: 'application/json',
  });
  const login = properties.headers?.['x-ausername'];
  if (!login) throw new ForwardError('The server did not identify the signed-in user. Check the HTTP access token.', 'NO_USER', 401);
  try {
    const user = JSON.parse(
      (await forward({ server, token, method: 'GET', path: `/rest/api/1.0/users/${encodeURIComponent(login)}`, accept: 'application/json' })).body,
    ) as { displayName?: string };
    return user.displayName || login;
  } catch {
    return login;
  }
};
