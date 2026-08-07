import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import { RequestContextStore } from '../context/request-context';
import { ApiFailure } from '../dto/api-response';
import { ErrorCode, isRetryable, statusForCode } from '../errors/error-codes';
import { IntegrationError, SmartApiError } from '../errors/integration.error';
import { redact, redactString } from '../logging/redact';

interface Normalised {
  status: number;
  code: ErrorCode;
  message: string;
  detail?: string;
  context?: Record<string, unknown>;
  /** Internal-only; logged but never sent. */
  cause?: unknown;
}

/**
 * The outermost boundary. Nothing leaves this service except the ApiFailure
 * shape — an upstream 401 or an axios stack trace reaching the HMIS would be
 * both a support problem and a credential-leak risk.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  constructor(private readonly config: AppConfigService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();

    const normalised = this.normalise(exception);
    const ctx = RequestContextStore.get();

    const body: ApiFailure = {
      error: {
        code: normalised.code,
        message: normalised.message,
        detail: normalised.detail,
        retryable: isRetryable(normalised.code),
        context: normalised.context ? redact(normalised.context) : undefined,
      },
      meta: {
        correlationId: ctx?.correlationId ?? 'unknown',
        durationMs: RequestContextStore.elapsedMs() ?? 0,
      },
    };

    this.log(normalised, exception, ctx);
    response.status(normalised.status).json(body);
  }

  private normalise(exception: unknown): Normalised {
    if (exception instanceof SmartApiError) {
      return {
        status: exception.status,
        code: exception.code,
        message: exception.message,
        detail: exception.detail,
        context: {
          ...exception.context,
          endpoint: exception.endpoint,
          upstreamStatus: exception.httpStatus,
          upstreamCode: exception.upstreamCode,
          // Smart's own message is operator-facing and safe to pass on; it is
          // what a support call will ask for first.
          upstreamMessage: exception.upstreamMessage,
        },
        cause: exception.cause,
      };
    }

    if (exception instanceof IntegrationError) {
      return {
        status: exception.status,
        code: exception.code,
        message: exception.message,
        detail: exception.detail,
        context: exception.context,
        cause: exception.cause,
      };
    }

    if (exception instanceof HttpException) {
      return this.fromHttpException(exception);
    }

    // Anything else is a bug. Report the code, withhold the message.
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: 'Unexpected error',
      cause: exception,
    };
  }

  private fromHttpException(exception: HttpException): Normalised {
    // Typed as the enum so the comparisons below stay type-checked rather than
    // silently comparing a bare number.
    const status: HttpStatus = exception.getStatus();
    const payload = exception.getResponse();

    // ValidationPipe returns { message: string[], error, statusCode }.
    if (
      status === HttpStatus.BAD_REQUEST ||
      status === HttpStatus.UNPROCESSABLE_ENTITY
    ) {
      const violations = this.violationsFrom(payload);
      if (violations.length > 0) {
        return {
          status: statusForCode(ErrorCode.VALIDATION_FAILED),
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Request failed validation',
          context: { violations },
        };
      }
    }

    const code = this.codeForStatus(status);
    return {
      status,
      code,
      message: typeof payload === 'string' ? payload : exception.message,
    };
  }

  private violationsFrom(payload: unknown): string[] {
    if (typeof payload !== 'object' || payload === null) return [];
    const message = (payload as { message?: unknown }).message;
    if (Array.isArray(message)) return message.map(String);
    return [];
  }

  private codeForStatus(status: HttpStatus): ErrorCode {
    switch (status) {
      case HttpStatus.UNAUTHORIZED:
        return ErrorCode.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCode.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCode.NOT_FOUND;
      case HttpStatus.UNPROCESSABLE_ENTITY:
      case HttpStatus.BAD_REQUEST:
        return ErrorCode.VALIDATION_FAILED;
      default:
        return ErrorCode.INTERNAL_ERROR;
    }
  }

  private log(
    normalised: Normalised,
    original: unknown,
    ctx?: { correlationId: string },
  ): void {
    const cid = ctx?.correlationId ?? 'unknown';
    const line = redactString(
      `${normalised.code} ${normalised.message} cid=${cid}`,
    );

    if (normalised.status >= 500) {
      const stack = original instanceof Error ? original.stack : undefined;
      this.logger.error(line, stack ? redactString(stack) : undefined);
      return;
    }

    // 4xx are expected operational outcomes — a card that was not forwarded is
    // not an incident. Keep them at warn so they do not drown the real errors.
    this.logger.warn(line);
    if (!this.config.isProduction && normalised.cause !== undefined) {
      this.logger.debug(redactString(describe(normalised.cause)));
    }
  }
}

/** Stringifies an unknown cause without producing "[object Object]". */
function describe(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  if (typeof cause === 'object' && cause !== null) {
    try {
      return JSON.stringify(cause);
    } catch {
      return '[uninspectable cause]';
    }
  }
  return String(cause);
}
