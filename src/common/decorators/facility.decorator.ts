import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { RequestContextStore } from '../context/request-context';

/**
 * Injects the facility code resolved by ApiKeyGuard. Guaranteed present on any
 * route the guard protects, so handlers can take it as a plain string.
 */
export const Facility = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string => {
    const fromContext = RequestContextStore.get()?.facilityCode;
    if (fromContext) return fromContext;

    // Fallback for execution contexts outside the ALS scope (e.g. some test setups).
    const request = ctx.switchToHttp().getRequest<{ facilityCode?: string }>();
    return request.facilityCode ?? 'unknown';
  },
);

/** Injects the correlation id for handlers that need to echo it explicitly. */
export const CorrelationId = createParamDecorator((): string => {
  return RequestContextStore.correlationId() ?? 'unknown';
});
