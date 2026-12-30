import type { HostClient } from '@openchamber/sdk';
import { BitbucketError } from '../core.ts';

// One transport for the extension's loopback service: JSON request bodies and
// error envelopes are parsed the same way for config, Data Center REST calls
// and image fetches.

export const WORK_STATUS_PATH = '/work-status';

export type ServiceMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export type ServiceCall = {
  method: ServiceMethod;
  path: string;
  body?: unknown;
};

export type ServiceResponse = { status: number; body: string };

export const serviceRequest = (host: HostClient, request: ServiceCall): Promise<ServiceResponse> => {
  const body = request.body === undefined
    ? undefined
    : typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
  return host.serviceRequest({ method: request.method, path: request.path, body });
};

export const serviceFailure = (response: ServiceResponse, fallback: string, defaultCode = 'REQUEST_FAILED'): BitbucketError => {
  let code = defaultCode;
  let message = '';
  try {
    const parsed = JSON.parse(response.body) as { error?: { code?: string; message?: string } };
    code = parsed.error?.code ?? code;
    message = parsed.error?.message ?? '';
  } catch {
    // the service answered something else
  }
  return new BitbucketError(message || fallback, response.status, code);
};

export const parseServiceJson = <T>(response: ServiceResponse, fallback: string, code = 'UNREACHABLE'): T => {
  try {
    return JSON.parse(response.body) as T;
  } catch {
    throw new BitbucketError(fallback, 0, code);
  }
};

export const serviceJson = async <T>(host: HostClient, request: ServiceCall, fallback: string): Promise<T> => {
  const response = await serviceRequest(host, request);
  if (response.status !== 200) throw serviceFailure(response, fallback);
  return parseServiceJson<T>(response, fallback);
};
