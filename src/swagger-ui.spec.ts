import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from './bootstrap';
import { setupSwagger } from './swagger';
import { AppConfigService } from './config/app-config.service';
import { CommonModule } from './common/common.module';
import { ConfigModule } from './config/config.module';
import { SessionController } from './session/session.controller';
import { SessionGateway } from './session/session.gateway';
import { InMemorySessionRepository } from './session/in-memory-session.repository';
import { SessionRepository } from './session/session.repository';
import { SessionService } from './session/session.service';

/**
 * The UI is only useful if it boots. These cover the two ways it silently
 * does not: assets failing to resolve, and the auth scheme going missing —
 * either of which leaves a blank page with no way to send x-api-key.
 */
describe('Swagger UI', () => {
  let app: INestApplication;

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
    setupSwagger(app, app.get(AppConfigService));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const server = (): App => app.getHttpServer() as App;

  it('serves the UI page', async () => {
    const res = await request(server()).get('/docs').expect(200);
    expect(res.headers['content-type']).toContain('text/html');
  });

  it('redirects the trailing-slash URL', async () => {
    // Without this the page loads but resolves its assets to /docs/docs/...,
    // so the bundle 404s and the Authorize button never renders.
    await request(server())
      .get('/docs/')
      .expect(301)
      .expect('location', '/docs');
  });

  it('serves every asset the page references', async () => {
    const page = await request(server()).get('/docs').expect(200);
    const referenced = [
      ...(page.text.match(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g) ?? []),
    ].map((tag) => tag.replace(/^(?:src|href)="\.\//, '').replace(/"$/, ''));

    expect(referenced.length).toBeGreaterThan(0);

    for (const asset of referenced) {
      await request(server()).get(`/${asset}`).expect(200);
    }
  });

  it('exposes the x-api-key scheme so the Authorize dialog can send it', async () => {
    const res = await request(server()).get('/docs/json').expect(200);
    const body = res.body as {
      components: {
        securitySchemes: Record<
          string,
          { type: string; in: string; name: string }
        >;
      };
    };

    expect(body.components.securitySchemes['facility-key']).toMatchObject({
      type: 'apiKey',
      in: 'header',
      name: 'x-api-key',
    });
  });

  it('sends the key as x-api-key when authorised', async () => {
    // What the Authorize dialog does: put the value in the x-api-key header.
    await request(server())
      .get('/sessions/anything')
      .set('x-api-key', 'key-alpha')
      .expect((res) => {
        expect(res.status).not.toBe(401);
      });
  });
});
