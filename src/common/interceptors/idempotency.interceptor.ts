import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiHeader } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { ApiFailure } from '../decorators/api-docs.decorator';
import {
  Observable,
  from,
  of,
  switchMap,
  tap,
  throwError,
  catchError,
} from 'rxjs';
import { RequestContextStore } from '../context/request-context';
import { ErrorCode } from '../errors/error-codes';
import { IntegrationError } from '../errors/integration.error';
import { IdempotencyStore } from '../idempotency/idempotency.store';

export const IDEMPOTENT_KEY = 'smartint:idempotent';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/**
 * Marks a route as requiring an Idempotency-Key. Apply to every mutating route:
 * cashiers double-click, and a duplicate POST /api/claims is a duplicate claim
 * that has to be reconciled by hand.
 *
 * Carries its own OpenAPI documentation so the published contract cannot drift
 * from the enforcement — one decorator produces both.
 */
export const Idempotent = () =>
  applyDecorators(
    SetMetadata(IDEMPOTENT_KEY, true),
    ApiHeader({
      name: IDEMPOTENCY_HEADER,
      required: true,
      description:
        'Stable key identifying this action. Reuse the same key when retrying and the original response is replayed rather than the action repeated. ' +
        'Reusing a key with a different body is refused (409 IDEMPOTENCY_KEY_REUSED), as is a retry that arrives while the original is still running ' +
        '(409 IDEMPOTENT_REQUEST_IN_FLIGHT). Keys are scoped per facility.',
      example: 'visit-V-100-activate',
    }),
    ApiFailure(400, 'Idempotency-Key header missing', [
      ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
    ]),
  );

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly store: IdempotencyStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const required = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<{
      headers: Record<string, string | string[] | undefined>;
      method: string;
      originalUrl?: string;
      url?: string;
      body?: unknown;
    }>();

    const raw = request.headers[IDEMPOTENCY_HEADER];
    const supplied = (Array.isArray(raw) ? raw[0] : raw)?.trim();

    if (!supplied) {
      return throwError(
        () =>
          new IntegrationError(
            ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
            'Missing Idempotency-Key',
            {
              detail: `Send a stable ${IDEMPOTENCY_HEADER} header — reuse it when retrying the same action.`,
            },
          ),
      );
    }

    // Scoped by facility so two hospitals cannot collide on a shared key.
    const facility = RequestContextStore.get()?.facilityCode ?? 'unknown';
    const path = request.originalUrl ?? request.url ?? '';
    const storeKey = `${facility}:${request.method}:${path}:${supplied}`;
    const fingerprint = this.fingerprint(request.method, path, request.body);

    return from(this.store.begin(storeKey, fingerprint)).pipe(
      switchMap((result) => {
        switch (result.outcome) {
          case 'replay':
            this.logger.log(
              `replaying ${request.method} ${path} key=${supplied}`,
            );
            http.getResponse<{ statusCode: number }>().statusCode =
              result.record.statusCode;
            return of(result.record.body);

          case 'in-flight':
            return throwError(
              () =>
                new IntegrationError(
                  ErrorCode.IDEMPOTENT_REQUEST_IN_FLIGHT,
                  'An identical request is still being processed',
                  {
                    detail:
                      'Wait for the original request to finish, then retry.',
                  },
                ),
            );

          case 'fingerprint-mismatch':
            return throwError(
              () =>
                new IntegrationError(
                  ErrorCode.IDEMPOTENCY_KEY_REUSED,
                  'This Idempotency-Key was already used with a different payload',
                  { detail: 'Generate a new key for a new action.' },
                ),
            );

          case 'acquired':
            return next.handle().pipe(
              tap({
                next: (body) => {
                  void this.store.complete(storeKey, {
                    fingerprint,
                    statusCode: http.getResponse<{ statusCode: number }>()
                      .statusCode,
                    body,
                    completedAt: Date.now(),
                  });
                },
              }),
              // A failed attempt must not burn the key — the cashier will retry.
              catchError((error: unknown) => {
                void this.store.abandon(storeKey);
                return throwError(() => error);
              }),
            );
        }
      }),
    );
  }

  private fingerprint(method: string, path: string, body: unknown): string {
    const payload = body === undefined ? '' : JSON.stringify(body);
    return createHash('sha256')
      .update(`${method}\n${path}\n${payload}`)
      .digest('hex');
  }
}
