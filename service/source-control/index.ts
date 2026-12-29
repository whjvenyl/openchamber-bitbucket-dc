import {
  SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX,
  SourceControlForgeError,
  createSourceControlForge,
  readSourceControlProviderRequest,
  type SourceControlProviderError,
  type SourceControlProviderRequest,
  type SourceControlProviderResult,
} from '@openchamber/sdk';

import type { Forge } from './client.ts';
import { createDraftStore, type DraftStore } from './drafts.ts';
import { CallError } from './errors.ts';
import { createMutationHandlers } from './mutations.ts';
import { createReadHandlers } from './reads.ts';
import { gitRemoteUrl, type RemoteUrl } from './repository.ts';
import type { Call, Handler } from './types.ts';

export type SourceControlProviderOptions = {
  forge?: Forge;
  remoteUrl?: RemoteUrl;
  drafts?: DraftStore;
};

const failureOf = (error: Error): SourceControlProviderError => {
  const message = error.message.slice(0, SOURCE_CONTROL_PROVIDER_ERROR_MESSAGE_MAX) || 'Unexpected failure';
  if (error instanceof SourceControlForgeError) return { message, status: 502, code: 'FORGE_UNREACHABLE' };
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
  const handlers: Record<string, Handler> = {
    ...createReadHandlers({ forge, remoteUrl, drafts }),
    ...createMutationHandlers({ forge, remoteUrl, drafts }),
  };

  const answer = async (request: SourceControlProviderRequest): Promise<SourceControlProviderResult> => {
    if (!request.session) return { ok: false, error: { message: 'Every call to this Git host needs a session', status: 400 } };
    const call: Call = { session: request.session, identity: { provider: request.provider, instance: request.session.instance } };
    try {
      const handler = handlers[request.method];
      if (!handler) throw new CallError(`${request.method} is not something this Git host offers`, 501, 'UNSUPPORTED');
      return { ok: true, data: await handler(call, request.input) };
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
