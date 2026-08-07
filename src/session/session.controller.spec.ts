import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from '../bootstrap';
import { CommonModule } from '../common/common.module';
import { ConfigModule } from '../config/config.module';
import { ErrorCode } from '../common/errors/error-codes';
import type { ApiFailure, ApiSuccess } from '../common/dto/api-response';
import { OUTPATIENT_LIFETIME_MS, SessionType } from './domain/session.types';
import type { SessionResponse } from './dto/session.response';
import { SessionController } from './session.controller';
import { SessionGateway } from './session.gateway';
import { InMemorySessionRepository } from './in-memory-session.repository';
import { SessionRepository } from './session.repository';
import { SessionService } from './session.service';

const KEY = 'key-alpha'; // facility KIJABE, from test/jest.setup.ts

/**
 * Relative to now, not a fixed date. A hardcoded openedAt makes the session
 * expire for real once the wall clock passes its 24-hour window, so the suite
 * starts failing on a calendar date rather than on a code change.
 */
const OPENED_AT = new Date(Date.now() - 60_000);
const EXPIRES_AT = new Date(
  OPENED_AT.getTime() + OUTPATIENT_LIFETIME_MS,
).toISOString();

const failure = (res: { body: unknown }): ApiFailure => res.body as ApiFailure;
const session = (res: { body: unknown }): SessionResponse =>
  (res.body as ApiSuccess<SessionResponse>).data;

describe('SessionController', () => {
  let app: INestApplication;
  let gateway: {
    findPendingSession: jest.Mock;
    bindVisitNumber: jest.Mock;
    closeSession: jest.Mock;
  };

  beforeEach(async () => {
    gateway = {
      findPendingSession: jest.fn().mockResolvedValue({
        sessionId: 'sess-77',
        patientNumber: 'UHID-9',
        sessionType: SessionType.OUTPATIENT,
        openedAt: OPENED_AT,
      }),
      bindVisitNumber: jest.fn().mockResolvedValue(undefined),
      closeSession: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, CommonModule],
      controllers: [SessionController],
      providers: [
        SessionService,
        { provide: SessionGateway, useValue: gateway },
        { provide: SessionRepository, useClass: InMemorySessionRepository },
      ],
    }).compile();

    // The real global pipeline, so guards, validation and idempotency are
    // exercised rather than assumed.
    app = configureApp(moduleRef.createNestApplication());
    app.useLogger(false);
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  const server = (): App => app.getHttpServer() as App;

  const activate = (body: Record<string, unknown>, idempotencyKey = 'act-1') =>
    request(server())
      .post('/sessions/activate')
      .set('x-api-key', KEY)
      .set('idempotency-key', idempotencyKey)
      .send(body);

  describe('POST /sessions/activate', () => {
    it('binds the visit and returns the activated session', async () => {
      const res = await activate({
        patientNumber: 'UHID-9',
        visitNumber: 'V-100',
      }).expect(200);

      expect(gateway.bindVisitNumber).toHaveBeenCalledWith('sess-77', 'V-100');
      expect(session(res)).toMatchObject({
        sessionId: 'sess-77',
        visitNumber: 'V-100',
        status: 'ACTIVE',
        sessionType: 'OUTPATIENT',
        // 24 hours after Smart opened it, not after we activated it.
        expiresAt: EXPIRES_AT,
      });
    });

    it('rejects an unauthenticated caller before touching Smart', async () => {
      await request(server())
        .post('/sessions/activate')
        .set('idempotency-key', 'act-x')
        .send({ patientNumber: 'UHID-9', visitNumber: 'V-100' })
        .expect(401);

      expect(gateway.findPendingSession).not.toHaveBeenCalled();
    });

    it('requires an idempotency key', async () => {
      const res = await request(server())
        .post('/sessions/activate')
        .set('x-api-key', KEY)
        .send({ patientNumber: 'UHID-9', visitNumber: 'V-100' })
        .expect(400);

      expect(failure(res).error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
      expect(gateway.findPendingSession).not.toHaveBeenCalled();
    });

    it('rejects identifiers the caller must not supply', async () => {
      // location_code and session_id are echoed from the provenance snapshot;
      // accepting them here is how a claim ends up with an invented value.
      const res = await activate({
        patientNumber: 'UHID-9',
        visitNumber: 'V-100',
        location_code: '9999',
        session_id: 'forged',
      }).expect(422);

      expect(failure(res).error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(gateway.findPendingSession).not.toHaveBeenCalled();
    });

    it('rejects a missing visit number', async () => {
      const res = await activate({ patientNumber: 'UHID-9' }).expect(422);
      expect(failure(res).error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('answers 409 CARD_NOT_FORWARDED when the card was never forwarded', async () => {
      gateway.findPendingSession.mockResolvedValue(null);

      const res = await activate({
        patientNumber: 'UHID-404',
        visitNumber: 'V-404',
      }).expect(409);

      expect(failure(res).error).toMatchObject({
        code: ErrorCode.CARD_NOT_FORWARDED,
        // The HMIS shows this to the cashier verbatim.
        detail:
          'Read the member card on SmartLink and click FORWARD, then retry.',
        retryable: true,
      });
    });

    it('replays rather than binding twice on a double-click', async () => {
      const body = { patientNumber: 'UHID-9', visitNumber: 'V-100' };
      const first = await activate(body, 'dbl').expect(200);
      const second = await activate(body, 'dbl').expect(200);

      expect(gateway.bindVisitNumber).toHaveBeenCalledTimes(1);
      expect(session(second)).toEqual(session(first));
    });
  });

  describe('GET /sessions/:sessionId', () => {
    it('returns the session once activated', async () => {
      await activate({ patientNumber: 'UHID-9', visitNumber: 'V-100' }).expect(
        200,
      );

      const res = await request(server())
        .get('/sessions/sess-77')
        .set('x-api-key', KEY)
        .expect(200);

      expect(session(res).sessionId).toBe('sess-77');
    });

    it('explains the mistake when a GET hits the activate route', async () => {
      // GET /sessions/:sessionId matches "activate", so the naive answer is
      // "unknown session: activate" — true, and useless to whoever sent it.
      const res = await request(server())
        .get('/sessions/activate')
        .set('x-api-key', KEY)
        .expect(404);

      expect(failure(res).error.detail).toContain('POST /sessions/activate');
    });

    it('answers 404 for a session this facility never activated', async () => {
      const res = await request(server())
        .get('/sessions/sess-unknown')
        .set('x-api-key', KEY)
        .expect(404);

      expect(failure(res).error.code).toBe(ErrorCode.SESSION_NOT_FOUND);
    });
  });

  describe('POST /sessions/:sessionId/close', () => {
    it('answers 501 while FEATURE_CLOSE_SESSION is off', async () => {
      await activate({ patientNumber: 'UHID-9', visitNumber: 'V-100' }).expect(
        200,
      );

      const res = await request(server())
        .post('/sessions/sess-77/close')
        .set('x-api-key', KEY)
        .set('idempotency-key', 'close-1')
        .expect(501);

      expect(failure(res).error.code).toBe(ErrorCode.FEATURE_NOT_PROVISIONED);
      expect(gateway.closeSession).not.toHaveBeenCalled();
    });
  });
});
