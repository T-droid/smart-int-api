import { Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import { SmartApiError } from '../common/errors/integration.error';
import { SmartEndpoints } from '../smart/contracts/endpoints';
import { SmartHttpService } from '../smart/http/smart-http.service';
import { type PendingSession, SessionType } from './domain/session.types';

/**
 * Query parameter names for /api/visit.
 *
 * The specification and the sample URLs disagree on the casing of the patient
 * parameter (`?patientNumber=` vs `?PatientNumber=`) — section 08 of the flow
 * document records the conflict as unresolved. If Smart returns an empty list
 * for a patient who demonstrably has a pending session, this is the first thing
 * to flip, and it is the only place it needs flipping.
 */
const VISIT_QUERY = {
  patientNumber: 'patientNumber',
  sessionStatus: 'sessionStatus',
} as const;

const PENDING = 'PENDING';

/** Field aliases, because the documents and the live samples disagree. */
const SESSION_ID_KEYS = [
  'session_id',
  'sessionId',
  'id',
  'visit_id',
  'visitId',
];
const PATIENT_KEYS = [
  'patient_number',
  'patientNumber',
  'patient_no',
  'patientNo',
];
const TYPE_KEYS = ['session_type', 'sessionType', 'visit_type', 'visitType'];
const OPENED_KEYS = [
  'opened_at',
  'openedAt',
  'created_at',
  'createdAt',
  'date_created',
  'session_date',
];

function pick(
  source: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/**
 * Narrows an unknown field to a scalar string.
 *
 * Every value we lift out of Smart's payload is an identifier or a date, so a
 * nested object here means the shape is not what we think it is. Returning
 * undefined routes that into the contract-violation error rather than letting
 * `String()` turn it into the literal "[object Object]" and using it as a
 * session id.
 */
function asScalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Talks to the three visit endpoints. Owns nothing but translation: Smart's
 * shape in, our domain shape out, and a loud, specific failure when the two
 * do not line up.
 */
@Injectable()
export class SessionGateway {
  private readonly logger = new Logger(SessionGateway.name);

  constructor(private readonly http: SmartHttpService) {}

  /**
   * Returns the pending session SmartLink created, or null when the card has
   * not been forwarded yet. Null is a normal outcome here, not an error — the
   * caller decides how long to keep asking.
   */
  async findPendingSession(
    patientNumber: string,
  ): Promise<PendingSession | null> {
    const content = await this.http.send<unknown>(
      SmartEndpoints.findPendingVisit,
      {
        query: {
          [VISIT_QUERY.patientNumber]: patientNumber,
          [VISIT_QUERY.sessionStatus]: PENDING,
        },
      },
    );

    const candidates = this.asList(content);

    if (candidates.length === 0) {
      // Distinguishes the three ways this comes back empty. `${content}` cannot:
      // an empty array stringifies to "", so the log looks blank whether Smart
      // sent [], "" or nothing at all.
      this.logger.debug(
        `no pending session for ${patientNumber} — /api/visit returned ${JSON.stringify(content) ?? 'undefined'}`,
      );
      return null;
    }

    // The first real payload is what settles the field-name guesses in
    // SESSION_ID_KEYS and friends, so log the keys — not the values, which
    // carry member data.
    this.logger.debug(
      `pending session keys: ${JSON.stringify(Object.keys(candidates[0]))}`,
    );

    if (candidates.length > 1) {
      // Should not happen: one card read produces one pending session. Take the
      // most recently opened and say so, rather than picking silently.
      this.logger.warn(
        `${candidates.length} pending sessions for patient ${patientNumber}; using the newest`,
      );
    }

    const normalised = candidates.map((entry) => this.normalise(entry));
    normalised.sort(
      (a, b) => (b.openedAt?.getTime() ?? 0) - (a.openedAt?.getTime() ?? 0),
    );
    return normalised[0];
  }

  /** Binds the hospital's visit number to the session, activating it on Smart. */
  async bindVisitNumber(sessionId: string, visitNumber: string): Promise<void> {
    await this.http.send<unknown>(SmartEndpoints.bindVisitNumber, {
      pathParams: { id: sessionId, visitNumber },
    });
  }

  /** Frees the card for a new session. Not provisioned in the dev environment. */
  async closeSession(sessionId: string): Promise<void> {
    await this.http.send<unknown>(SmartEndpoints.closeSession, {
      pathParams: { id: sessionId },
    });
  }

  /** Smart may answer with a bare object or a list; accept either. */
  private asList(content: unknown): Record<string, unknown>[] {
    if (content === null || content === undefined) return [];
    if (Array.isArray(content)) {
      return content.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null,
      );
    }
    if (typeof content === 'object')
      return [content as Record<string, unknown>];
    return [];
  }

  private normalise(entry: Record<string, unknown>): PendingSession {
    const sessionId = asScalar(pick(entry, SESSION_ID_KEYS));
    const patientNumber = asScalar(pick(entry, PATIENT_KEYS));

    if (sessionId === undefined) {
      // The observed keys are the fastest route to the real contract, so put
      // them in the error rather than making someone re-run with debug logging.
      throw new SmartApiError(
        ErrorCode.UPSTREAM_CONTRACT_VIOLATION,
        'Pending session carried no recognisable session id',
        {
          endpoint: SmartEndpoints.findPendingVisit.id,
          detail: `Expected one of: ${SESSION_ID_KEYS.join(', ')}`,
          context: { observedKeys: Object.keys(entry) },
        },
      );
    }

    return {
      sessionId,
      patientNumber: patientNumber ?? '',
      sessionType: this.normaliseType(pick(entry, TYPE_KEYS)),
      openedAt: this.normaliseDate(pick(entry, OPENED_KEYS)),
    };
  }

  private normaliseType(raw: unknown): SessionType {
    const value = (asScalar(raw) ?? '').toUpperCase();
    if (value.startsWith('IN')) return SessionType.INPATIENT;

    if (value === '') {
      // Outpatient is this phase's scope and the safe default: it applies the
      // 24-hour window, which can only close a session early. Defaulting to
      // inpatient would leave a stale session open indefinitely.
      this.logger.warn(
        'Pending session carried no session_type; assuming Outpatient',
      );
    }
    return SessionType.OUTPATIENT;
  }

  private normaliseDate(raw: unknown): Date | undefined {
    const value = asScalar(raw);
    if (value === undefined) return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
}
