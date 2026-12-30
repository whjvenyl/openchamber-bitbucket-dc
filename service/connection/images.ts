// External PR images cannot load in the sandboxed page: its Content Security
// Policy allows only package files, data:, blob: and declared origins.
// Bitbucket-hosted images also need the access token, which the page never
// sees. The service fetches images from the configured server on the page's
// behalf and answers with a data URL.

import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { timeoutWithin } from '../util/timeout.ts';
import { ForwardError, httpsAgent } from './proxy.ts';

const MAX_IMAGE_BYTES = 2_000_000;
const IMAGE_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export type ImageInput = { server: string; token: string; url: string };
export type ImageResult = { dataUrl: string };

export type BinaryAnswer = { status: number; headers: IncomingHttpHeaders; body: Buffer };
export type BinaryRequester = (url: URL, headers: Record<string, string>) => Promise<BinaryAnswer>;
export type ImageOptions = { binary?: BinaryRequester };

const matchesServer = (target: URL, server: string) => {
  try {
    const base = new URL(server);
    if (target.origin !== base.origin) return false;
    const prefix = base.pathname.replace(/\/+$/, '');
    return !prefix || target.pathname === prefix || target.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
};

const validateUrl = (raw: string, server: string): URL => {
  if (raw.length > 4096) throw new ForwardError('The image URL is too long.', 'BAD_IMAGE_URL', 400);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ForwardError('The image URL is invalid.', 'BAD_IMAGE_URL', 400);
  }
  if (url.username || url.password) throw new ForwardError('The image URL must not contain credentials.', 'BAD_IMAGE_URL', 400);
  url.hash = '';
  if (!matchesServer(url, server)) {
    throw new ForwardError('Only images from the Bitbucket server can be loaded.', 'BAD_IMAGE_URL', 400);
  }
  return url;
};

const requestBinary = (url: URL, headers: Record<string, string>): Promise<BinaryAnswer> => {
  const timeoutMs = timeoutWithin(IMAGE_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: ForwardError) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const onResponse = (response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.resume();
        if (settled) return;
        settled = true;
        resolve({ status, headers: response.headers, body: Buffer.alloc(0) });
        return;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        fail(new ForwardError(`The image host answered ${status}.`, 'IMAGE_FAILED', 502));
        return;
      }
      const mime = String(response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (!mime.startsWith('image/')) {
        response.resume();
        fail(new ForwardError('The URL did not return an image.', 'NOT_IMAGE', 415));
        return;
      }
      const declared = Number(response.headers['content-length'] ?? '0');
      if (declared > MAX_IMAGE_BYTES) {
        response.destroy();
        fail(new ForwardError('The image is too large.', 'IMAGE_TOO_LARGE', 413));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) {
          response.destroy();
          fail(new ForwardError('The image is too large.', 'IMAGE_TOO_LARGE', 413));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ status, headers: response.headers, body: Buffer.concat(chunks) });
      });
      response.on('error', () => fail(new ForwardError('The image could not be loaded.', 'IMAGE_FAILED', 502)));
      response.on('aborted', () => fail(new ForwardError('The image could not be loaded.', 'IMAGE_FAILED', 502)));
      response.on('close', () => {
        if (!settled && response.complete === false) {
          fail(new ForwardError('The image could not be loaded.', 'IMAGE_FAILED', 502));
        }
      });
    };
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers,
        timeout: timeoutMs,
        ...(httpsAgent ? { agent: httpsAgent } : {}),
      },
      onResponse,
    );
    req.on('timeout', () => {
      req.destroy();
      fail(new ForwardError('The image host did not answer in time.', 'TIMEOUT', 504));
    });
    req.on('error', () => fail(new ForwardError('The image host could not be reached.', 'UNREACHABLE', 502)));
    const timer = setTimeout(() => {
      req.destroy();
      fail(new ForwardError('The image host did not answer in time.', 'TIMEOUT', 504));
    }, timeoutMs);
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
};

export const fetchImage = async (input: ImageInput, options: ImageOptions = {}): Promise<ImageResult> => {
  let target = validateUrl(input.url, input.server);
  const seen = new Set<string>();
  const ask = options.binary ?? requestBinary;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (seen.has(target.href)) throw new ForwardError('The image URL redirects in a loop.', 'IMAGE_FAILED', 502);
    seen.add(target.href);
    const headers: Record<string, string> = {
      accept: 'image/*,*/*;q=0.8',
      'user-agent': 'Mozilla/5.0 (compatible; OpenChamber Bitbucket Data Center)',
      authorization: `Bearer ${input.token}`,
    };
    const answer = await ask(target, headers);
    if (answer.status >= 300 && answer.status < 400) {
      const location = answer.headers.location;
      if (typeof location !== 'string' || location.length === 0) {
        throw new ForwardError('The image URL redirected without a location.', 'IMAGE_FAILED', 502);
      }
      let next: URL;
      try {
        next = new URL(location, target);
      } catch {
        throw new ForwardError('The image URL redirected somewhere invalid.', 'IMAGE_FAILED', 502);
      }
      target = validateUrl(next.href, input.server);
      continue;
    }
    if (answer.status < 200 || answer.status >= 300) {
      throw new ForwardError(`The image host answered ${answer.status}.`, 'IMAGE_FAILED', 502);
    }
    const mime = String(answer.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!mime.startsWith('image/')) throw new ForwardError('The URL did not return an image.', 'NOT_IMAGE', 415);
    if (answer.body.length > MAX_IMAGE_BYTES) throw new ForwardError('The image is too large.', 'IMAGE_TOO_LARGE', 413);
    if (answer.body.length === 0) throw new ForwardError('The image is empty.', 'IMAGE_FAILED', 502);
    return { dataUrl: `data:${mime};base64,${answer.body.toString('base64')}` };
  }
  throw new ForwardError('The image redirected too many times.', 'IMAGE_FAILED', 502);
};
