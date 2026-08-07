import axios from 'axios';

/**
 * Only network faults and 5xx are retried. A 4xx from Smart is a decision, not
 * a hiccup — retrying a rejected claim just rejects it again, more slowly.
 */
export function isTransient(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;

  const status = error.response?.status;
  if (status === undefined) {
    // No response at all: DNS, connection reset, or our own timeout.
    return error.code !== 'ERR_CANCELED';
  }
  return status >= 500 && status !== 501;
}

/** Exponential backoff with full jitter, so retries from many pods spread out. */
export function backoffMs(attempt: number, baseMs: number): number {
  const ceiling = baseMs * 2 ** attempt;
  return Math.floor(Math.random() * ceiling);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
