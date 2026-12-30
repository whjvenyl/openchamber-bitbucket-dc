import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { MENTIONS_RESOLVE_PATH, MENTIONS_SEARCH_PATH, WAITS_CHECK_PATH, WAITS_START_PATH, WAITS_STOP_PATH } from '@openchamber/sdk';

import type { MentionsHandler } from './agent/mentions.ts';
import type { WorkStatusHandler } from './work-status/api.ts';
import type { WaitHandler } from './agent/waits.ts';
import { ForwardError } from './connection/proxy.ts';
import { OperationTimeoutError, withDeadline, withTimeout } from './util/timeout.ts';

// Service host for self-hosted Bitbucket Data Center. The sandboxed page
// cannot reach a server the user types, so it posts each Work Status call
// here; the service handler owns the server URL, HTTP access token, config,
// images and provider-backed actions. The host drives /source-control with a
// per-call handle.

/** A call is a small JSON document; a diff answer is the large side. */
export const MAX_BODY = 512 * 1024;
export const BODY_TIMEOUT_MS = 10_000;
export const WORK_STATUS_TIMEOUT_MS = 19_000;
export const DIRECT_ROUTE_TIMEOUT_MS = 19_000;
export const SOURCE_CONTROL_ROUTE_TIMEOUT_MS = 29_000;
const MAX_ERROR = 400;
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;

export type ServiceServerOptions = {
  token: string;
  handleSourceControl: (body: string) => Promise<unknown | null>;
  workStatus: WorkStatusHandler;
  waits: WaitHandler;
  mentions: MentionsHandler;
  bodyTimeoutMs?: number;
  workStatusTimeoutMs?: number;
  directTimeoutMs?: number;
  sourceControlTimeoutMs?: number;
};

type RequestFailure = { status: number; code: string; message: string };
type TaggedError = Error & { status?: number; code?: string };

const answer = (response: ServerResponse, status: number, body: unknown) => {
  if (response.writableEnded || response.destroyed) return;
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  response.end(text);
};

const requestFailure = (error: unknown): RequestFailure | null => {
  if (!(error instanceof Error) || error instanceof ForwardError) return null;
  const status = typeof (error as TaggedError).status === 'number' ? (error as TaggedError).status : 0;
  if (status === 413) return { status, code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large.' };
  if (status === 408) return { status, code: 'REQUEST_TIMEOUT', message: 'The request did not arrive in time.' };
  if (status === 400) return { status, code: 'BAD_REQUEST', message: 'The request was cancelled or invalid.' };
  return null;
};

const readBody = (request: IncomingMessage, timeoutMs: number, maxBytes = MAX_BODY) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (work: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      work();
    };
    const fail = (error: Error) => finish(() => reject(error));
    timer = setTimeout(() => {
      fail(Object.assign(new Error('The request did not arrive in time.'), { status: 408 }));
    }, Math.max(1, timeoutMs));
    request.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        fail(Object.assign(new Error('The request is too large.'), { status: 413 }));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => finish(() => resolve(Buffer.concat(chunks).toString('utf8'))));
    request.on('error', (error) => fail(error));
    request.on('aborted', () => fail(Object.assign(new Error('The request was cancelled.'), { status: 400 })));
    request.on('close', () => {
      if (!settled) fail(Object.assign(new Error('The request was cancelled.'), { status: 400 }));
    });
  });

const answerRequestFailure = (response: ServerResponse, request: IncomingMessage, failure: RequestFailure) => {
  if (failure.status === 408) response.setHeader('connection', 'close');
  answer(response, failure.status, {
    error: {
      code: failure.code,
      message: failure.message.slice(0, MAX_ERROR),
    },
  });
  if (failure.status === 408) response.once('finish', () => request.destroy());
};

const runRoute = <T>(timeoutMs: number, message: string, work: () => Promise<T>): Promise<T> =>
  withDeadline(timeoutMs, () => withTimeout(work(), timeoutMs, message));

