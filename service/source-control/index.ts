import {
  SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX,
  SourceControlForgeError,
  createSourceControlForge,
  readSourceControlProviderRequest,
  sourceControlProviderTimeoutMs,
  type SourceControlProviderError,
  type SourceControlProviderMethod,
  type SourceControlProviderRequest,
  type SourceControlProviderResult,
} from '@openchamber/sdk';

import { OperationTimeoutError, withTimeout } from '../util/timeout.ts';
import type { Forge } from './client.ts';
import { createDraftStore, type DraftStore } from './drafts.ts';
import { CallError } from './errors.ts';
import { createMutationHandlers } from './mutations.ts';
import { createReadHandlers } from './reads.ts';
import { gitRemoteUrl, type RemoteUrl } from './repository.ts';
import type { Call, Handler } from './types.ts';

const PROVIDER_TIMEOUT_MARGIN_MS = 500;
const defaultMethodTimeoutMs = (method: SourceControlProviderMethod) =>
  Math.max(1, sourceControlProviderTimeoutMs(method) - PROVIDER_TIMEOUT_MARGIN_MS);

export type SourceControlProviderOptions = {
  forge?: Forge;
  remoteUrl?: RemoteUrl;
  drafts?: DraftStore;
  readSettings?: () => Promise<Record<string, string>>;
  /** Test seam: overrides the per-method wall-clock budget. */
  timeoutFor?: (method: SourceControlProviderMethod) => number;
};

const failureOf = (error: Error): SourceControlProviderError => {
  const message = error.message.slice(0, SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX) || 'Unexpected failure';
  if (error instanceof SourceControlForgeError) return { message, status: 502, code: 'FORGE_UNREACHABLE' };
  if (error instanceof OperationTimeoutError) return { message, status: 504, code: 'TIMEOUT' };
  if (!(error instanceof CallError)) return { message, status: 500 };
  const failure: SourceControlProviderError = { message, status: error.status };
  if (error.code) failure.code = error.code;
  return failure;
};

export const createSourceControlProvider = (options: SourceControlProviderOptions = {}) => {
  let hostForge: Forge | null = null;
  const forge: Forge = options.forge ?? {
    request: (handle, request) => (hostForge ??= createSourceControlForge({ env: process.env })).request(handle, request),
  };
  const remoteUrl = options.remoteUrl ?? gitRemoteUrl;
  const drafts = options.drafts ?? createDraftStore(process.env.OPENCHAMBER_SERVICE_DATA_DIR?.trim() ?? '');
  const timeoutFor = options.timeoutFor ?? defaultMethodTimeoutMs;
  const handlers: Record<string, Handler> = {
    ...createReadHandlers({ forge, remoteUrl, drafts, readSettings: options.readSettings }),
    ...createMutationHandlers({ forge, remoteUrl, drafts }),
  };

  const answer = async (request: SourceControlProviderRequest): Promise<SourceControlProviderResult> => {
    if (!request.session) return { ok: false, error: { message: 'Every call to this Git host needs a session', status: 400 } };
    const timeoutMs = Math.max(1, timeoutFor(request.method));
    const call: Call = {
      session: request.session,
      identity: { provider: request.provider, instance: request.session.instance },
      deadline: Date.now() + timeoutMs,
    };
    try {
      const handler = handlers[request.method];
      if (!handler) throw new CallError(`${request.method} is not something this Git host offers`, 501, 'UNSUPPORTED');
      const data = await withTimeout(
        handler(call, request.input),
        timeoutMs,
        'Bitbucket did not answer in time.',
      );
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: failureOf(error instanceof Error ? error : new Error(String(error))) };
    }
  };

  const handleSourceControl = async (body: string): Promise<SourceControlProviderResult | null> => {
    const request = readSourceControlProviderRequest(body);
    if (!request) return null;
    return answer(request);
  };

  return { answer, handleSourceControl };
};

const defaultProvider = createSourceControlProvider();

export const handleSourceControl = (body: string): Promise<SourceControlProviderResult | null> => defaultProvider.handleSourceControl(body);
