import { describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';

import { ForwardError } from './proxy.ts';
import { createServiceServer, type ServiceServerOptions } from './server.ts';

const serviceToken = 'svc-tok';
const auth = { authorization: `Bearer ${serviceToken}` };

type Options = {
  handleSourceControl?: ServiceServerOptions['handleSourceControl'];
  panel?: ServiceServerOptions['panel'];
};

const start = async (options: Options = {}) => {
  const server: Server = createServiceServer({
    token: serviceToken,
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
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

describe('host service server', () => {
  test('requires the service token and serves only health, source-control and panel routes', async () => {
    const app = await start();
    try {
      const denied = await app.request('/health');
      expect(denied.status).toBe(401);
      expect(await denied.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
      const health = await app.request('/health', { headers: auth });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
      for (const [path, method] of [['/config', 'GET'], ['/image', 'POST'], ['/missing', 'GET']] as const) {
        const response = await app.request(path, { method, headers: auth });
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
      }
    } finally {
      await app.close();
    }
  });

  test('proxies source-control requests with their error envelopes', async () => {
    const app = await start({
      handleSourceControl: async (body) => {
        if (body === '') return null;
        if (body === 'boom') throw new Error('unexpected');
        return { ok: true, data: { echo: body } };
      },
    });
    try {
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
      const response = await app.request('/panel', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ action: 'ping', pad: 'x'.repeat(600 * 1024) }),
      });
      expect(response.status).toBe(413);
    } finally {
      await app.close();
    }
  });
});
