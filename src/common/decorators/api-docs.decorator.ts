import { applyDecorators, Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiHeader,
  ApiResponse,
  ApiSecurity,
  getSchemaPath,
  type ApiResponseOptions,
} from '@nestjs/swagger';
import { ApiFailureDto, ApiMetaDto } from '../dto/api-response.dto';
import type { ErrorCode } from '../errors/error-codes';

/** Name of the security scheme registered in swagger.ts. */
export const FACILITY_KEY = 'facility-key';

/**
 * Marks a controller as requiring the facility API key, and documents the
 * optional correlation header every route accepts.
 */
export const FACILITY_KEY_SCHEME = () =>
  applyDecorators(
    ApiSecurity(FACILITY_KEY),
    ApiHeader({
      name: 'x-correlation-id',
      required: false,
      description:
        'Your own request id. Echoed on the response and forwarded to Smart. Generated for you when omitted — send your visit id to make support calls traceable end to end.',
      example: 'hmis-visit-100',
    }),
  );

/**
 * Documents a success response in the envelope the ResponseEnvelopeInterceptor
 * actually produces.
 *
 * Without this, Swagger would show the handler's bare return type and every
 * generated client would be wrong about the `data` wrapper.
 */
export function ApiEnvelope<T extends Type<unknown>>(
  model: T,
  options: { status?: number; description?: string } = {},
) {
  return applyDecorators(
    ApiExtraModels(model, ApiMetaDto),
    ApiResponse({
      status: options.status ?? 200,
      description: options.description,
      schema: {
        type: 'object',
        required: ['data', 'meta'],
        properties: {
          data: { $ref: getSchemaPath(model) },
          meta: { $ref: getSchemaPath(ApiMetaDto) },
        },
      },
    }),
  );
}

/**
 * Documents a failure response and, crucially, names the exact error codes that
 * status can carry — the HMIS branches on those strings, so a status alone is
 * not enough to write a client against.
 */
export function ApiFailure(
  status: number,
  description: string,
  codes: readonly ErrorCode[],
) {
  const options: ApiResponseOptions = {
    status,
    description: `${description}\n\nPossible \`error.code\`: ${codes
      .map((code) => `\`${code}\``)
      .join(', ')}`,
    type: ApiFailureDto,
  };
  return applyDecorators(ApiExtraModels(ApiFailureDto), ApiResponse(options));
}

/**
 * The failures every authenticated route can return. Applied once at the
 * controller so each handler only has to declare what is specific to it.
 */
export function ApiCommonFailures() {
  return applyDecorators(
    ApiFailure(401, 'Missing or unrecognised API key', [
      'UNAUTHORIZED',
    ] as ErrorCode[]),
    ApiFailure(422, 'Request body failed validation', [
      'VALIDATION_FAILED',
    ] as ErrorCode[]),
    ApiFailure(500, 'Unexpected error — the message is withheld deliberately', [
      'INTERNAL_ERROR',
    ] as ErrorCode[]),
    ApiFailure(503, 'Smart could not be reached', [
      'UPSTREAM_UNAVAILABLE',
    ] as ErrorCode[]),
    ApiFailure(504, 'Smart did not respond in time', [
      'UPSTREAM_TIMEOUT',
    ] as ErrorCode[]),
  );
}
