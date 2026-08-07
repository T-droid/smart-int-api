import { Body, Controller, Get, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsInt, IsString } from 'class-validator';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from '../bootstrap';
import { CommonModule } from './common.module';
import { ConfigModule } from '../config/config.module';
import { Public } from './decorators/public.decorator';
import { Facility } from './decorators/facility.decorator';
import { RequiresFeature } from './guards/feature-flag.guard';
import { Idempotent } from './interceptors/idempotency.interceptor';
import { ErrorCode } from './errors/error-codes';
import { IntegrationError } from './errors/integration.error';
import { CORRELATION_HEADER } from './context/request-context';
import { raw, type ApiFailure, type ApiSuccess } from './dto/api-response';

// supertest types `body` as `any`; these narrow it to the envelope contract so
// a change to that shape breaks the tests rather than passing silently.
const failure = (res: { body: unknown }): ApiFailure => res.body as ApiFailure;

const success = <T = unknown>(res: { body: unknown }): ApiSuccess<T> =>
  res.body as ApiSuccess<T>;

const errorContext = (res: { body: unknown }) =>
  (failure(res).error.context ?? {}) as {
    endpoint?: string;
    violations?: string[];
  };

class ChargeDto {
  @IsString() itemCode!: string;
  @IsInt() quantity!: number;
}

@Controller('probe')
class ProbeController {
  @Public()
  @Get('open')
  open() {
    return raw({ status: 'ok' });
  }

  @Get('guarded')
  guarded(@Facility() facility: string) {
    return { facility };
  }

  @Get('planned')
  @RequiresFeature('sbbRules', 'POST /api/sbb-rules')
  planned() {
    return { unreachable: true };
  }

  @Get('boom')
  boom() {
    throw new IntegrationError(
      ErrorCode.CARD_NOT_FORWARDED,
      'card not forwarded',
      {
        detail: 'Forward the card on SmartLink.',
      },
    );
  }

  @Get('bug')
  bug() {
    throw new Error('secret detail: password=hunter2');
  }

  @Post('charge')
  @Idempotent()
  charge(@Body() body: ChargeDto) {
    return {
      accepted: body.itemCode,
      ref: Math.random().toString(36).slice(2),
    };
  }
}

