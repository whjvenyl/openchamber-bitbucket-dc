// Shared retry policy for safe GET requests. Writes are never retried here.

export const RETRY_MAX_ATTEMPTS = 3;
export const RETRY_BUDGET_MS = 10_000;
export const RETRY_MIN_BUDGET_MS = 500;

export type RetryHeaders = Record<string, string | string[] | undefined>;

const headerValue = (headers: RetryHeaders | undefined, name: string): string | null => {
  if (!headers) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    const raw = Array.isArray(value) ? value[0] : value;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed === '' ? null : trimmed;
  }
  return null;
};

export const retryAfterMs = (headers: RetryHeaders | undefined): number | null => {
  const value = headerValue(headers, 'retry-after');
  if (value === null) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
};

export const retryBudgetEnd = (deadline?: number): number =>
  Math.min(Date.now() + RETRY_BUDGET_MS, deadline ?? Number.POSITIVE_INFINITY);

export const shouldRetryRead = (method: string, status: number, attempt: number): boolean =>
  method === 'GET' && (status === 429 || status === 503) && attempt < RETRY_MAX_ATTEMPTS;

export const retryWaitMs = (headers: RetryHeaders | undefined, budgetEnd: number): number | null => {
  const wait = retryAfterMs(headers);
  if (wait === null || Date.now() + wait + RETRY_MIN_BUDGET_MS > budgetEnd) return null;
  return wait;
};

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, Math.max(0, ms));
});
