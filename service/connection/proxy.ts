// The part of the service that talks to Bitbucket Data Center. It is kept
// apart from the HTTP loopback so a smoke script can call it directly with a
// server and token from the environment.

import { existsSync, readFileSync } from 'node:fs';
import { Agent, request as httpsRequest } from 'node:https';

import { retryBudgetEnd, retryWaitMs, shouldRetryRead, sleep } from '../util/retry.ts';
import { currentDeadline, remainingMs } from '../util/timeout.ts';

export type ForwardInput = {
  server: string;
  token: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string>;
  accept?: string;
  body?: string;
};

export type ForwardResult = { status: number; body: string; headers?: Record<string, string> };

export type ForwardOptions = {
  request?: typeof httpsRequest;
  agent?: Agent | undefined;
  timeoutMs?: number;
  /** Wall-clock deadline for the whole operation, in epoch milliseconds. */
  deadline?: number;
};

/** Characters of an answer; the host's own cap is larger, this one protects the service. */
export const MAX_ANSWER = 8_000_000;
/** How long one Data Center call may take, under the host's 20 second request limit. */
export const TIMEOUT_MS = 18_000;

export class ForwardError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message);
  }
}

/**
 * A base URL for the instance: https, no credentials, query or hash. A path
 * is kept, for an instance behind a context path such as /bitbucket.
 */
export const normalizeServer = (value: string | undefined): string => {
  const trimmed = value?.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return '';
    if (url.username || url.password || url.search || url.hash) return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
};

/** Only Bitbucket REST paths are forwarded; encoded dot segments are rejected too. */
export const isApiPath = (path: string): boolean => {
  if (!path.startsWith('/rest/') || path.includes('//') || path.includes('\\') || /\s/.test(path)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  return !decoded.split('/').some((segment) => segment === '.' || segment === '..');
};

/**
 * The host filters the service environment and does not pass
 * NODE_EXTRA_CA_CERTS, which a corporate-inspected HTTPS server needs. Node
 * reads that variable once at startup, so setting it here would be too late:
 * the bundle is handed to the request agent instead.
 */
const caBundle = (): string | undefined => {
  const candidates = [
    process.env.NODE_EXTRA_CA_CERTS,
    process.env.SSL_CERT_FILE,
    `${process.env.HOME ?? ''}/.config/opencode/certs/ca-bundle.crt`,
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/pki/tls/certs/ca-bundle.crt',
    '/etc/ssl/ca-bundle.pem',
    '/etc/ssl/cert.pem',
  ];
  for (const path of candidates) {
    if (path && existsSync(path)) {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        // try the next one
      }
    }
  }
  return undefined;
};

const ca = caBundle();
export const httpsAgent = ca ? new Agent({ ca }) : undefined;

type Answer = { status: number; body: string; headers: Record<string, string | string[] | undefined> };

const request = (url: URL, method: string, headers: Record<string, string>, body: string | undefined, options: ForwardOptions) => {
  const deadline = options.deadline ?? currentDeadline();
  const baseTimeout = options.timeoutMs ?? TIMEOUT_MS;
  const remaining = remainingMs(deadline);
  if (remaining !== undefined && remaining <= 0) {
    return Promise.reject(new ForwardError('Bitbucket Data Center did not answer in time.', 'TIMEOUT', 504));
  }
  const timeoutMs = Math.max(1, remaining === undefined ? baseTimeout : Math.min(baseTimeout, remaining));
  return new Promise<Answer>((resolve, reject) => {
    let settled = false;
    const fail = (error: ForwardError) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const req = (options.request ?? httpsRequest)(
      url,
      { method, headers, agent: options.agent ?? httpsAgent, timeout: timeoutMs },
      (response) => {
        const declared = Number(response.headers['content-length'] ?? '0');
        if (declared > MAX_ANSWER) {
          response.destroy();
          fail(new ForwardError('The answer is too large.', 'RESPONSE_TOO_LARGE', 502));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_ANSWER) {
            response.destroy();
            fail(new ForwardError('The answer is too large.', 'RESPONSE_TOO_LARGE', 502));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: response.headers });
        });
        response.on('error', () => fail(new ForwardError('The Bitbucket Data Center server could not be reached.', 'UNREACHABLE', 502)));
        response.on('aborted', () => fail(new ForwardError('The Bitbucket Data Center server could not be reached.', 'UNREACHABLE', 502)));
        response.on('close', () => {
          if (!settled && response.complete === false) {
            fail(new ForwardError('The Bitbucket Data Center server could not be reached.', 'UNREACHABLE', 502));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      fail(new ForwardError('Bitbucket Data Center did not answer in time.', 'TIMEOUT', 504));
    });
    req.on('error', () => fail(new ForwardError('The Bitbucket Data Center server could not be reached.', 'UNREACHABLE', 502)));
    // The socket timeout starts at connect; this one also covers DNS and TLS.
    const timer = setTimeout(() => {
      req.destroy();
      fail(new ForwardError('Bitbucket Data Center did not answer in time.', 'TIMEOUT', 504));
    }, timeoutMs);
    req.on('close', () => clearTimeout(timer));
    if (body !== undefined) req.write(body);
    req.end();
  });
};

export const forward = async (input: ForwardInput, options: ForwardOptions = {}): Promise<ForwardResult> => {
  if (!isApiPath(input.path)) throw new ForwardError('The path is not a Bitbucket REST path.', 'BAD_PATH', 400);
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(input.method)) throw new ForwardError('The method is not allowed.', 'BAD_METHOD', 400);

  let base: URL;
  let target: URL;
  try {
    base = new URL(input.server);
    target = new URL(`${input.server}${input.path}`);
  } catch {
    throw new ForwardError('The Bitbucket Data Center server URL is invalid.', 'BAD_SERVER', 400);
  }
  if (target.origin !== base.origin) throw new ForwardError('The path leaves the server.', 'BAD_PATH', 400);
  for (const [key, value] of Object.entries(input.query ?? {})) target.searchParams.set(key, String(value));

  const headers: Record<string, string> = {
    authorization: `Bearer ${input.token}`,
    accept: input.accept ?? 'application/json',
  };
  if (input.body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(input.body));
  }

  const deadline = options.deadline ?? currentDeadline();
  const forwardOptions = deadline === undefined ? options : { ...options, deadline };
  const budgetEnd = retryBudgetEnd(deadline);
  for (let attempt = 1; ; attempt += 1) {
    const answer = await request(target, input.method, headers, input.body, forwardOptions);
    if (answer.status >= 200 && answer.status < 300) {
      const login = answer.headers['x-ausername'];
      return {
        status: answer.status,
        body: answer.body,
        ...(typeof login === 'string' ? { headers: { 'x-ausername': login } } : {}),
      };
    }
    // Body is returned whole: the client turns Bitbucket's error JSON into a sentence.
    const failure = { status: answer.status, body: answer.body };
    if (!shouldRetryRead(input.method, answer.status, attempt)) return failure;
    const wait = retryWaitMs(answer.headers, budgetEnd);
    if (wait === null) return failure;
    await sleep(wait);
  }
};
