import { HttpStatus } from '@nestjs/common';

/**
 * The complete set of machine-readable codes this service emits. The HMIS
 * branches on these strings, never on prose, so adding one is a contract
 * change and renaming one is a breaking change.
 */
export const ErrorCode = {
  // --- caller / request --------------------------------------------------
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  NOT_FOUND: 'NOT_FOUND',
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  IDEMPOTENT_REQUEST_IN_FLIGHT: 'IDEMPOTENT_REQUEST_IN_FLIGHT',

  // --- session lifecycle -------------------------------------------------
  /** SmartLink never forwarded the card, so no PENDING session exists. */
  CARD_NOT_FORWARDED: 'CARD_NOT_FORWARDED',
  SESSION_NOT_FOUND: 'SESSION_NOT_FOUND',
  SESSION_NOT_ACTIVE: 'SESSION_NOT_ACTIVE',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  SESSION_ALREADY_CLOSED: 'SESSION_ALREADY_CLOSED',

  // --- eligibility and billing -------------------------------------------
  BENEFIT_NOT_SELECTED: 'BENEFIT_NOT_SELECTED',
  BENEFIT_EXHAUSTED: 'BENEFIT_EXHAUSTED',
  BENEFIT_NOT_CLAIMABLE: 'BENEFIT_NOT_CLAIMABLE',
  UNMAPPED_ITEMS: 'UNMAPPED_ITEMS',

  // --- claim -------------------------------------------------------------
  /** Provenance snapshot missing, so the claim cannot echo its identifiers. */
  PROVENANCE_MISSING: 'PROVENANCE_MISSING',
  CLAIM_NOT_RETRIEVED: 'CLAIM_NOT_RETRIEVED',
  CLAIM_CANCELLED: 'CLAIM_CANCELLED',

  // --- upstream ----------------------------------------------------------
  UPSTREAM_REJECTED: 'UPSTREAM_REJECTED',
  UPSTREAM_UNAUTHORIZED: 'UPSTREAM_UNAUTHORIZED',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  UPSTREAM_CONTRACT_VIOLATION: 'UPSTREAM_CONTRACT_VIOLATION',

  // --- capability --------------------------------------------------------
  /** Specified by Smart but not provisioned, and its feature flag is off. */
  FEATURE_NOT_PROVISIONED: 'FEATURE_NOT_PROVISIONED',

  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

const STATUS_BY_CODE: Record<ErrorCode, HttpStatus> = {
  UNAUTHORIZED: HttpStatus.UNAUTHORIZED,
  FORBIDDEN: HttpStatus.FORBIDDEN,
  VALIDATION_FAILED: HttpStatus.UNPROCESSABLE_ENTITY,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  IDEMPOTENCY_KEY_REQUIRED: HttpStatus.BAD_REQUEST,
  IDEMPOTENCY_KEY_REUSED: HttpStatus.CONFLICT,
  IDEMPOTENT_REQUEST_IN_FLIGHT: HttpStatus.CONFLICT,

  // 409: the request was well formed, the world was not ready for it.
  CARD_NOT_FORWARDED: HttpStatus.CONFLICT,
  SESSION_NOT_FOUND: HttpStatus.NOT_FOUND,
  SESSION_NOT_ACTIVE: HttpStatus.CONFLICT,
  SESSION_EXPIRED: HttpStatus.CONFLICT,
  SESSION_ALREADY_CLOSED: HttpStatus.CONFLICT,

  BENEFIT_NOT_SELECTED: HttpStatus.CONFLICT,
  BENEFIT_EXHAUSTED: HttpStatus.CONFLICT,
  BENEFIT_NOT_CLAIMABLE: HttpStatus.CONFLICT,
  UNMAPPED_ITEMS: HttpStatus.CONFLICT,

  PROVENANCE_MISSING: HttpStatus.CONFLICT,
  CLAIM_NOT_RETRIEVED: HttpStatus.CONFLICT,
  CLAIM_CANCELLED: HttpStatus.CONFLICT,

  // 502/503/504: ours was fine, theirs was not.
  UPSTREAM_REJECTED: HttpStatus.BAD_GATEWAY,
  UPSTREAM_UNAUTHORIZED: HttpStatus.BAD_GATEWAY,
  UPSTREAM_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  UPSTREAM_TIMEOUT: HttpStatus.GATEWAY_TIMEOUT,
  UPSTREAM_CONTRACT_VIOLATION: HttpStatus.BAD_GATEWAY,

  FEATURE_NOT_PROVISIONED: HttpStatus.NOT_IMPLEMENTED,

  INTERNAL_ERROR: HttpStatus.INTERNAL_SERVER_ERROR,
};

export function statusForCode(code: ErrorCode): HttpStatus {
  return STATUS_BY_CODE[code] ?? HttpStatus.INTERNAL_SERVER_ERROR;
}

/**
 * Codes where retrying the identical request could plausibly succeed later.
 * Surfaced to the HMIS so it can decide between "try again" and "tell the
 * cashier to do something".
 */
const RETRYABLE = new Set<ErrorCode>([
  ErrorCode.UPSTREAM_UNAVAILABLE,
  ErrorCode.UPSTREAM_TIMEOUT,
  ErrorCode.IDEMPOTENT_REQUEST_IN_FLIGHT,
  ErrorCode.CARD_NOT_FORWARDED,
]);

export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE.has(code);
}
