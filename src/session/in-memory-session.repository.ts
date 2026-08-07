import { Injectable } from '@nestjs/common';
import type { Session } from './domain/session.types';
import { SessionRepository } from './session.repository';

const key = (facilityCode: string, value: string) =>
  `${facilityCode}::${value}`;

/**
 * Single-instance implementation, kept deliberately small — it exists so the
 * domain logic is complete and testable before the database choice is made.
 * See SessionRepository for why it cannot survive a second replica.
 */
@Injectable()
export class InMemorySessionRepository extends SessionRepository {
  private readonly bySessionId = new Map<string, Session>();
  private readonly byVisitNumber = new Map<string, string>();

  save(session: Session): Promise<Session> {
    // Stored frozen so a caller holding a reference cannot mutate the record
    // behind the state machine's back.
    const stored = Object.freeze({ ...session });
    this.bySessionId.set(key(session.facilityCode, session.sessionId), stored);
    this.byVisitNumber.set(
      key(session.facilityCode, session.visitNumber),
      session.sessionId,
    );
    return Promise.resolve(stored);
  }

  findById(facilityCode: string, sessionId: string): Promise<Session | null> {
    return Promise.resolve(
      this.bySessionId.get(key(facilityCode, sessionId)) ?? null,
    );
  }

  findByVisitNumber(
    facilityCode: string,
    visitNumber: string,
  ): Promise<Session | null> {
    const sessionId = this.byVisitNumber.get(key(facilityCode, visitNumber));
    if (!sessionId) return Promise.resolve(null);
    return this.findById(facilityCode, sessionId);
  }
}
