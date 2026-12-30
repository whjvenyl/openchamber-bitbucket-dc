import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { request as httpsRequest } from 'node:https';

import { ForwardError, MAX_ANSWER, forward, isApiPath, normalizeServer } from './proxy.ts';

type Scenario = {
  status?: number;
  headers?: Record<string, string>;
  chunks?: string[];
  hang?: boolean;
  requestError?: boolean;
};

type Call = { url: URL; method: string; headers: Record<string, string>; body: string };

const fakeRequest = (scenario: Scenario = {}, calls: Call[] = []) => ((url: URL, options: Record<string, unknown>, callback: (response: IncomingMessage) => void) => {
  const req = new EventEmitter() as EventEmitter & { write: (chunk: string) => void; end: () => void; destroy: () => void };
  const call: Call = {
    url: new URL(String(url)),
    method: String(options.method),
    headers: options.headers as Record<string, string>,
    body: '',
  };
  calls.push(call);
  req.write = (chunk: string) => {
    call.body += chunk;
  };
  req.destroy = () => {
    queueMicrotask(() => req.emit('close'));
  };
  req.end = () => {
    if (scenario.hang) return;
    queueMicrotask(() => {
      if (scenario.requestError) {
        req.emit('error', new Error('socket failed'));
        req.emit('close');
        return;
      }
      const response = new EventEmitter() as EventEmitter & {
        statusCode: number;
        headers: Record<string, string>;
        destroy: () => void;
      };
      response.statusCode = scenario.status ?? 200;
      response.headers = scenario.headers ?? {};
      response.destroy = () => {
        response.emit('close');
      };
      callback(response as unknown as IncomingMessage);
      for (const chunk of scenario.chunks ?? []) response.emit('data', Buffer.from(chunk));
      response.emit('end');
      queueMicrotask(() => req.emit('close'));
    });
  };
  return req as unknown as ClientRequest;
}) as unknown as typeof httpsRequest;

const failure = async (promise: Promise<unknown>): Promise<ForwardError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ForwardError) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
};

describe('source-control proxy', () => {
  test('normalizes https server URLs and keeps a context path', () => {
    expect(normalizeServer(' https://example.com/bitbucket/ ')).toBe('https://example.com/bitbucket');
    expect(normalizeServer('https://example.com')).toBe('https://example.com');
    expect(normalizeServer('http://example.com')).toBe('');
    expect(normalizeServer('https://user:' + 'pw' + '@example.com/bitbucket')).toBe('');
    expect(normalizeServer('https://example.com/bitbucket?x=1')).toBe('');
    expect(normalizeServer('https://example.com/bitbucket#frag')).toBe('');
    expect(normalizeServer('not a url')).toBe('');
    expect(normalizeServer(undefined)).toBe('');
  });

  test('allows only Bitbucket REST paths', () => {
    expect(isApiPath('/rest/api/1.0/projects/PROJ/repos/repo')).toBe(true);
    expect(isApiPath('/rest/build-status/1.0/commits/abc')).toBe(true);
    expect(isApiPath('/rest/api/1.0/../admin')).toBe(false);
    expect(isApiPath('/rest/api/1.0/%2e%2e/admin')).toBe(false);
    expect(isApiPath('/rest/api/1.0/a//b')).toBe(false);
    expect(isApiPath('/rest/api/1.0/a\\b')).toBe(false);
    expect(isApiPath('/rest/api/1.0/a b')).toBe(false);
    expect(isApiPath('/rest/%E0%A4%A')).toBe(false);
    expect(isApiPath('/plugins/servlet/foo')).toBe(false);
    expect(isApiPath('rest/api/1.0/users')).toBe(false);
  });

  test('forwards the token, query and JSON body and relays X-AUSERNAME on success', async () => {
    const calls: Call[] = [];
    const result = await forward({
      server: 'https://example.com/bitbucket',
      token: 'secret',
      method: 'POST',
      path: '/rest/api/1.0/projects/PROJ/repos/repo/pull-requests',
      query: { state: 'OPEN' },
      accept: 'application/json',
      body: '{"title":"Hello"}',
    }, { request: fakeRequest({ headers: { 'x-ausername': 'mona' } }, calls) });
    expect(result).toEqual({ status: 200, body: '', headers: { 'x-ausername': 'mona' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      headers: {
        authorization: 'Bearer secret',
        accept: 'application/json',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength('{"title":"Hello"}')),
      },
      body: '{"title":"Hello"}',
    });
    expect(calls[0]!.url.href).toBe('https://example.com/bitbucket/rest/api/1.0/projects/PROJ/repos/repo/pull-requests?state=OPEN');
  });

  test('returns non-2xx answers without relaying headers and rejects network failures', async () => {
    const failed = await forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }, { request: fakeRequest({ status: 403, headers: { 'x-ausername': 'mona' }, chunks: ['{"errors":[]}'] }) });
    expect(failed).toEqual({ status: 403, body: '{"errors":[]}' });
    const unreachable = await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }, { request: fakeRequest({ requestError: true }) }));
    expect(unreachable).toMatchObject({ code: 'UNREACHABLE', status: 502 });
  });

  test('rejects bad paths, methods, off-origin paths and responses that are too large', async () => {
    expect(await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/admin',
    }))).toMatchObject({ code: 'BAD_PATH', status: 400 });
    expect(await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'PATCH' as never,
      path: '/rest/api/1.0/users',
    }))).toMatchObject({ code: 'BAD_METHOD', status: 400 });
    expect(await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }, { request: fakeRequest({ headers: { 'content-length': String(MAX_ANSWER + 1) } }) }))).toMatchObject({ code: 'RESPONSE_TOO_LARGE', status: 502 });
    expect(await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }, { request: fakeRequest({ chunks: ['x'.repeat(MAX_ANSWER + 1)] }) }))).toMatchObject({ code: 'RESPONSE_TOO_LARGE', status: 502 });
  });

  test('rejects an invalid configured server URL', async () => {
    const invalid = await failure(forward({
      server: 'not a url',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }));
    expect(invalid).toMatchObject({ code: 'BAD_SERVER', status: 400 });
  });

  test('times out a hanging request', async () => {
    const timedOut = await failure(forward({
      server: 'https://example.com',
      token: 'secret',
      method: 'GET',
      path: '/rest/api/1.0/users',
    }, { request: fakeRequest({ hang: true }), timeoutMs: 5 }));
    expect(timedOut).toMatchObject({ code: 'TIMEOUT', status: 504 });
  });
});
