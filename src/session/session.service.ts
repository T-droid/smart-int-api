import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import {
  CardNotForwardedError,
  FeatureNotProvisionedError,
} from '../common/errors/integration.error';
import { ErrorCode } from '../common/errors/error-codes';
import { IntegrationError } from '../common/errors/integration.error';
import { sleep } from '../smart/http/retry';
import {
  activate,
  assertUsable,
  isExpired,
  markClosed,
  markExpired,
  markRebound,
} from './domain/session-state.machine';
import {
  type PendingSession,
  type Session,
  SessionStatus,
} from './domain/session.types';
import { SessionGateway } from './session.gateway';
import { SessionRepository } from './session.repository';

export interface ActivateInput {
  facilityCode: string;
  patientNumber: string;
  /** The hospital's own visit number, created before this call. */
  visitNumber: string;
}

/**
 * The session half of the encounter: find what SmartLink created, bind our
 * visit to it, keep the binding fresh, and close it when the claim is done.
 *
 * Deliberately knows nothing about members, benefits or claims — the
 * orchestrator composes this with the other modules.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly gateway: SessionGateway,
    private readonly repository: SessionRepository,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Binds a hospital visit to the pending Smart session, activating it.
   *
   * Re-activating the same visit number returns the existing session rather
   * than binding twice — the cashier's screen may retry, and the HTTP-level
   * idempotency key does not cover a retry that arrives with a new key.
   */
  async activateVisit(input: ActivateInput): Promise<Session> {
    const existing = await this.repository.findByVisitNumber(
      input.facilityCode,
      input.visitNumber,
    );
    if (
      existing &&
      existing.status === SessionStatus.ACTIVE &&
      !isExpired(existing, new Date())
    ) {
      this.logger.log(
        `visit ${input.visitNumber} already active on session ${existing.sessionId}`,
      );
      return existing;
    }

    const pending = await this.awaitPendingSession(input.patientNumber);

    await this.gateway.bindVisitNumber(pending.sessionId, input.visitNumber);

    const session = activate(
      pending,
      input.facilityCode,
      input.visitNumber,
      new Date(),
    );
    this.logger.log(
      `session ${session.sessionId} active · visit=${session.visitNumber} ` +
        `type=${session.sessionType} expires=${session.expiresAt?.toISOString() ?? 'on discharge'}`,
    );

    return this.repository.save(session);
  }

  /**
   * Re-binds the visit number immediately before a claim upload.
   *
   * Smart requires this even though the session is already active, and skipping
   * it is the most common cause of a claim failing at the switch. Exposed as
   * its own operation so the claim path cannot forget it.
   */
  async rebindBeforeUpload(
    facilityCode: string,
    sessionId: string,
  ): Promise<Session> {
    const session = await this.requireUsable(facilityCode, sessionId);
    await this.gateway.bindVisitNumber(session.sessionId, session.visitNumber);
    return this.repository.save(markRebound(session, new Date()));
  }

  /**
   * The gate for every billing and claim operation. Throws the specific reason
   * a session cannot be used, and persists an expiry the moment it is observed
   * so the next caller does not have to re-derive it.
   */
  async requireUsable(
    facilityCode: string,
    sessionId: string,
  ): Promise<Session> {
    const session = await this.repository.findById(facilityCode, sessionId);

    if (!session) {
      throw new IntegrationError(
        ErrorCode.SESSION_NOT_FOUND,
        'Unknown Smart session',
        {
          detail: 'Activate the visit before billing against it.',
          context: { sessionId },
        },
      );
    }

    const now = new Date();
    if (session.status === SessionStatus.ACTIVE && isExpired(session, now)) {
      await this.repository.save(markExpired(session));
    }

    return assertUsable(session, now);
  }

  async findByVisitNumber(
    facilityCode: string,
    visitNumber: string,
  ): Promise<Session | null> {
    return this.repository.findByVisitNumber(facilityCode, visitNumber);
  }

  /**
   * Closes the session so the card can start a new one. Specified by Smart but
   * not provisioned in the dev environment, so it sits behind its flag.
   */
  async closeSession(
    facilityCode: string,
    sessionId: string,
  ): Promise<Session> {
    if (!this.config.isEnabled('closeSession')) {
      throw new FeatureNotProvisionedError(
        'close_session',
        'PUT /api/visit/:id/close-session',
      );
    }

    const session = await this.requireUsable(facilityCode, sessionId);
    await this.gateway.closeSession(session.sessionId);
    return this.repository.save(markClosed(session, new Date()));
  }

  /**
   * Polls for the pending session within a bounded window.
   *
   * The cashier may create the visit in the HMIS a moment before, or a moment
   * after, the card is forwarded on SmartLink. A short wait absorbs that race;
   * anything longer holds the billing screen hostage for a condition only the
   * cashier can resolve, so we give up and say exactly what they must do.
   */
  private async awaitPendingSession(
    patientNumber: string,
  ): Promise<PendingSession> {
    const { windowMs, intervalMs } = this.config.activateRetry;
    const startedAt = Date.now();

    for (;;) {
      const pending = await this.gateway.findPendingSession(patientNumber);
      if (pending) return pending;

      const elapsed = Date.now() - startedAt;
      if (elapsed + intervalMs > windowMs) {
        this.logger.warn(
          `no pending session for ${patientNumber} after ${elapsed}ms`,
        );
        throw new CardNotForwardedError(patientNumber, elapsed);
      }

      await sleep(intervalMs);
    }
  }
}
