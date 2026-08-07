import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { AppConfigService } from '../../config/app-config.service';
import { RequestContextStore } from '../context/request-context';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ErrorCode } from '../errors/error-codes';
import { IntegrationError } from '../errors/integration.error';

const HEADER = 'x-api-key';

/**
 * Authenticates the calling service and resolves which facility it speaks for.
 * Registered globally; health probes opt out with `@Public()`.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: AppConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      facilityCode?: string;
    }>();

    const presented = this.headerValue(request.headers[HEADER]);
    if (!presented) {
      throw new IntegrationError(ErrorCode.UNAUTHORIZED, 'Missing API key', {
        detail: `Send the facility's key in the ${HEADER} header.`,
      });
    }

    const facilityCode = this.resolveFacility(presented);
    if (!facilityCode) {
      throw new IntegrationError(
        ErrorCode.UNAUTHORIZED,
        'Unrecognised API key',
      );
    }

    request.facilityCode = facilityCode;
    RequestContextStore.set('facilityCode', facilityCode);
    return true;
  }

  private headerValue(raw: string | string[] | undefined): string | undefined {
    const value = Array.isArray(raw) ? raw[0] : raw;
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  }

  /**
   * Compared against every configured key rather than looked up by hash, so
   * the work done is independent of whether the key exists.
   */
  private resolveFacility(presented: string): string | undefined {
    const presentedBuffer = Buffer.from(presented);
    let matched: string | undefined;

    for (const [secret, facilityCode] of this.config.inboundApiKeys) {
      const secretBuffer = Buffer.from(secret);
      if (
        secretBuffer.length === presentedBuffer.length &&
        timingSafeEqual(secretBuffer, presentedBuffer)
      ) {
        matched = facilityCode;
      }
    }

    return matched;
  }
}
