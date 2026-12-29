import { describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';

import { publicConfig, type ConfigStore, type StoredConfig } from './config.ts';
import { ForwardError, type ForwardInput } from './proxy.ts';
import { createServiceServer, type ServiceServerOptions } from './server.ts';

const serviceToken = 'svc-tok';
const auth = { authorization: `Bearer ${serviceToken}` };

type Options = {
  stored?: StoredConfig | null;
  probe?: (server: string, token: string) => Promise<string>;
  forward?: (input: ForwardInput) => Promise<{ status: number; body: string }>;
  fetchImage?: ServiceServerOptions['fetchImage'];
  handleSourceControl?: ServiceServerOptions['handleSourceControl'];
  panel?: ServiceServerOptions['panel'];
};

const start = async (options: Options = {}) => {
  let stored = options.stored === undefined
    ? { server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa' }
    : options.stored;
  const saves: StoredConfig[] = [];
  const events: string[] = [];
  const forwarded: ForwardInput[] = [];
  const config: ConfigStore = {
    read: () => stored,
    publicView: () => publicConfig(stored),
    save: (next) => {
      saves.push(next);
      stored = next;
    },
    probe: options.probe ?? (async () => 'Mona Lisa'),
  };
  const server: Server = createServiceServer({
    token: serviceToken,
    host: { emit: async (topic) => { events.push(topic); } },
    config,
    forward: async (input) => {
      forwarded.push(input);
      return options.forward ? options.forward(input) : { status: 200, body: '{"ok":true}' };
    },
    fetchImage: options.fetchImage ?? (async () => ({ dataUrl: 'data:image/png;base64,cG5n' })),
    handleSourceControl: options.handleSourceControl ?? (async () => ({ ok: true, data: {} })),
    panel: options.panel ?? (async () => ({ ok: true })),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  const base = `http://127.0.0.1:${address.port}`;
  const request = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, {
    ...init,
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  return {
    request,
    saves,
    events,
    forwarded,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

describe('host service server', () => {
  test('requires the service token and serves health, config and 404s', async () => {
    const app = await start();
    try {
      const denied = await app.request('/health');
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
      const health = await app.request('/health', { headers: auth });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
      const config = await app.request('/config', { headers: auth });
      expect(await config.json()).toEqual({ server: 'https://example.com/bitbucket', hasToken: true, account: 'Mona Lisa' });
      const missing = await app.request('/missing', { headers: auth });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    } finally {
      await app.close();
    }
  });

  test('validates and saves config after probing the account', async () => {
    const app = await start({ stored: null });
    try {
      const malformed = await app.request('/config', { method: 'PUT', headers: auth, body: '{bad' });
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      const invalid = await app.request('/config', { method: 'PUT', headers: auth, body: JSON.stringify({ server: 'http://example.com', token: 'tok' }) });
      expect(invalid.status).toBe(409);
      expect(await invalid.json()).toMatchObject({ error: { code: 'NOT_CONFIGURED' } });
      const saved = await app.request('/config', {
        method: 'PUT',
        headers: auth,
        body: JSON.stringify({ server: 'https://example.com/bitbucket/', token: ' tok ' }),
      });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ server: 'https://example.com/bitbucket', hasToken: true, account: 'Mona Lisa' });
      expect(app.saves).toEqual([{ server: 'https://example.com/bitbucket', token: 'tok', account: 'Mona Lisa' }]);
      expect(app.events).toEqual(['config-changed']);
    } finally {
      await app.close();
    }
  });

  test('forwards panel requests only for the configured origin and maps errors', async () => {
    const app = await start({
      forward: async (input) => {
        if (input.path.endsWith('/fail')) throw new ForwardError('too big', 'RESPONSE_TOO_LARGE', 502);
        return { status: 200, body: JSON.stringify({ path: input.path }), headers: {} };
      },
    });
    try {
      const changed = await app.request('/request', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ origin: 'https://other.example.com/bitbucket', path: '/rest/api/1.0/users' }),
      });
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ error: { code: 'SERVER_CHANGED' } });
      const bad = await app.request('/request', { method: 'POST', headers: auth, body: '{bad' });
      expect(bad.status).toBe(400);
      const ok = await app.request('/request', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          origin: 'https://example.com/bitbucket',
          method: 'POST',
          path: '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests',
          query: { state: 'OPEN' },
          body: '{}',
        }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ status: 200, headers: {}, body: '{"path":"/rest/api/1.0/projects/PROJ/repos/repo/pull-requests"}' });
      expect(app.forwarded[0]).toMatchObject({
        server: 'https://example.com/bitbucket',
        token: 'tok',
        method: 'POST',
        path: '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests',
        query: { state: 'OPEN' },
      });
      const failed = await app.request('/request', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ origin: 'https://example.com/bitbucket', path: '/rest/api/1.0/fail' }),
      });
      expect(failed.status).toBe(502);
      expect(await failed.json()).toMatchObject({ error: { code: 'RESPONSE_TOO_LARGE' } });
    } finally {
      await app.close();
    }
  });

  test('proxies images and source-control requests with their error envelopes', async () => {
    const calls: unknown[] = [];
    const app = await start({
      fetchImage: async (input) => {
        calls.push(input);
        if (input.url.endsWith('/bad')) throw new ForwardError('not an image', 'NOT_IMAGE', 415);
        if (input.url.endsWith('/boom')) throw new Error('unexpected');
        return { dataUrl: 'data:image/png;base64,cG5n' };
      },
      handleSourceControl: async (body) => {
        if (body === '') return null;
        if (body === 'boom') throw new Error('unexpected');
        return { ok: true, data: { echo: body } };
      },
    });
    try {
      const image = await app.request('/image', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ url: 'https://example.com/bitbucket/raw/a.png' }),
      });
      expect(image.status).toBe(200);
      expect(await image.json()).toEqual({ dataUrl: 'data:image/png;base64,cG5n' });
      expect(calls[0]).toEqual({ server: 'https://example.com/bitbucket', token: 'tok', url: 'https://example.com/bitbucket/raw/a.png' });
      const notImage = await app.request('/image', { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://example.com/bitbucket/bad' }) });
      expect(notImage.status).toBe(415);
      expect(await notImage.json()).toMatchObject({ error: { code: 'NOT_IMAGE' } });
      const boomImage = await app.request('/image', { method: 'POST', headers: auth, body: JSON.stringify({ url: 'https://example.com/bitbucket/boom' }) });
      expect(boomImage.status).toBe(502);
      expect(await boomImage.json()).toMatchObject({ error: { code: 'IMAGE_FAILED' } });

      const source = await app.request('/source-control', { method: 'POST', headers: auth, body: 'payload' });
      expect(source.status).toBe(200);
      expect(await source.json()).toEqual({ ok: true, data: { echo: 'payload' } });
      const rejected = await app.request('/source-control', { method: 'POST', headers: auth, body: '' });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      const crashed = await app.request('/source-control', { method: 'POST', headers: auth, body: 'boom' });
      expect(crashed.status).toBe(200);
      expect(await crashed.json()).toEqual({ ok: false, error: { message: 'The source-control provider failed unexpectedly.', status: 500 } });
    } finally {
      await app.close();
    }
  });

  test('routes provider-backed panel actions and maps errors', async () => {
    const requests: unknown[] = [];
    const app = await start({
      panel: async (request) => {
        requests.push(request);
        if (request.action === 'bad') throw new ForwardError('No repository', 'BAD_REQUEST', 400);
        if (request.action === 'boom') throw new Error('unexpected');
        return { ok: true, action: request.action };
      },
    });
    try {
      const ok = await app.request('/panel', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'ping' }) });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, action: 'ping' });
      expect(requests[0]).toEqual({ action: 'ping' });
      const bad = await app.request('/panel', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'bad' }) });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      const malformed = await app.request('/panel', { method: 'POST', headers: auth, body: '{bad' });
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      const boom = await app.request('/panel', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'boom' }) });
      expect(boom.status).toBe(502);
      expect(await boom.json()).toMatchObject({ error: { code: 'REQUEST_FAILED' } });
    } finally {
      await app.close();
    }
  });

  test('rejects payloads over the body limit', async () => {
    const app = await start();
    try {
      const response = await app.request('/request', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ origin: 'https://example.com/bitbucket', path: '/rest/api/1.0/users', body: 'x'.repeat(600 * 1024) }),
      });
      expect(response.status).toBe(413);
    } finally {
      await app.close();
    }
  });
});
