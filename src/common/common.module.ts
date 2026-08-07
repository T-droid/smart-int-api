import {
  Global,
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { AllExceptionsFilter } from './filters/all-exceptions.filter';
import { ApiKeyGuard } from './guards/api-key.guard';
import { FeatureFlagGuard } from './guards/feature-flag.guard';
import { IdempotencyStore } from './idempotency/idempotency.store';
import { InMemoryIdempotencyStore } from './idempotency/in-memory-idempotency.store';
import { CorrelationMiddleware } from './middleware/correlation.middleware';
import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';
import { ResponseEnvelopeInterceptor } from './interceptors/response-envelope.interceptor';

/**
 * Cross-cutting building blocks. Global because every feature module needs the
 * guards and the idempotency store, and none of them should have to say so.
 *
 * The guards, interceptors and filter are provided but not bound here — they
 * are registered in `bootstrap.ts` so their order is readable in one place.
 * The correlation middleware is the exception: only a module can apply
 * middleware, and it must run ahead of everything else.
 */
@Global()
@Module({
  providers: [
    ApiKeyGuard,
    FeatureFlagGuard,
    ResponseEnvelopeInterceptor,
    IdempotencyInterceptor,
    AllExceptionsFilter,
    { provide: IdempotencyStore, useClass: InMemoryIdempotencyStore },
  ],
  exports: [
    ApiKeyGuard,
    FeatureFlagGuard,
    ResponseEnvelopeInterceptor,
    IdempotencyInterceptor,
    AllExceptionsFilter,
    IdempotencyStore,
  ],
})
export class CommonModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationMiddleware)
      .forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