// Credentials and facility keys come from test/jest.setup.ts, which has to run
// before ConfigModule is imported — see the note in that file.
describe('global pipeline', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, CommonModule],
      controllers: [ProbeController],
    }).compile();

    app = configureApp(moduleRef.createNestApplication());
    app.useLogger(false);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  // getHttpServer() is typed `any`; narrowing here keeps every supertest call
  // below type-checked instead of silently accepting anything.
  const server = (): App => app.getHttpServer() as App;

  describe('ApiKeyGuard', () => {
    it('rejects a request with no key', async () => {
      const res = await request(server()).get('/probe/guarded').expect(401);
      expect(failure(res).error.code).toBe(ErrorCode.UNAUTHORIZED);
      expect(failure(res).error.retryable).toBe(false);
    });

    it('rejects an unknown key', async () => {
      await request(server())
        .get('/probe/guarded')
        .set('x-api-key', 'not-a-real-key')
        .expect(401);
    });

    it('resolves the facility the key belongs to', async () => {
      const res = await request(server())
        .get('/probe/guarded')
        .set('x-api-key', 'key-beta')
        .expect(200);
      expect(success(res).data).toEqual({ facility: 'AGAKHAN' });
    });

    it('lets @Public routes through unauthenticated', async () => {
      const res = await request(server()).get('/probe/open').expect(200);
      // raw() opts out of the envelope
      expect(res.body).toEqual({ status: 'ok' });
    });
  });

  describe('CorrelationMiddleware', () => {
    it('echoes a supplied correlation id', async () => {
      const res = await request(server())
        .get('/probe/guarded')
        .set('x-api-key', 'key-alpha')
        .set(CORRELATION_HEADER, 'hmis-visit-123');
      expect(res.headers[CORRELATION_HEADER]).toBe('hmis-visit-123');
      expect(success(res).meta.correlationId).toBe('hmis-visit-123');
    });

    it('generates one when absent, and correlates failures too', async () => {
      const res = await request(server()).get('/probe/guarded').expect(401);
      expect(res.headers[CORRELATION_HEADER]).toMatch(/^[0-9a-f-]{36}$/);
      expect(success(res).meta.correlationId).toBe(
        res.headers[CORRELATION_HEADER],
      );
    });
  });

  describe('FeatureFlagGuard', () => {
    it('answers 501 with the reason while the flag is off', async () => {
      const res = await request(server())
        .get('/probe/planned')
        .set('x-api-key', 'key-alpha')
        .expect(501);
      expect(failure(res).error.code).toBe(ErrorCode.FEATURE_NOT_PROVISIONED);
      expect(errorContext(res).endpoint).toBe('POST /api/sbb-rules');
    });
  });

  describe('AllExceptionsFilter', () => {
    it('maps an IntegrationError onto its code and status', async () => {
      const res = await request(server())
        .get('/probe/boom')
        .set('x-api-key', 'key-alpha')
        .expect(409);
      expect(failure(res).error).toMatchObject({
        code: ErrorCode.CARD_NOT_FORWARDED,
        detail: 'Forward the card on SmartLink.',
        retryable: true,
      });
    });

    it('withholds the message of an unexpected error', async () => {
      const res = await request(server())
        .get('/probe/bug')
        .set('x-api-key', 'key-alpha')
        .expect(500);
      expect(failure(res).error.code).toBe(ErrorCode.INTERNAL_ERROR);
      expect(JSON.stringify(failure(res))).not.toContain('hunter2');
    });

    it('reports validation failures as VALIDATION_FAILED with the violations', async () => {
      const res = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .set('idempotency-key', 'v-1')
        .send({ itemCode: 'PARA500', quantity: 'two' })
        .expect(422);
      expect(failure(res).error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(errorContext(res).violations!.join(' ')).toContain('quantity');
    });

    it('rejects fields the caller must not supply', async () => {
      const res = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .set('idempotency-key', 'v-2')
        .send({ itemCode: 'PARA500', quantity: 1, location_code: '9999' })
        .expect(422);
      expect(errorContext(res).violations!.join(' ')).toContain(
        'location_code',
      );
    });
  });

  describe('IdempotencyInterceptor', () => {
    it('requires a key on mutating routes', async () => {
      const res = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .send({ itemCode: 'PARA500', quantity: 1 })
        .expect(400);
      expect(failure(res).error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    });

    it('replays the original response for a repeated key', async () => {
      const send = () =>
        request(server())
          .post('/probe/charge')
          .set('x-api-key', 'key-alpha')
          .set('idempotency-key', 'claim-777')
          .send({ itemCode: 'PARA500', quantity: 1 })
          .expect(201);

      const first = await send();
      const second = await send();
      // The double-click produced one result, not two.
      expect(success<{ ref: string }>(second).data.ref).toBe(
        success<{ ref: string }>(first).data.ref,
      );
    });

    it('refuses a key reused with a different payload', async () => {
      await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .set('idempotency-key', 'claim-888')
        .send({ itemCode: 'PARA500', quantity: 1 })
        .expect(201);

      const res = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .set('idempotency-key', 'claim-888')
        .send({ itemCode: 'AMOX250', quantity: 5 })
        .expect(409);
      expect(failure(res).error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    });

    it('scopes keys per facility', async () => {
      const body = { itemCode: 'PARA500', quantity: 1 };
      const alpha = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-alpha')
        .set('idempotency-key', 'shared-key')
        .send(body)
        .expect(201);

      const beta = await request(server())
        .post('/probe/charge')
        .set('x-api-key', 'key-beta')
        .set('idempotency-key', 'shared-key')
        .send(body)
        .expect(201);

      expect(success<{ ref: string }>(beta).data.ref).not.toBe(
        success<{ ref: string }>(alpha).data.ref,
      );
    });
  });
});
