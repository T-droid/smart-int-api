import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map, tap } from 'rxjs/operators';
import { RequestContextStore } from '../context/request-context';
import { ApiSuccess, isRaw } from '../dto/api-response';

/**
 * Wraps every successful handler result in the uniform envelope and records the
 * outcome. Handlers that must return an unwrapped body (health probes) opt out
 * with `raw()`.
 */
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Request');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((payload): unknown => {
        if (isRaw(payload)) return payload.body;

        const ctx = RequestContextStore.get();
        const envelope: ApiSuccess<unknown> = {
          data: payload ?? null,
          meta: {
            correlationId: ctx?.correlationId ?? 'unknown',
            durationMs: RequestContextStore.elapsedMs() ?? 0,
          },
        };
        return envelope;
      }),
      tap(() => {
        const ctx = RequestContextStore.get();
        if (!ctx) return;
        this.logger.log(
          `${ctx.method} ${ctx.path} ok ${RequestContextStore.elapsedMs()}ms ` +
            `facility=${ctx.facilityCode ?? '-'} cid=${ctx.correlationId}`,
        );
      }),
    );
  }
}
