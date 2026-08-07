import { Test } from '@nestjs/testing';
import { AppConfigService } from '../config/app-config.service';
import { ConfigModule } from '../config/config.module';
import { ErrorCode } from '../common/errors/error-codes';
import type { IntegrationError } from '../common/errors/integration.error';
import { InMemorySessionRepository } from './in-memory-session.repository';
import {
  OUTPATIENT_LIFETIME_MS,
  SessionStatus,
  SessionType,
} from './domain/session.types';
import { SessionGateway } from './session.gateway';
import { SessionRepository } from './session.repository';
import { SessionService } from './session.service';

const FACILITY = 'KIJABE';

const pendingSession = () => ({
  sessionId: 'sess-77',
  patientNumber: 'UHID-9',
  sessionType: SessionType.OUTPATIENT,
  openedAt: new Date(),
});

describe('SessionService', () => {
  let service: SessionService;
  let repository: SessionRepository;
  let gateway: jest.Mocked<
    Pick<
      SessionGateway,
      'findPendingSession' | 'bindVisitNumber' | 'closeSession'
    >
  >;

  beforeEach(async () => {
    gateway = {
      findPendingSession: jest.fn(),
      bindVisitNumber: jest.fn().mockResolvedValue(undefined),
      closeSession: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule],
      providers: [
        SessionService,
        { provide: SessionGateway, useValue: gateway },
        { provide: SessionRepository, useClass: InMemorySessionRepository },
      ],
    }).compile();

    service = moduleRef.get(SessionService);
    repository = moduleRef.get(SessionRepository);
  });

  const activateOnce = () => {
    gateway.findPendingSession.mockResolvedValue(pendingSession());
    return service.activateVisit({
      facilityCode: FACILITY,
      patientNumber: 'UHID-9',
      visitNumber: 'V-100',
    });
  };

  describe('activateVisit', () => {
    it('binds the visit number and stores an ACTIVE session', async () => {
      const session = await activateOnce();

      expect(gateway.bindVisitNumber).toHaveBeenCalledWith('sess-77', 'V-100');
      expect(session.status).toBe(SessionStatus.ACTIVE);
      expect(
        await repository.findByVisitNumber(FACILITY, 'V-100'),
      ).toMatchObject({
        sessionId: 'sess-77',
      });
    });

    it('does not bind twice when the same visit is activated again', async () => {
      await activateOnce();
      const again = await activateOnce();

      // The cashier's screen may retry with a fresh idempotency key, which the
      // HTTP layer would let through — the domain has to be safe on its own.
      expect(gateway.bindVisitNumber).toHaveBeenCalledTimes(1);
      expect(again.sessionId).toBe('sess-77');
    });

    it('raises CARD_NOT_FORWARDED when no pending session appears', async () => {
      gateway.findPendingSession.mockResolvedValue(null);

      await expect(
        service.activateVisit({
          facilityCode: FACILITY,
          patientNumber: 'UHID-404',
          visitNumber: 'V-404',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CARD_NOT_FORWARDED,
        retryable: true,
      });

      expect(gateway.bindVisitNumber).not.toHaveBeenCalled();
    });

    it('polls within the window and succeeds if the card arrives late', async () => {
      // The cashier created the visit a moment before forwarding the card.
      gateway.findPendingSession
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue(pendingSession());

      const session = await service.activateVisit({
        facilityCode: FACILITY,
        patientNumber: 'UHID-9',
        visitNumber: 'V-100',
      });

      expect(gateway.findPendingSession.mock.calls.length).toBeGreaterThan(1);
      expect(session.status).toBe(SessionStatus.ACTIVE);
    });

    it('gives up inside the configured window rather than hanging the screen', async () => {
      gateway.findPendingSession.mockResolvedValue(null);
      const { windowMs } = (service as unknown as { config: AppConfigService })
        .config.activateRetry;

      const startedAt = Date.now();
      await expect(
        service.activateVisit({
          facilityCode: FACILITY,
          patientNumber: 'UHID-404',
          visitNumber: 'V-404',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.CARD_NOT_FORWARDED });

      expect(Date.now() - startedAt).toBeLessThanOrEqual(windowMs + 250);
    });
  });

  describe('rebindBeforeUpload', () => {
    it('re-binds the same visit number and advances lastBoundAt', async () => {
      const activated = await activateOnce();
      await new Promise((resolve) => setTimeout(resolve, 5));

      const rebound = await service.rebindBeforeUpload(FACILITY, 'sess-77');

      // Smart requires this before every upload even though the session is
      // already active; skipping it is what fails a claim at the switch.
      expect(gateway.bindVisitNumber).toHaveBeenCalledTimes(2);
      expect(gateway.bindVisitNumber).toHaveBeenLastCalledWith(
        'sess-77',
        'V-100',
      );
      expect(rebound.lastBoundAt.getTime()).toBeGreaterThan(
        activated.lastBoundAt.getTime(),
      );
    });

    it('refuses to re-bind an expired session', async () => {
      const session = await activateOnce();
      await repository.save({
        ...session,
        expiresAt: new Date(Date.now() - 1),
      });

      await expect(
        service.rebindBeforeUpload(FACILITY, 'sess-77'),
      ).rejects.toMatchObject({
        code: ErrorCode.SESSION_EXPIRED,
      });
      expect(gateway.bindVisitNumber).toHaveBeenCalledTimes(1);
    });
  });

  describe('requireUsable', () => {
    it('reports SESSION_NOT_FOUND for an unknown id', async () => {
      await expect(
        service.requireUsable(FACILITY, 'nope'),
      ).rejects.toMatchObject({
        code: ErrorCode.SESSION_NOT_FOUND,
      });
    });

    it('does not leak sessions across facilities', async () => {
      await activateOnce();
      await expect(
        service.requireUsable('AGAKHAN', 'sess-77'),
      ).rejects.toMatchObject({
        code: ErrorCode.SESSION_NOT_FOUND,
      });
    });

    it('persists the EXPIRED status the first time expiry is observed', async () => {
      const session = await activateOnce();
      await repository.save({
        ...session,
        expiresAt: new Date(Date.now() - OUTPATIENT_LIFETIME_MS),
      });

      await expect(
        service.requireUsable(FACILITY, 'sess-77'),
      ).rejects.toMatchObject({
        code: ErrorCode.SESSION_EXPIRED,
      });

      const stored = await repository.findById(FACILITY, 'sess-77');
      expect(stored?.status).toBe(SessionStatus.EXPIRED);
    });
  });

  describe('closeSession', () => {
    it('is refused while FEATURE_CLOSE_SESSION is off', async () => {
      await activateOnce();

      const error = await service
        .closeSession(FACILITY, 'sess-77')
        .catch((e: IntegrationError) => e);

      expect(error).toMatchObject({ code: ErrorCode.FEATURE_NOT_PROVISIONED });
      expect(gateway.closeSession).not.toHaveBeenCalled();
    });
  });
});
