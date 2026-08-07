import { ErrorCode } from '../../common/errors/error-codes';
import { IntegrationError } from '../../common/errors/integration.error';
import {
  activate,
  assertUsable,
  expiryFor,
  isExpired,
  markClosed,
  markExpired,
} from './session-state.machine';
import {
  OUTPATIENT_LIFETIME_MS,
  type PendingSession,
  SessionStatus,
  SessionType,
} from './session.types';

const OPENED = new Date('2026-08-04T08:00:00.000Z');
const ACTIVATED = new Date('2026-08-04T08:05:00.000Z');

const pending = (overrides: Partial<PendingSession> = {}): PendingSession => ({
  sessionId: 'sess-1',
  patientNumber: 'UHID-9',
  sessionType: SessionType.OUTPATIENT,
  openedAt: OPENED,
  ...overrides,
});

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as IntegrationError).code;
  }
  throw new Error('expected a throw');
};

describe('expiryFor', () => {
  it('anchors the outpatient window to when Smart opened the session', () => {
    // Not to activation: the card may be forwarded well before the cashier
    // finishes creating the visit, and Smart's clock is the one that counts.
    const expiry = expiryFor(SessionType.OUTPATIENT, OPENED, ACTIVATED);
    expect(expiry).toEqual(new Date(OPENED.getTime() + OUTPATIENT_LIFETIME_MS));
  });

  it('falls back to activation time when Smart did not say', () => {
    const expiry = expiryFor(SessionType.OUTPATIENT, undefined, ACTIVATED);
    expect(expiry).toEqual(
      new Date(ACTIVATED.getTime() + OUTPATIENT_LIFETIME_MS),
    );
  });

  it('leaves inpatient sessions open — they end at discharge', () => {
    expect(expiryFor(SessionType.INPATIENT, OPENED, ACTIVATED)).toBeUndefined();
  });
});

describe('isExpired', () => {
  const session = activate(pending(), 'KIJABE', 'V-100', ACTIVATED);

  it('is false one millisecond before the boundary', () => {
    const justBefore = new Date(OPENED.getTime() + OUTPATIENT_LIFETIME_MS - 1);
    expect(isExpired(session, justBefore)).toBe(false);
  });

  it('is true exactly on the boundary', () => {
    const exactly = new Date(OPENED.getTime() + OUTPATIENT_LIFETIME_MS);
    expect(isExpired(session, exactly)).toBe(true);
  });

  it('never expires an inpatient session', () => {
    const inpatient = activate(
      pending({ sessionType: SessionType.INPATIENT }),
      'KIJABE',
      'V-101',
      ACTIVATED,
    );
    const muchLater = new Date(OPENED.getTime() + 30 * OUTPATIENT_LIFETIME_MS);
    expect(isExpired(inpatient, muchLater)).toBe(false);
  });
});

describe('activate', () => {
  it('produces an ACTIVE session bound to the visit number', () => {
    const session = activate(pending(), 'KIJABE', 'V-100', ACTIVATED);

    expect(session).toMatchObject({
      sessionId: 'sess-1',
      facilityCode: 'KIJABE',
      patientNumber: 'UHID-9',
      visitNumber: 'V-100',
      status: SessionStatus.ACTIVE,
      sessionType: SessionType.OUTPATIENT,
      activatedAt: ACTIVATED,
      lastBoundAt: ACTIVATED,
    });
  });
});

describe('assertUsable', () => {
  const session = activate(pending(), 'KIJABE', 'V-100', ACTIVATED);

  it('returns the session while it is active and unexpired', () => {
    expect(assertUsable(session, ACTIVATED)).toBe(session);
  });

  it('reports SESSION_EXPIRED once the window has passed', () => {
    const after = new Date(OPENED.getTime() + OUTPATIENT_LIFETIME_MS + 1);
    expect(codeOf(() => assertUsable(session, after))).toBe(
      ErrorCode.SESSION_EXPIRED,
    );
  });

  it('reports SESSION_ALREADY_CLOSED after close, not expired', () => {
    // A closed session and an expired one send the cashier down different
    // paths, so the two must never collapse into one code.
    const closed = markClosed(session, ACTIVATED);
    expect(codeOf(() => assertUsable(closed, ACTIVATED))).toBe(
      ErrorCode.SESSION_ALREADY_CLOSED,
    );
  });

  it('prefers CLOSED over EXPIRED when both are true', () => {
    const closed = markClosed(session, ACTIVATED);
    const wellAfter = new Date(OPENED.getTime() + 2 * OUTPATIENT_LIFETIME_MS);
    expect(codeOf(() => assertUsable(closed, wellAfter))).toBe(
      ErrorCode.SESSION_ALREADY_CLOSED,
    );
  });

  it('reports SESSION_EXPIRED for a session already marked expired', () => {
    const expired = markExpired(session);
    expect(codeOf(() => assertUsable(expired, ACTIVATED))).toBe(
      ErrorCode.SESSION_EXPIRED,
    );
  });

  it('marks the expiry error retryable=false — a new card read is required', () => {
    const after = new Date(OPENED.getTime() + OUTPATIENT_LIFETIME_MS + 1);
    try {
      assertUsable(session, after);
    } catch (error) {
      expect((error as IntegrationError).retryable).toBe(false);
    }
  });
});
