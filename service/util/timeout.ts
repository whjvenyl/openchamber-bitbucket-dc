import { AsyncLocalStorage } from 'node:async_hooks';

// Wall-clock budgets for service work. The host enforces its own request
// deadlines, so service operations stop first with a clear timeout instead of
// leaving the caller or loopback socket hanging.

export class OperationTimeoutError extends Error {
  constructor(message = 'The operation did not answer in time.') {
    super(message);
    this.name = 'OperationTimeoutError';
  }
}

export const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, message?: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OperationTimeoutError(message)), Math.max(1, timeoutMs));
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const deadlines = new AsyncLocalStorage<number>();

export const withDeadline = <T>(timeoutMs: number, work: () => Promise<T>): Promise<T> =>
  deadlines.run(Date.now() + Math.max(1, timeoutMs), work);

export const currentDeadline = (): number | undefined => deadlines.getStore();

export const remainingMs = (deadline = currentDeadline()): number | undefined => {
  if (deadline === undefined) return undefined;
  return Math.max(0, deadline - Date.now());
};

/** Timeout for one request inside a shared budget, or the fallback when none is active. */
export const timeoutWithin = (fallbackMs: number, deadline = currentDeadline()): number => {
  const remaining = remainingMs(deadline);
  return remaining === undefined ? Math.max(1, fallbackMs) : Math.max(1, Math.min(fallbackMs, remaining));
};

/** Throws once a shared budget or provider call deadline has elapsed. */
export const ensureDeadline = (deadline = currentDeadline(), message = 'The operation did not answer in time.'): void => {
  const remaining = remainingMs(deadline);
  if (remaining !== undefined && remaining <= 0) throw new OperationTimeoutError(message);
};
