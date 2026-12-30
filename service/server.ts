import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { MENTIONS_RESOLVE_PATH, MENTIONS_SEARCH_PATH, WAITS_CHECK_PATH, WAITS_START_PATH, WAITS_STOP_PATH } from '@openchamber/sdk';

import type { MentionsHandler } from './agent/mentions.ts';
import type { WorkStatusHandler } from './work-status/api.ts';
import type { WaitHandler } from './agent/waits.ts';
import { ForwardError } from './connection/proxy.ts';

// Service host for self-hosted Bitbucket Data Center. The sandboxed page
// cannot reach a server the user types, so it posts each Work Status call
// here; the service handler owns the server URL, HTTP access token, config,
// images and provider-backed actions. The host drives /source-control with a
// per-call handle.

/** A call is a small JSON document; a diff answer is the large side. */
export const MAX_BODY = 512 * 1024;

export type ServiceServerOptions = {
  token: string;
  handleSourceControl: (body: string) => Promise<unknown | null>;
  workStatus: WorkStatusHandler;
  waits: WaitHandler;
  mentions: MentionsHandler;
};

const answer = (response: ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  response.end(text);
};

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped = false;
    request.on('data', (chunk: Buffer) => {
      if (stopped) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        stopped = true;
        chunks.length = 0;
        reject(new ForwardError('The request is too large.', 'BAD_REQUEST', 413));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!stopped) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', (error) => {
      if (!stopped) reject(error);
    });
  });

export const createServiceServer = ({ token, handleSourceControl, workStatus, waits, mentions }: ServiceServerOptions): Server => {
  const authorized = (request: IncomingMessage) => token !== '' && request.headers.authorization === `Bearer ${token}`;

  return createServer(async (request, response) => {
    if (!authorized(request)) {
      answer(response, 401, { error: { code: 'UNAUTHORIZED', message: 'The service token is missing.' } });
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      answer(response, 200, { ok: true });
      return;
    }
    if (request.method === 'POST' && (request.url === MENTIONS_SEARCH_PATH || request.url === MENTIONS_RESOLVE_PATH)) {
      try {
        const reply = await mentions(request.url, await readBody(request));
        answer(response, reply.status, reply.body);
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        answer(response, 500, { error: 'The Bitbucket Data Center mentions handler failed.' });
      }
      return;
    }
    if (request.method === 'POST' && (request.url === WAITS_START_PATH || request.url === WAITS_CHECK_PATH || request.url === WAITS_STOP_PATH)) {
      try {
        const reply = await waits(request.url, await readBody(request));
        answer(response, reply.status, reply.body);
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        answer(response, 500, { error: 'The Bitbucket Data Center wait handler failed.' });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/source-control') {
      try {
        const result = await handleSourceControl(await readBody(request));
        if (!result) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not a source-control call.' } });
          return;
        }
        answer(response, 200, result);
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        answer(response, 200, { ok: false, error: { message: 'The source-control provider failed unexpectedly.', status: 500 } });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/work-status') {
      try {
        const input = JSON.parse(await readBody(request)) as Parameters<WorkStatusHandler>[0];
        answer(response, 200, await workStatus(input));
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof SyntaxError) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
          return;
        }
        answer(response, 502, { error: { code: 'REQUEST_FAILED', message: 'The Bitbucket Data Center service could not complete the request.' } });
      }
      return;
    }
    answer(response, 404, { error: { code: 'NOT_FOUND', message: 'Only GET /health, POST /source-control, POST /work-status, POST /waits/* and POST /mentions/* exist.' } });
  });
};
