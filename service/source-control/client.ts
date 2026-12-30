import type { SourceControlJsonObject, SourceControlOutboundMethod, SourceControlOutboundRequest, SourceControlOutboundResponse } from '@openchamber/sdk';

import { ensureDeadline } from '../util/timeout.ts';
import { retryBudgetEnd, retryWaitMs, shouldRetryRead, sleep } from '../util/retry.ts';
import { CallError } from './errors.ts';
import type { Call } from './types.ts';
import { isRecord } from './util.ts';

/** The host-proxied Bitbucket transport for one call handle. */
export type Forge = {
  request(handle: string, request: SourceControlOutboundRequest): Promise<SourceControlOutboundResponse>;
};

export type RequestOptions = {
  query?: Record<string, string>;
  accept?: string;
  body?: SourceControlJsonObject;
};

export type Api = {
  request(method: SourceControlOutboundMethod, path: string, options?: RequestOptions): Promise<SourceControlOutboundResponse>;
  json<T>(method: SourceControlOutboundMethod, path: string, options?: RequestOptions): Promise<T>;
  text(path: string, options?: { query?: Record<string, string> }): Promise<string>;
};

export type ServiceContext = {
  call: Call;
  api: Api;
  remoteUrl: (directory: string, remote: string) => Promise<string>;
};

const forgeFailure = (response: SourceControlOutboundResponse): CallError => {
  let message = `Bitbucket answered ${response.status}`;
  try {
    const parsed: unknown = JSON.parse(response.body);
    if (isRecord(parsed)) {
      const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
      const first = errors.find(isRecord);
      if (first && typeof first.message === 'string' && first.message.trim()) message = first.message;
      else if (typeof parsed.message === 'string' && parsed.message.trim()) message = parsed.message;
    }
  } catch {
    // the status says enough
  }
  return new CallError(message, response.status);
};

export type ApiOptions = {
  /** Direct transports may already retry safe GETs in their HTTP layer. */
  retryReads?: boolean;
};

export const createApi = (call: Call, forge: Forge, apiOptions: ApiOptions = {}): Api => {
  const retryReads = apiOptions.retryReads !== false;
  const request: Api['request'] = async (method, path, options = {}) => {
    const headers: Record<string, string> = { accept: options.accept ?? 'application/json' };
    if (options.body) headers['content-type'] = 'application/json';
    const budgetEnd = retryBudgetEnd(call.deadline);
    for (let attempt = 1; ; attempt += 1) {
      ensureDeadline(call.deadline, 'Bitbucket did not answer in time.');
      const response = await forge.request(call.session.handle, {
        method,
        path,
        query: options.query,
        headers,
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
      if (response.status >= 200 && response.status < 300) return response;
      const failure = forgeFailure(response);
      if (!retryReads || !shouldRetryRead(method, response.status, attempt)) throw failure;
      const wait = retryWaitMs(response.headers, budgetEnd);
      if (wait === null) throw failure;
      await sleep(wait);
    }
  };
  const json: Api['json'] = async <T,>(method: SourceControlOutboundMethod, path: string, options: RequestOptions = {}) => {
    const response = await request(method, path, { ...options, accept: 'application/json' });
    if (!response.body) return null as T;
    try {
      return JSON.parse(response.body) as T;
    } catch {
      throw new CallError('Bitbucket returned an unreadable answer.', 502, 'BAD_RESPONSE');
    }
  };
  const text: Api['text'] = async (path, options = {}) => (await request('GET', path, { ...options, accept: 'text/plain' })).body;
  return { request, json, text };
};
