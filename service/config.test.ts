import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConfigStore, publicConfig } from './config.ts';
import { ForwardError, type ForwardInput } from './proxy.ts';

const tempDir = () => mkdtempSync(join(tmpdir(), 'bitbucket-config-'));

describe('service config store', () => {
  test('round-trips config with owner-only permissions and no token in the public view', () => {
    const root = tempDir();
    const dataDir = join(root, 'data');
    try {
      const store = createConfigStore({ dataDir });
      expect(store.read()).toBeNull();
      expect(store.publicView()).toEqual({ server: '', hasToken: false });
      store.save({ server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa' });
      expect(store.read()).toEqual({ server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa' });
      expect(store.publicView()).toEqual({ server: 'https://example.com/bitbucket', hasToken: true, account: 'Mona Lisa' });
      expect(publicConfig({ server: 'https://example.com', token: 'tok' })).toEqual({ server: 'https://example.com', hasToken: true });
      expect(statSync(join(dataDir, 'settings.json')).mode & 0o777).toBe(0o600);
      expect(statSync(dataDir).mode & 0o777).toBe(0o700);
      expect(readdirSync(dataDir)).toEqual(['settings.json']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('handles missing data folder, invalid JSON, invalid fields and bad file permissions gracefully', () => {
    expect(() => createConfigStore({ dataDir: '' }).save({ server: 'https://example.com', token: 'tok' })).toThrow(ForwardError);
    expect(createConfigStore({ dataDir: '' }).read()).toBeNull();
    const root = tempDir();
    try {
      const path = join(root, 'settings.json');
      for (const content of ['{broken', 'null', '[]', JSON.stringify({ server: 'http://example.com', token: 'tok' }), JSON.stringify({ server: 'https://example.com', token: '   ' })]) {
        writeFileSync(path, content);
        expect(createConfigStore({ dataDir: root }).read()).toBeNull();
      }
      writeFileSync(path, JSON.stringify({ server: 'https://example.com/bitbucket/', token: 'tok', account: '' }));
      expect(createConfigStore({ dataDir: root }).read()).toEqual({ server: 'https://example.com/bitbucket', token: 'tok' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('probes the token owner from X-AUSERNAME and falls back to the login when lookup fails', async () => {
    const calls: ForwardInput[] = [];
    const store = createConfigStore({
      dataDir: '',
      forward: async (input) => {
        calls.push(input);
        if (input.path.endsWith('/application-properties')) {
          return input.token === 'bad'
            ? { status: 401, body: '{}' }
            : { status: 200, body: '{}', headers: { 'x-ausername': 'mona' } };
        }
        if (input.token === 'plain') return { status: 404, body: '{}' };
        return { status: 200, body: JSON.stringify({ displayName: 'Mona Lisa' }) };
      },
    });
    expect(await store.probe('https://example.com', 'good')).toBe('Mona Lisa');
    expect(calls[1]?.path).toBe('/rest/api/1.0/users/mona');
    expect(await store.probe('https://example.com', 'plain')).toBe('mona');
    await expect(store.probe('https://example.com', 'bad')).rejects.toMatchObject({ code: 'NO_USER', status: 401 });
  });
});
