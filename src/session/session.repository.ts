import type { Session } from './domain/session.types';

/**
 * Port. Sessions are keyed by facility + sessionId throughout: one deployment
 * serves several hospitals, and Smart's session ids are only unique within a
 * provider.
 *
 * The in-memory implementation is correct for a single instance. It must be
 * replaced before running more than one replica — an activation handled by one
 * pod would otherwise be invisible to the pod that receives the claim.
 */
export abstract class SessionRepository {
  abstract save(session: Session): Promise<Session>;
  abstract findById(
    facilityCode: string,
    sessionId: string,
  ): Promise<Session | null>;
  abstract findByVisitNumber(
    facilityCode: string,
    visitNumber: string,
  ): Promise<Session | null>;
}
