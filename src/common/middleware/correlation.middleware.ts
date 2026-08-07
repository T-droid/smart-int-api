import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CORRELATION_HEADER,
  RequestContext,
  RequestContextStore,
} from '../context/request-context';

interface Req {
  headers: Record<string, string | string[] | undefined>;
  method: string;
  originalUrl?: string;
  url?: string;
}

interface Res {
  setHeader(name: string, value: string): void;
}

/**
 * Establishes the AsyncLocalStorage scope for the request.
 *
 * This is middleware rather than an interceptor for two reasons, both of which
 * a passing test would otherwise hide:
 *
 *  1. Guards run *before* interceptors, so a context opened by an interceptor
 *     does not exist yet when ApiKeyGuard resolves the facility — and a 401
 *     thrown by that guard would carry no correlation id at all.
 *  2. An interceptor returns an Observable. Wrapping `next.handle()` in
 *     `als.run()` only holds the scope while the Observable is *constructed*;
 *     RxJS subscribes afterwards, outside it.
 *
 * Middleware calls `next()` synchronously inside the scope, so the guard, the
 * interceptors, the handler and the exception filter all run within it.
 */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(request: Req, response: Res, next: () => void): void {
    const inbound = request.headers[CORRELATION_HEADER];
    const supplied = Array.isArray(inbound) ? inbound[0] : inbound;

    const context: RequestContext = {
      correlationId: supplied?.trim() || randomUUID(),
      method: request.method,
      path: request.originalUrl ?? request.url ?? '',
      startedAt: Date.now(),
    };

    // Echoed back so the HMIS can log the same id against its own visit record.
    response.setHeader(CORRELATION_HEADER, context.correlationId);

    RequestContextStore.run(context, next);
  }
}
