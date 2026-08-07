import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiFailure } from '../decorators/api-docs.decorator';
import { ErrorCode } from '../errors/error-codes';
import {
  AppConfigService,
  type FeatureName,
} from '../../config/app-config.service';
import { FeatureNotProvisionedError } from '../errors/integration.error';

export const FEATURE_KEY = 'smartint:feature';

/**
 * Marks a route as depending on a Smart endpoint that may not be provisioned.
 * The route stays in the contract either way — it just answers 501 with a
 * specific reason until the flag is turned on.
 */
export const RequiresFeature = (feature: FeatureName, endpoint: string) =>
  applyDecorators(
    SetMetadata(FEATURE_KEY, { feature, endpoint }),
    ApiFailure(
      501,
      `Depends on \`${endpoint}\`, which Smart has not provisioned in this environment. The route is part of the contract and will start working when the flag is switched on — no client change required.`,
      [ErrorCode.FEATURE_NOT_PROVISIONED],
    ),
  );

@Injectable()
export class FeatureFlagGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: AppConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const requirement = this.reflector.getAllAndOverride<{
      feature: FeatureName;
      endpoint: string;
    }>(FEATURE_KEY, [context.getHandler(), context.getClass()]);

    if (!requirement) return true;
    if (this.config.isEnabled(requirement.feature)) return true;

    throw new FeatureNotProvisionedError(
      requirement.feature,
      requirement.endpoint,
    );
  }
}
