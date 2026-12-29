import type { SourceControlJson } from '@openchamber/sdk';

import type { Handler } from './types.ts';
import { CallError } from './errors.ts';

export const createMutationHandlers = (): Record<string, Handler> => {
  const unsupported = async (): Promise<SourceControlJson> => {
    throw new CallError('This Bitbucket provider is read-only.', 501, 'UNSUPPORTED');
  };
  return {
    'mutation.resolveTarget': unsupported,
    'mutation.perform': unsupported,
    'mutation.reconcile': unsupported,
    resolveChangeRequestSource: unsupported,
  };
};
