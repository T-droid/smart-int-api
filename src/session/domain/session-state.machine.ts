import { ErrorCode } from '../../common/errors/error-codes';
import { IntegrationError } from '../../common/errors/integration.error';
import {
  OUTPATIENT_LIFETIME_MS,
  type PendingSession,
  type Session,
  SessionStatus,
  SessionType,
} from './session.types';

/**
 * Pure transition rules. Kept free of I/O so the lifecycle can be exercised
 * without a Smart environment — the 24-hour boundary in particular is not
 * something anyone wants to test by waiting.
 */

/**
 * Outpatient sessions run 24 hours from the moment Smart opened them, not from
 * when we activated them: the card may have been forwarded well before the
 * cashier finished creating the visit. Falls back to activation time when Smart
 * did not tell us, which is the conservative direction — it can only make the
 * window shorter, never longer than Smart's own.
 */
export function expiryFor(
  sessionType: SessionType,
  openedAt: Date | undefined,
  activatedAt: Date,
): Date | undefined {
  if (sessionType === SessionType.INPATIENT) return undefined;
  const anchor = openedAt ?? activatedAt;
  return new Date(anchor.getTime() + OUTPATIENT_LIFETIME_MS);
}

export function isExpired(session: Session, now: Date): boolean {
  return (
    session.expiresAt !== undefined &&
    now.getTime() >= session.expiresAt.getTime()
  );
}

/** Builds the ACTIVE record produced by binding a visit number to a session. */
export function activate(
  pending: PendingSession,
  facilityCode: string,
  visitNumber: string,
  now: Date,
): Session {
  return {
    sessionId: pending.sessionId,
    facilityCode,
    patientNumber: pending.patientNumber,
    visitNumber,
    status: SessionStatus.ACTIVE,
    sessionType: pending.sessionType,
    openedAt: pending.openedAt,
    activatedAt: now,
    lastBoundAt: now,
    expiresAt: expiryFor(pending.sessionType, pending.openedAt, now),
  };
}

export function markRebound(session: Session, now: Date): Session {
  return { ...session, lastBoundAt: now };
}

export function markClosed(session: Session, now: Date): Session {
  return { ...session, status: SessionStatus.CLOSED, closedAt: now };
}

export function markExpired(session: Session): Session {
  return { ...session, status: SessionStatus.EXPIRED };
}

/**
 * The single gate every billing and claim operation passes through. Returns the
 * session when it may be used, and throws the specific reason when it may not —
 * "not active" and "expired" send the cashier down different paths.
 */
export function assertUsable(session: Session, now: Date): Session {
  if (session.status === SessionStatus.CLOSED) {
    throw new IntegrationError(
      ErrorCode.SESSION_ALREADY_CLOSED,
      'This Smart session has already been closed',
      {
        detail: 'Read the member card again to start a new session.',
        context: {
          sessionId: session.sessionId,
          closedAt: session.closedAt?.toISOString(),
        },
      },
    );
  }

  if (session.status === SessionStatus.EXPIRED || isExpired(session, now)) {
    throw new IntegrationError(
      ErrorCode.SESSION_EXPIRED,
      'This Smart session has expired',
      {
        detail:
          'Outpatient sessions last 24 hours. Read the card again to start a new session.',
        context: {
          sessionId: session.sessionId,
          expiresAt: session.expiresAt?.toISOString(),
        },
      },
    );
  }

  if (session.status !== SessionStatus.ACTIVE) {
    throw new IntegrationError(
      ErrorCode.SESSION_NOT_ACTIVE,
      'This Smart session is not active',
      {
        context: { sessionId: session.sessionId, status: session.status },
      },
    );
  }

  return session;
}
