import { AsyncLocalStorage } from 'node:async_hooks';

/** Accepted from the HMIS, echoed on the response, forwarded to Smart. */
export const CORRELATION_HEADER = 'x-correlation-id';

export interface RequestContext {
  /** Travels to Smart as a request header and into every log line. */
  correlationId: string;
  /** Resolved by ApiKeyGuard from the presented key. */
  facilityCode?: string;
  method: string;
  path: string;
  startedAt: number;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const RequestContextStore = {
  run<T>(context: RequestContext, fn: () => T): T {
    return storage.run(context, fn);
  },

  get(): RequestContext | undefined {
    return storage.getStore();
  },

  correlationId(): string | undefined {
    return storage.getStore()?.correlationId;
  },

  /**
   * Mutates the active context. Used by the guard to attach the facility once
   * the key has been matched — the context object is created before the guard
   * runs so that an auth failure is still correlated.
   */
  set<K extends keyof RequestContext>(key: K, value: RequestContext[K]): void {
    const store = storage.getStore();
    if (store) store[key] = value;
  },

  elapsedMs(): number | undefined {
    const store = storage.getStore();
    return store ? Date.now() - store.startedAt : undefined;
  },
};
