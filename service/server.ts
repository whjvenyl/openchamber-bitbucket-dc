import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import type { ConfigStore } from './config.ts';
import type { PanelHandler } from './panel-api.ts';
import type { ImageInput, ImageResult } from './images.ts';
import { ForwardError, normalizeServer, type ForwardInput, type ForwardResult } from './proxy.ts';

// Service host for self-hosted Bitbucket Data Center. The sandboxed page
// cannot reach a server the user types, so it posts each API call here; this
// process owns the server URL and HTTP access token, tests them when the user
// connects, and calls only that origin. API calls do not follow redirects;
// image fetches follow only redirects that stay on that origin.

/** A call is a small JSON document; a diff answer is the large side. */
export const MAX_BODY = 512 * 1024;

type Payload = {
  origin?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path?: string;
  query?: Record<string, string>;
  accept?: string;
  body?: string;
};

export type ServiceServerOptions = {
  token: string;
  host: { emit(topic: string): Promise<unknown> };
  config: ConfigStore;
  forward: (input: ForwardInput) => Promise<ForwardResult>;
  fetchImage: (input: ImageInput) => Promise<ImageResult>;
  handleSourceControl: (body: string) => Promise<unknown | null>;
  panel: PanelHandler;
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

export const createServiceServer = ({ token, host, config, forward, fetchImage, handleSourceControl, panel }: ServiceServerOptions): Server => {
  const configured = () => {
    const stored = config.read();
    if (!stored) throw new ForwardError('Set the server URL and HTTP access token in the Bitbucket DC panel.', 'NOT_CONFIGURED', 409);
    return stored;
  };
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
    if (request.method === 'GET' && request.url === '/config') {
      answer(response, 200, config.publicView());
      return;
    }
    if (request.method === 'PUT' && request.url === '/config') {
      try {
        const input = JSON.parse(await readBody(request)) as { server?: string; token?: string };
        const current = config.read();
        const server = normalizeServer(input.server);
        const accessToken = input.token?.trim() || current?.token || '';
        if (!server || !accessToken) throw new ForwardError('Enter the server URL and HTTP access token.', 'NOT_CONFIGURED', 409);
        const account = await config.probe(server, accessToken);
        config.save({ server, token: accessToken, account });
        await host.emit('config-changed').catch(() => {});
        answer(response, 200, config.publicView());
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof SyntaxError) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
          return;
        }
        answer(response, 502, { error: { code: 'UNREACHABLE', message: 'The Bitbucket Data Center server could not be reached.' } });
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/image') {
      try {
        const input = JSON.parse(await readBody(request)) as { url?: string };
        const settings = configured();
        const image = await fetchImage({ server: settings.server, token: settings.token, url: input.url ?? '' });
        answer(response, 200, image);
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof SyntaxError) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
          return;
        }
        answer(response, 502, { error: { code: 'IMAGE_FAILED', message: 'The image could not be loaded.' } });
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
    if (request.method === 'POST' && request.url === '/panel') {
      try {
        const input = JSON.parse(await readBody(request)) as Parameters<PanelHandler>[0];
        answer(response, 200, await panel(input));
      } catch (error) {
        if (error instanceof ForwardError) {
          answer(response, error.status, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof SyntaxError) {
          answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
          return;
        }
        answer(response, 502, { error: { code: 'REQUEST_FAILED', message: 'The Bitbucket DC service could not complete the panel request.' } });
      }
      return;
    }
    if (request.method !== 'POST' || request.url !== '/request') {
      answer(response, 404, { error: { code: 'NOT_FOUND', message: 'Only GET/PUT /config, POST /request, POST /image, POST /source-control and POST /panel exist.' } });
      return;
    }

    try {
      const payload = JSON.parse(await readBody(request)) as Payload;
      const settings = configured();
      if (normalizeServer(payload.origin) !== settings.server) {
        throw new ForwardError('The server URL changed; reopen the panel.', 'SERVER_CHANGED', 409);
      }
      const result = await forward({
        server: settings.server,
        token: settings.token,
        method: payload.method ?? 'GET',
        path: payload.path ?? '',
        query: payload.query,
        accept: payload.accept,
        body: payload.body,
      });
      answer(response, 200, result);
    } catch (error) {
      if (error instanceof ForwardError) {
        answer(response, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof SyntaxError) {
        answer(response, 400, { error: { code: 'BAD_REQUEST', message: 'The request is not JSON.' } });
        return;
      }
      answer(response, 502, { error: { code: 'UNREACHABLE', message: 'The Bitbucket Data Center server could not be reached.' } });
    }
  });
};
