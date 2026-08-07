/**
 * Smart's own lifecycle. We observe PENDING (SmartLink creates it) but never
 * own it; our record begins at ACTIVE, the moment we bind a visit number.
 */
export const SessionStatus = {
  ACTIVE: 'ACTIVE',
  CLOSED: 'CLOSED',
  EXPIRED: 'EXPIRED',
} as const;

export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus];

export const SessionType = {
  OUTPATIENT: 'OUTPATIENT',
  INPATIENT: 'INPATIENT',
} as const;

export type SessionType = (typeof SessionType)[keyof typeof SessionType];

/** Outpatient sessions expire 24 hours after Smart opened them. */
export const OUTPATIENT_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** A pending session as observed on Smart, before we bind anything to it. */
export interface PendingSession {
  sessionId: string;
  patientNumber: string;
  sessionType: SessionType;
  /** When Smart opened the session, if it told us. Anchors outpatient expiry. */
  openedAt?: Date;
}

/**
 * Our record of a session we activated. Keyed by facility + sessionId, because
 * one deployment serves several hospitals and Smart's ids are only unique
 * within a provider.
 */
export interface Session {
  sessionId: string;
  facilityCode: string;
  patientNumber: string;
  /** The hospital's own visit number, bound to the session at activation. */
  visitNumber: string;
  status: SessionStatus;
  sessionType: SessionType;
  openedAt?: Date;
  activatedAt: Date;
  /**
   * Re-binding is mandatory before every claim upload, so this is not the same
   * as activatedAt after the first claim.
   */
  lastBoundAt: Date;
  /** Absent for inpatient — those stay open until discharge. */
  expiresAt?: Date;
  closedAt?: Date;
}
