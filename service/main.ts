import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServiceHost } from '@openchamber/sdk';
import { publicConfig, probe, readConfig, saveConfig } from './config.ts';
import { ForwardError, forward, normalizeServer } from './proxy.ts';
import { fetchImage } from './images.ts';
import { handleSourceControl } from './source-control/index.ts';

// Host-side service for self-hosted Bitbucket Data Center. The sandboxed page
// cannot reach a server the user types, so it posts each API call here; this
// process owns the server URL and HTTP access token, tests them when the user
// connects, and calls only that origin. API calls do not follow redirects;
// image fetches follow only redirects that stay on that origin.

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? '');
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const host = createServiceHost({ env: process.env });

/** A call is a small JSON document; a diff answer is the large side. */
const MAX_BODY = 512 * 1024;

type Payload = {
  origin?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path?: string;
  query?: Record<string, string>;
  accept?: string;
  body?: string;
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
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new ForwardError('The request is too large.', 'BAD_REQUEST', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });

const configured = () => {
  const config = readConfig();
  if (!config) throw new ForwardError('Set the server URL and HTTP access token in the Bitbucket DC panel.', 'NOT_CONFIGURED', 409);
  return config;
};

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
  if (request.method === 'GET' && request.url === '/config') {
    answer(response, 200, publicConfig(readConfig()));
    return;
  }
  if (request.method === 'PUT' && request.url === '/config') {
    try {
      const input = JSON.parse(await readBody(request)) as { server?: string; token?: string };
      const current = readConfig();
      const server = normalizeServer(input.server);
      const accessToken = input.token?.trim() || current?.token || '';
      if (!server || !accessToken) throw new ForwardError('Enter the server URL and HTTP access token.', 'NOT_CONFIGURED', 409);
      const account = await probe(server, accessToken);
      saveConfig({ server, token: accessToken, account });
      await host.emit('config-changed').catch(() => {});
      answer(response, 200, publicConfig(readConfig()));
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
    } catch {
      answer(response, 200, { ok: false, error: { message: 'The source-control provider failed unexpectedly.', status: 500 } });
    }
    return;
  }
  if (request.method !== 'POST' || request.url !== '/request') {
    answer(response, 404, { error: { code: 'NOT_FOUND', message: 'Only GET/PUT /config, POST /request, POST /image and POST /source-control exist.' } });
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

if (!Number.isInteger(port) || port <= 0 || port > 65535 || token === '') {
  process.stderr.write('The service needs OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN.\n');
  process.exit(1);
}

server.listen(port, '127.0.0.1');

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
