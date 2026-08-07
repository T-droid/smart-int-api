import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ApiKeyGuard } from './common/guards/api-key.guard';
import { FeatureFlagGuard } from './common/guards/feature-flag.guard';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';

/**
 * Applies the global pipeline. Shared by `main.ts` and the tests so the two can
 * never drift — a test that passes against a different guard order proves
 * nothing about production.
 */
export function configureApp(app: INestApplication): INestApplication {
  // The request context is opened by CorrelationMiddleware, which CommonModule
  // applies ahead of all of this — guards run before interceptors, so an
  // interceptor would be too late to correlate an auth failure.

  // Guards run in registration order. ApiKeyGuard first, so an unauthenticated
  // caller never learns which features are provisioned.
  app.useGlobalGuards(app.get(ApiKeyGuard), app.get(FeatureFlagGuard));

  // Envelope before idempotency, so a replayed response is stored in the same
  // shape a fresh one is returned in.
  app.useGlobalInterceptors(
    app.get(ResponseEnvelopeInterceptor),
    app.get(IdempotencyInterceptor),
  );

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      // Identifiers such as location_code must be echoed from the provenance
      // snapshot. Rejecting them outright is safer than silently stripping them
      // and letting the HMIS believe the value it sent was used.
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );

  app.useGlobalFilters(app.get(AllExceptionsFilter));

  app.enableCors({
    origin: false,
    allowedHeaders: [
      'content-type',
      'x-api-key',
      'x-correlation-id',
      'idempotency-key',
    ],
    exposedHeaders: ['x-correlation-id'],
  });

  return app;
}
