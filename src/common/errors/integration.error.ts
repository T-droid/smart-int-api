import { ErrorCode, isRetryable, statusForCode } from './error-codes';

export interface IntegrationErrorOptions {
  /** Operator-facing detail. Never interpolate a credential into this. */
  detail?: string;
  /** Structured context returned to the caller; must be safe to log. */
  context?: Record<string, unknown>;
  cause?: unknown;
}

/**
 * Base class for every failure this service raises deliberately. The exception
 * filter recognises it and maps it straight onto the error contract; anything
 * that is not an IntegrationError is treated as a bug and reported as
 * INTERNAL_ERROR with its message withheld.
 */
export class IntegrationError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly context?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    options: IntegrationErrorOptions = {},
  ) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = new.target.name;
    this.code = code;
    this.status = statusForCode(code);
    this.retryable = isRetryable(code);
    this.detail = options.detail;
    this.context = options.context;
    Error.captureStackTrace?.(this, new.target);
  }
}

/**
 * Raised when Smart itself refuses or cannot be reached. Carries the upstream
 * envelope fields so a rejection can be traced back to the exact call without
 * re-reading logs.
 */
export class SmartApiError extends IntegrationError {
  readonly endpoint: string;
  readonly httpStatus?: number;
  readonly upstreamCode?: string | number;
  readonly upstreamMessage?: string;

  constructor(
    code: ErrorCode,
    message: string,
    params: IntegrationErrorOptions & {
      endpoint: string;
      httpStatus?: number;
      upstreamCode?: string | number;
      upstreamMessage?: string;
    },
  ) {
    super(code, message, params);
    this.endpoint = params.endpoint;
    this.httpStatus = params.httpStatus;
    this.upstreamCode = params.upstreamCode;
    this.upstreamMessage = params.upstreamMessage;
  }
}

/** A route whose Smart endpoint is specified but not yet provisioned. */
export class FeatureNotProvisionedError extends IntegrationError {
  constructor(feature: string, endpoint: string) {
    super(
      ErrorCode.FEATURE_NOT_PROVISIONED,
      `${endpoint} is specified by Smart but not provisioned in this environment`,
      {
        detail: `Enable FEATURE_${feature.toUpperCase()} once Smart provisions the endpoint.`,
        context: { feature, endpoint },
      },
    );
  }
}

/** SmartLink has not forwarded the card, so no PENDING session exists yet. */
export class CardNotForwardedError extends IntegrationError {
  constructor(patientNumber: string, waitedMs: number) {
    super(
      ErrorCode.CARD_NOT_FORWARDED,
      'No pending Smart session for this patient — the member card has not been forwarded',
      {
        detail:
          'Read the member card on SmartLink and click FORWARD, then retry.',
        context: { patientNumber, waitedMs },
      },
    );
  }
}
