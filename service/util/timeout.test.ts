import { describe, expect, test } from 'bun:test';

import {
  OperationTimeoutError,
  currentDeadline,
  ensureDeadline,
  remainingMs,
  timeoutWithin,
  withDeadline,
  withTimeout,
} from './timeout.ts';

describe('service timeout budget', () => {
  test('rejects a promise that exceeds its timeout', async () => {
    const never = new Promise<void>(() => {});
    await expect(withTimeout(never, 5, 'Too slow.')).rejects.toThrow(new OperationTimeoutError('Too slow.'));
    expect(await withTimeout(Promise.resolve('ok'), 50)).toBe('ok');
  });

  test('propagates a shared deadline through async work and caps nested timeouts', async () => {
    expect(currentDeadline()).toBeUndefined();
    const result = await withDeadline(1_000, async () => {
      const deadline = currentDeadline();
      expect(deadline).toBeNumber();
      expect(remainingMs()).toBeGreaterThan(0);
      expect(timeoutWithin(50)).toBeLessThanOrEqual(50);
      expect(timeoutWithin(5_000)).toBeGreaterThan(0);
      await Promise.resolve();
      ensureDeadline();
      return 'done';
    });
    expect(result).toBe('done');
    const expired = await withDeadline(20, async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      try {
        ensureDeadline(undefined, 'Expired.');
        return 'no';
      } catch (error) {
        return error instanceof OperationTimeoutError ? error.message : 'wrong';
      }
    });
    expect(expired).toBe('Expired.');
  });
});
