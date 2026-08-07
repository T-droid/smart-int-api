import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ErrorCode } from '../../common/errors/error-codes';
import { IntegrationError } from '../../common/errors/integration.error';
import { RequestContextStore } from '../../common/context/request-context';
import { SessionService } from '../session.service';

/**
 * Refuses any billing or claim route whose session is not usable.
 *
 * This is the "block billing until the card has been forwarded" rule, enforced
 * once at the edge instead of at the top of every handler. Apply it to
 * controllers whose routes carry a `:sessionId` parameter.
 */
@Injectable()
export class SessionActiveGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      params: Record<string, string>;
      facilityCode?: string;
      session?: unknown;
    }>();

    const sessionId = request.params.sessionId ?? request.params.id;
    if (!sessionId) {
      throw new IntegrationError(
        ErrorCode.SESSION_NOT_FOUND,
        'Route is guarded by SessionActiveGuard but carries no session id',
      );
    }

    const facilityCode =
      RequestContextStore.get()?.facilityCode ?? request.facilityCode;
    if (!facilityCode) {
      throw new IntegrationError(
        ErrorCode.UNAUTHORIZED,
        'No facility resolved for this request',
      );
    }

    // Attached so the handler does not have to load it a second time.
    request.session = await this.sessions.requireUsable(
      facilityCode,
      sessionId,
    );
    return true;
  }
}
