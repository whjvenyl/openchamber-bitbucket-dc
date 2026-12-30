import { describe, expect, test } from 'bun:test';

import { retryAfterMs, retryBudgetEnd, retryWaitMs, shouldRetryRead } from './retry.ts';

describe('GET retry policy', () => {
  test('retries only GET 429/503 answers within the attempt budget', () => {
    expect(shouldRetryRead('GET', 429, 1)).toBe(true);
    expect(shouldRetryRead('GET', 503, 2)).toBe(true);
    expect(shouldRetryRead('GET', 503, 3)).toBe(false);
    expect(shouldRetryRead('GET', 500, 1)).toBe(false);
    expect(shouldRetryRead('POST', 503, 1)).toBe(false);
    expect(shouldRetryRead('DELETE', 429, 1)).toBe(false);
  });

  test('reads Retry-After seconds and dates and refuses waits past the budget', () => {
    expect(retryAfterMs({ 'Retry-After': '2' })).toBe(2_000);
    expect(retryAfterMs({ 'retry-after': ['0'] })).toBe(0);
    expect(retryAfterMs({ 'retry-after': 'soon' })).toBeNull();
    expect(retryAfterMs({})).toBeNull();
    const future = new Date(Date.now() + 60_000).toUTCString();
    expect(retryAfterMs({ 'retry-after': future })).toBeGreaterThan(50_000);
    expect(retryAfterMs({ 'retry-after': new Date(Date.now() - 60_000).toUTCString() })).toBe(0);
    expect(retryWaitMs({ 'retry-after': '0' }, Date.now() + 1_000)).toBe(0);
    expect(retryWaitMs({ 'retry-after': '5' }, Date.now() + 1_000)).toBeNull();
    expect(retryWaitMs({ 'retry-after': '0' }, Date.now() - 1)).toBeNull();
    expect(retryWaitMs({}, Date.now() + 1_000)).toBeNull();
    expect(retryBudgetEnd(Date.now() + 100)).toBeLessThanOrEqual(Date.now() + 100);
  });
});
