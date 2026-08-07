import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'smartint:isPublic';

/**
 * Opts a route out of ApiKeyGuard. Health and readiness probes only — every
 * business route stays authenticated.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