export const createServiceServer = ({
  token,
  handleSourceControl,
  workStatus,
  waits,
  mentions,
  bodyTimeoutMs = BODY_TIMEOUT_MS,
  workStatusTimeoutMs = WORK_STATUS_TIMEOUT_MS,
  directTimeoutMs = DIRECT_ROUTE_TIMEOUT_MS,
  sourceControlTimeoutMs = SOURCE_CONTROL_ROUTE_TIMEOUT_MS,
}: ServiceServerOptions): Server => {
  const authorized = (request: IncomingMessage) => token !== '' && request.headers.authorization === `Bearer ${token}`;

  const server = createServer(async (request, response) => {
    if (!authorized(request)) {
      answer(response, 401, { error: { code: 'UNAUTHORIZED', message: 'The service token is missing.' } });
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      answer(response, 200, { ok: true });
      return;
    }
    if (request.method === 'POST' && (request.url === MENTIONS_SEARCH_PATH || request.url === MENTIONS_RESOLVE_PATH)) {
      const path = request.url;
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const reply = await runRoute(directTimeoutMs, 'The Bitbucket mentions handler did not answer in time.', () => mentions(path, body));
        answer(response, reply.status, reply.body);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: 'TIMEOUT', message: 'The Bitbucket mentions handler did not answer in time.' } });
          return;
        }
        answer(response, 500, { error: 'The Bitbucket Data Center mentions handler failed.' });
      }
      return;
    }
    if (request.method === 'POST' && (request.url === WAITS_START_PATH || request.url === WAITS_CHECK_PATH || request.url === WAITS_STOP_PATH)) {
      const path = request.url;
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const reply = await runRoute(directTimeoutMs, 'The Bitbucket wait handler did not answer in time.', () => waits(path, body));
        answer(response, reply.status, reply.body);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: 'TIMEOUT', message: 'The Bitbucket wait handler did not answer in time.' } });
          return;
        }
        answer(response, 500, { error: 'The Bitbucket Data Center wait handler failed.' });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/source-control') {
      try {
        const body = await readBody(request, bodyTimeoutMs);
        const result = await runRoute(
          sourceControlTimeoutMs,
          'Bitbucket did not answer in time.',
          () => handleSourceControl(body),
        );
        if (!result) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not a source-control call.' } });
          return;
        }
        answer(response, 200, result);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 200, { ok: false, error: { message: 'Bitbucket did not answer in time.', status: 504, code: 'TIMEOUT' } });
          return;
        }
        answer(response, 200, { ok: false, error: { message: 'The source-control provider failed unexpectedly.', status: 500 } });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/work-status') {
      try {
        const rawBody = await readBody(request, bodyTimeoutMs);
        let input: Parameters<WorkStatusHandler>[0];
        try {
          const parsed: unknown = JSON.parse(rawBody);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not a JSON object.' } });
            return;
          }
          input = parsed as Parameters<WorkStatusHandler>[0];
        } catch (error) {
          if (error instanceof SyntaxError) {
            answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
            return;
          }
          throw error;
        }
        const result = await runRoute(
          workStatusTimeoutMs,
          'Bitbucket did not answer in time.',
          () => workStatus(input),
        );
        answer(response, 200, result);
      } catch (error) {
        const failed = requestFailure(error);
        if (failed) {
          answerRequestFailure(response, request, failed);
          return;
        }
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof OperationTimeoutError) {
          answer(response, 504, { error: { code: 'TIMEOUT', message: 'Bitbucket did not answer in time.' } });
          return;
        }
        answer(response, 502, { error: { code: 'REQUEST_FAILED', message: 'The Bitbucket Data Center service could not complete the request.' } });
      }
      return;
    }
    answer(response, 404, { error: { code: 'NOT_FOUND', message: 'Only GET /health, POST /source-control, POST /work-status, POST /waits/* and POST /mentions/* exist.' } });
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return server;
};
