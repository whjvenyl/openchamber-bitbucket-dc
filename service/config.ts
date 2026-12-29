import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForwardError, forward as defaultForward, normalizeServer, type ForwardInput, type ForwardResult } from './proxy.ts';

// The service owns the panel/Work Status connection: the token lives in this
// extension's data folder, readable only by the user. The native Git host
// keeps its own account in OpenChamber's source-control store until guests can
// use the host account. The page sends the token once when the user connects
// here and never reads it back.

export type StoredConfig = { server: string; token: string; account?: string };
export type PublicConfig = { server: string; hasToken: boolean; account?: string };
export type Forwarder = (input: ForwardInput) => Promise<ForwardResult>;

export type ConfigStore = {
  read(): StoredConfig | null;
  publicView(): PublicConfig;
  save(config: StoredConfig): void;
  probe(server: string, token: string): Promise<string>;
};

export type ConfigStoreOptions = {
  dataDir?: string;
  forward?: Forwarder;
};

export const publicConfig = (config: StoredConfig | null): PublicConfig =>
  config
    ? { server: config.server, hasToken: true, ...(config.account ? { account: config.account } : {}) }
    : { server: '', hasToken: false };

export const createConfigStore = ({ dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? '', forward = defaultForward }: ConfigStoreOptions = {}): ConfigStore => {
  const directory = dataDir.trim();
  const configPath = directory ? join(directory, 'settings.json') : '';

  const read = (): StoredConfig | null => {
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

  const save = (config: StoredConfig) => {
    if (!configPath) throw new ForwardError('The service data folder is unavailable.', 'NO_DATA_DIR', 500);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${configPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(config), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, configPath);
      chmodSync(configPath, 0o600);
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        // it was never written or has already been renamed
      }
      throw error;
    }
  };

  /** Reads the account behind a token so "connected" means the credential works. */
  const probe = async (server: string, token: string): Promise<string> => {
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
      const answer = await forward({
        server,
        token,
        method: 'GET',
        path: `/rest/api/1.0/users/${encodeURIComponent(login)}`,
        accept: 'application/json',
      });
      if (answer.status < 200 || answer.status >= 300) return login;
      const user = JSON.parse(answer.body) as { displayName?: string };
      return user.displayName || login;
    } catch {
      return login;
    }
  };

  return { read, publicView: () => publicConfig(read()), save, probe };
};
