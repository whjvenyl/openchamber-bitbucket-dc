import { describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { BitbucketError } from '../core.ts';
import { connectServer, readServerConfig } from './server-config.ts';
import { parseServiceJson, serviceFailure, serviceJson, serviceRequest } from './service-transport.ts';

const host = (response: { status: number; body: string }) => {
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  const client = {
    serviceRequest: async (request: { method: string; path: string; body?: string }) => {
      calls.push(request);
      return response;
    },
  } as unknown as HostClient;
  return { client, calls };
};

describe('service transport', () => {
  test('serializes string and object bodies and keeps the method and path', async () => {
    const app = host({ status: 200, body: '{}' });
    await serviceRequest(app.client, { method: 'POST', path: '/work-status', body: { action: 'ping' } });
    await serviceRequest(app.client, { method: 'POST', path: '/source-control', body: '{"raw":true}' });
    await serviceRequest(app.client, { method: 'GET', path: '/health' });
    expect(app.calls).toEqual([
      { method: 'POST', path: '/work-status', body: '{"action":"ping"}' },
      { method: 'POST', path: '/source-control', body: '{"raw":true}' },
      { method: 'GET', path: '/health', body: undefined },
    ]);
  });

  test('maps service error envelopes and fallback messages', () => {
    const parsed = serviceFailure({ status: 409, body: JSON.stringify({ error: { code: 'NOT_CONFIGURED', message: 'Set up first' } }) }, 'fallback');
    expect(parsed).toMatchObject({ message: 'Set up first', status: 409, code: 'NOT_CONFIGURED' });
    expect(serviceFailure({ status: 500, body: 'not json' }, 'fallback').message).toBe('fallback');
    expect(serviceFailure({ status: 401, body: JSON.stringify({ error: {} }) }, 'fallback')).toMatchObject({ message: 'fallback', status: 401, code: 'REQUEST_FAILED' });
  });

  test('parses JSON or throws a readable error', async () => {
    const ok = host({ status: 200, body: '{"value":1}' });
    expect(await serviceJson<{ value: number }>(ok.client, { method: 'POST', path: '/work-status' }, 'fallback')).toEqual({ value: 1 });
    expect(() => parseServiceJson({ status: 200, body: '{bad' }, 'fallback')).toThrow(BitbucketError);
    const bad = host({ status: 502, body: JSON.stringify({ error: { code: 'UNREACHABLE', message: 'down' } }) });
    await expect(serviceJson(bad.client, { method: 'POST', path: '/work-status' }, 'fallback')).rejects.toMatchObject({
      message: 'down', status: 502, code: 'UNREACHABLE',
    });
  });

  test('rejects malformed server config answers', async () => {
    const malformed = host({ status: 200, body: JSON.stringify({ server: 5, hasToken: 'yes' }) });
    await expect(readServerConfig(malformed.client)).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
    const empty = host({ status: 200, body: 'null' });
    await expect(readServerConfig(empty.client)).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' });
  });

  test('reads and saves server config through the shared transport', async () => {
    const read = host({ status: 200, body: JSON.stringify({ server: 'https://example.com', hasToken: true, account: 'Mona' }) });
    expect(await readServerConfig(read.client)).toEqual({ server: 'https://example.com', hasToken: true, account: 'Mona' });
    expect(read.calls[0]).toEqual({ method: 'POST', path: '/work-status', body: '{"action":"config"}' });

    const save = host({ status: 200, body: JSON.stringify({ server: 'https://example.com', hasToken: true }) });
    await connectServer(save.client, { server: 'https://example.com', token: 'tok' });
    expect(save.calls[0]).toEqual({
      method: 'POST',
      path: '/work-status',
      body: JSON.stringify({ action: 'connect', server: 'https://example.com', token: 'tok' }),
    });
  });
});
