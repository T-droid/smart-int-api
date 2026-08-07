import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { configureApp } from './bootstrap';
import { buildConfig } from './swagger';
import { CommonModule } from './common/common.module';
import { ConfigModule } from './config/config.module';
import { FACILITY_KEY } from './common/decorators/api-docs.decorator';
import { SessionController } from './session/session.controller';
import { SessionGateway } from './session/session.gateway';
import { InMemorySessionRepository } from './session/in-memory-session.repository';
import { SessionRepository } from './session/session.repository';
import { SessionService } from './session/session.service';

/**
 * A malformed decorator only fails when someone opens the page, which is
 * usually the HMIS team rather than us. Generating the document here moves that
 * failure into the build.
 */
describe('OpenAPI document', () => {
  let app: INestApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, CommonModule],
      controllers: [SessionController],
      providers: [
        SessionService,
        { provide: SessionGateway, useValue: {} },
        { provide: SessionRepository, useClass: InMemorySessionRepository },
      ],
    }).compile();

    app = configureApp(moduleRef.createNestApplication());
    app.useLogger(false);
    await app.init();

    document = SwaggerModule.createDocument(app, buildConfig());
  });

  afterAll(async () => {
    await app?.close();
  });

  it('registers the facility API key scheme', () => {
    const scheme = document.components?.securitySchemes?.[FACILITY_KEY];
    expect(scheme).toMatchObject({
      type: 'apiKey',
      name: 'x-api-key',
      in: 'header',
    });
  });

  it('documents every session route', () => {
    expect(Object.keys(document.paths).sort()).toEqual([
      '/sessions/activate',
      '/sessions/{sessionId}',
      '/sessions/{sessionId}/close',
    ]);
  });

  const activate = () => document.paths['/sessions/activate'].post!;

  it('describes the response envelope, not the bare handler return', () => {
    // The interceptor wraps everything; if this regressed, every generated
    // client would be wrong about the `data` wrapper.
    const schema = activate().responses['200'];
    expect(JSON.stringify(schema)).toContain('SessionResponse');
    expect(JSON.stringify(schema)).toContain('data');
    expect(JSON.stringify(schema)).toContain('ApiMetaDto');
  });

  it('carries the idempotency header from the @Idempotent decorator', () => {
    const names = (activate().parameters ?? []).map((p) =>
      'name' in p ? p.name : '',
    );
    expect(names).toContain('idempotency-key');
    expect(names).toContain('x-correlation-id');
  });

  it('names the error codes for each documented failure status', () => {
    const responses = activate().responses;
    // The HMIS branches on these strings, so a bare status is not enough to
    // write a client against.
    expect(JSON.stringify(responses['409'])).toContain('CARD_NOT_FORWARDED');
    expect(JSON.stringify(responses['400'])).toContain(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    expect(JSON.stringify(responses['422'])).toContain('VALIDATION_FAILED');
    expect(JSON.stringify(responses['503'])).toContain('UPSTREAM_UNAVAILABLE');
  });

  it('marks the close route 501 straight from @RequiresFeature', () => {
    const close = document.paths['/sessions/{sessionId}/close'].post!;
    expect(JSON.stringify(close.responses['501'])).toContain(
      'FEATURE_NOT_PROVISIONED',
    );
  });

  it('requires the api key on every route', () => {
    for (const item of Object.values(document.paths)) {
      for (const method of ['get', 'post'] as const) {
        const operation = item[method];
        if (!operation) continue;
        expect(operation.security).toContainEqual({ [FACILITY_KEY]: [] });
        expect(operation.summary).toBeTruthy(); // no undocumented route ships
      }
    }
    expect(Object.keys(document.paths).length).toBeGreaterThan(0);
  });

  it('documents the request body fields with examples', () => {
    const body = document.components?.schemas?.ActivateVisitDto;
    expect(JSON.stringify(body)).toContain('UHID-9');
    expect(JSON.stringify(body)).toContain('V-100');
  });
});
