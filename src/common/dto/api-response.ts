/** Uniform success shape. `meta` is diagnostic only — never branch on it. */
export interface ApiSuccess<T> {
  data: T;
  meta: {
    correlationId: string;
    durationMs: number;
  };
}

/** Uniform failure shape. The HMIS branches on `error.code`, nothing else. */
export interface ApiFailure {
  error: {
    code: string;
    message: string;
    /** Operator-facing next step, when there is one. */
    detail?: string;
    /** True when retrying the identical request could succeed later. */
    retryable: boolean;
    context?: Record<string, unknown>;
  };
  meta: {
    correlationId: string;
    durationMs: number;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/** Marks a handler's return value as already-final; the envelope is skipped. */
export const RAW_RESPONSE = Symbol('smartint:rawResponse');

export interface RawResponse<T> {
  [RAW_RESPONSE]: true;
  body: T;
}

export function raw<T>(body: T): RawResponse<T> {
  return { [RAW_RESPONSE]: true, body };
}

export function isRaw(value: unknown): value is RawResponse<unknown> {
  return typeof value === 'object' && value !== null && RAW_RESPONSE in value;
}
