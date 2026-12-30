import { describe, expect, test } from 'bun:test';
import { request as httpRequest, type Server } from 'node:http';

import { ForwardError } from './connection/proxy.ts';
import { createServiceServer, type ServiceServerOptions } from './server.ts';

const serviceToken = 'svc-tok';
const auth = { authorization: `Bearer ${serviceToken}` };

type Options = Partial<Pick<ServiceServerOptions,
  | 'handleSourceControl'
  | 'workStatus'
  | 'waits'
  | 'mentions'
  | 'bodyTimeoutMs'
  | 'workStatusTimeoutMs'
  | 'directTimeoutMs'
  | 'sourceControlTimeoutMs'
>>;

const start = async (options: Options = {}) => {
  const server: Server = createServiceServer({
    token: serviceToken,
    handleSourceControl: options.handleSourceControl ?? (async () => ({ ok: true, data: {} })),
    workStatus: options.workStatus ?? (async () => ({ ok: true })),
    waits: options.waits ?? (async () => ({ status: 200, body: { ok: true } })),
    mentions: options.mentions ?? (async () => ({ status: 200, body: { items: [] } })),
    bodyTimeoutMs: options.bodyTimeoutMs,
    workStatusTimeoutMs: options.workStatusTimeoutMs,
    directTimeoutMs: options.directTimeoutMs,
    sourceControlTimeoutMs: options.sourceControlTimeoutMs,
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
    base,
    request,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
};

describe('host service server', () => {
  test('requires the service token and serves only health, source-control and service routes', async () => {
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

  test('routes mention search and resolve through the mentions handler', async () => {
    const calls: Array<{ path: string; body: string }> = [];
    const app = await start({
      mentions: async (path, body) => {
        calls.push({ path, body });
        if (path.endsWith('/resolve')) return { status: 200, body: { text: 'resolved' } };
        return { status: 200, body: { items: [] } };
      },
    });
    try {
      const search = await app.request('/mentions/search', { method: 'POST', headers: auth, body: '{"query":"fix"}' });
      expect(search.status).toBe(200);
      expect(await search.json()).toEqual({ items: [] });
      const resolve = await app.request('/mentions/resolve', { method: 'POST', headers: auth, body: '{"id":"PROJ/repo#1"}' });
      expect(resolve.status).toBe(200);
      expect(await resolve.json()).toEqual({ text: 'resolved' });
      expect(calls).toEqual([
        { path: '/mentions/search', body: '{"query":"fix"}' },
        { path: '/mentions/resolve', body: '{"id":"PROJ/repo#1"}' },
      ]);
    } finally {
      await app.close();
    }
  });

  test('routes wait requests through the wait handler', async () => {
    const calls: Array<{ path: string; body: string }> = [];
    const app = await start({
      waits: async (path, body) => {
        calls.push({ path, body });
        if (path.endsWith('/check')) return { status: 200, body: { results: [] } };
        if (path.endsWith('/start')) return { status: 200, body: { ok: true } };
        return { status: 200, body: {} };
      },
    });
    try {
      const startResponse = await app.request('/waits/start', { method: 'POST', headers: auth, body: '{"v":1}' });
      expect(startResponse.status).toBe(200);
      expect(await startResponse.json()).toEqual({ ok: true });
      const checkResponse = await app.request('/waits/check', { method: 'POST', headers: auth, body: '{"v":1}' });
      expect(checkResponse.status).toBe(200);
      expect(await checkResponse.json()).toEqual({ results: [] });
      const stopResponse = await app.request('/waits/stop', { method: 'POST', headers: auth, body: '{"v":1}' });
      expect(stopResponse.status).toBe(200);
      expect(await stopResponse.json()).toEqual({});
      expect(calls).toEqual([
        { path: '/waits/start', body: '{"v":1}' },
        { path: '/waits/check', body: '{"v":1}' },
        { path: '/waits/stop', body: '{"v":1}' },
      ]);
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

  test('routes provider-backed service actions and maps errors', async () => {
    const requests: unknown[] = [];
    const app = await start({
      workStatus: async (request) => {
        requests.push(request);
        if (request.action === 'bad') throw new ForwardError('No repository', 'BAD_REQUEST', 400);
        if (request.action === 'boom') throw new Error('unexpected');
        if (request.action === 'syntax') throw new SyntaxError('unexpected');
        return { ok: true, action: request.action };
      },
    });
    try {
      const ok = await app.request('/work-status', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'ping' }) });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, action: 'ping' });
      expect(requests[0]).toEqual({ action: 'ping' });
      const bad = await app.request('/work-status', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'bad' }) });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'No repository' } });
      const malformed = await app.request('/work-status', { method: 'POST', headers: auth, body: '{bad' });
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
      for (const body of ['null', '[]', '5']) {
        const notObject = await app.request('/work-status', { method: 'POST', headers: auth, body });
        expect(notObject.status).toBe(400);
        expect(await notObject.json()).toEqual({
          error: { code: 'BAD_REQUEST', message: 'The request is not a JSON object.' },
        });
      }
      const boom = await app.request('/work-status', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'boom' }) });
      expect(boom.status).toBe(502);
      expect(await boom.json()).toMatchObject({ error: { code: 'REQUEST_FAILED' } });
      const syntax = await app.request('/work-status', { method: 'POST', headers: auth, body: JSON.stringify({ action: 'syntax' }) });
      expect(syntax.status).toBe(502);
      expect(await syntax.json()).toMatchObject({ error: { code: 'REQUEST_FAILED' } });
    } finally {
      await app.close();
    }
  });

  test('rejects payloads over the body limit on every service route', async () => {
    const app = await start();
    try {
      for (const path of ['/work-status', '/mentions/search', '/source-control']) {
        const response = await app.request(path, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ action: 'ping', pad: 'x'.repeat(600 * 1024) }),
        });
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large.' },
        });
      }
    } finally {
      await app.close();
    }
  });

  test('times out hanging mentions and waits handlers', async () => {
    const mentions = await start({
      directTimeoutMs: 100,
      mentions: async () => new Promise(() => {}),
    });
    const waits = await start({
      directTimeoutMs: 100,
      waits: async () => new Promise(() => {}),
    });
    try {
      const mentionResponse = await mentions.request('/mentions/search', { method: 'POST', headers: auth, body: '{}' });
      expect(mentionResponse.status).toBe(504);
      expect(await mentionResponse.json()).toEqual({
        error: { code: 'TIMEOUT', message: 'The Bitbucket mentions handler did not answer in time.' },
      });
      const waitResponse = await waits.request('/waits/check', { method: 'POST', headers: auth, body: '{}' });
      expect(waitResponse.status).toBe(504);
      expect(await waitResponse.json()).toEqual({
        error: { code: 'TIMEOUT', message: 'The Bitbucket wait handler did not answer in time.' },
      });
    } finally {
      await mentions.close();
      await waits.close();
    }
  });

  test('stays healthy after a client aborts its request body', async () => {
    const app = await start();
    try {
      await new Promise<void>((resolve) => {
        const request = httpRequest(`${app.base}/work-status`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
        }, () => {});
        request.on('error', () => {});
        request.write('{"action":');
        setTimeout(() => {
          request.destroy();
          resolve();
        }, 20);
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const health = await app.request('/health', { headers: auth });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  test('times out hanging route handlers and source-control calls', async () => {
    const work = await start({
      workStatusTimeoutMs: 100,
      workStatus: async () => new Promise(() => {}),
    });
    const source = await start({
      sourceControlTimeoutMs: 100,
      handleSourceControl: async () => new Promise(() => {}),
    });
    try {
      const workResponse = await work.request('/work-status', { method: 'POST', headers: auth, body: '{}' });
      expect(workResponse.status).toBe(504);
      expect(await workResponse.json()).toEqual({
        error: { code: 'TIMEOUT', message: 'Bitbucket did not answer in time.' },
      });
      const sourceResponse = await source.request('/source-control', { method: 'POST', headers: auth, body: '{}' });
      expect(sourceResponse.status).toBe(200);
      expect(await sourceResponse.json()).toEqual({
        ok: false,
        error: { message: 'Bitbucket did not answer in time.', status: 504, code: 'TIMEOUT' },
      });
    } finally {
      await work.close();
      await source.close();
    }
  });

  test('times out a request body that never finishes', async () => {
    const app = await start({ bodyTimeoutMs: 100 });
    try {
      const result = await new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        const request = httpRequest(`${app.base}/work-status`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
        }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            try {
              resolve({
                status: response.statusCode ?? 0,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
              });
            } catch (error) {
              reject(error);
            }
          });
        });
        request.on('error', () => {});
        request.write('{"action":');
      });
      expect(result.status).toBe(408);
      expect(result.body).toEqual({ error: { code: 'REQUEST_TIMEOUT', message: 'The request did not arrive in time.' } });
    } finally {
      await app.close();
    }
  });
});
