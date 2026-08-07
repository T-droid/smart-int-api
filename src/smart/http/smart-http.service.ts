import { Injectable, Logger } from '@nestjs/common';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import { AppConfigService } from '../../config/app-config.service';
import {
  CORRELATION_HEADER,
  RequestContextStore,
} from '../../common/context/request-context';

import { ErrorCode } from '../../common/errors/error-codes';
import { SmartApiError } from '../../common/errors/integration.error';
import { redact } from '../../common/logging/redact';
import { SmartAuthService } from '../auth/smart-auth.service';
import { buildPath, type SmartEndpoint } from '../contracts/endpoints';
import { readEnvelope } from '../contracts/envelope';
import { backoffMs, isTransient, sleep } from './retry';

export interface SmartCallOptions {
  /** Values substituted into `:param` segments of the endpoint path. */
  pathParams?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Overrides the configured timeout for one call. */
  timeoutMs?: number;
}

/**
 * The only place in this service that performs HTTP against Smart.
 *
 * Everything the upstream contract demands on every request — the bearer token,
 * the provider-key and accept-language headers, envelope unwrapping, retry and
 * error typing — happens here exactly once. Domain services call `send()` with
 * an endpoint constant and get typed content or a typed error back.
 */
@Injectable()
export class SmartHttpService {
  private readonly logger = new Logger(SmartHttpService.name);
  private readonly client: AxiosInstance;

  constructor(
    private readonly config: AppConfigService,
    private readonly auth: SmartAuthService,
  ) {
    const smart = this.config.smart;
    this.client = axios.create({
      baseURL: smart.baseUrl,
      timeout: smart.timeoutMs,
      // Smart signals failure inside the envelope, so let every status through
      // and classify from the body rather than from axios throwing early.
      validateStatus: () => true,
    });
  }

  async send<T>(
    endpoint: SmartEndpoint,
    options: SmartCallOptions = {},
  ): Promise<T> {
    const url = buildPath(endpoint, options.pathParams);
    const attempts = this.config.smart.retryAttempts;

    let lastTransient: unknown;

    for (let attempt = 0; attempt <= attempts; attempt++) {
      if (attempt > 0) {
        const wait = backoffMs(attempt - 1, this.config.smart.retryBaseMs);
        this.logger.warn(
          `${endpoint.id} retry ${attempt}/${attempts} in ${wait}ms`,
        );
        await sleep(wait);
      }

      try {
        // `false` on the first pass; a 401 forces a fresh token and one replay.
        const response = await this.dispatch(endpoint, url, options, false);
        if (response.status === 401) {
          this.auth.invalidate();
          const replayed = await this.dispatch(endpoint, url, options, true);
          return this.interpret<T>(endpoint, replayed);
        }
        return this.interpret<T>(endpoint, response);
      } catch (error) {
        if (error instanceof SmartApiError) throw error;
        if (!isTransient(error) || attempt === attempts) {
          throw this.toTypedError(endpoint, error);
        }
        lastTransient = error;
      }
    }

    throw this.toTypedError(endpoint, lastTransient);
  }

  private async dispatch(
    endpoint: SmartEndpoint,
    url: string,
    options: SmartCallOptions,
    forceFreshToken: boolean,
  ): Promise<AxiosResponse<unknown>> {
    const token = forceFreshToken
      ? await this.auth.refresh()
      : await this.auth.getToken();
    const smart = this.config.smart;

    return this.client.request<unknown>({
      method: endpoint.method,
      url,
      params: this.pruneQuery(options.query),
      data: options.body,
      timeout: options.timeoutMs ?? smart.timeoutMs,
      headers: {
        Authorization: `Bearer ${token}`,
        // Required on every endpoint, not just the token call.
        'provider-key': smart.providerKey,
        'accept-language': smart.acceptLanguage,
        [CORRELATION_HEADER]: RequestContextStore.correlationId() ?? 'none',
      },
    });
  }

  /** Turns an HTTP response plus envelope into typed content or a typed error. */
  private interpret<T>(
    endpoint: SmartEndpoint,
    response: AxiosResponse<unknown>,
  ): T {
    const outcome = readEnvelope<T>(response.data);

    if (outcome.kind === 'error') {
      throw new SmartApiError(
        ErrorCode.UPSTREAM_REJECTED,
        'Smart rejected the request',
        {
          endpoint: endpoint.id,
          httpStatus: response.status,
          upstreamCode: outcome.code,
          upstreamMessage: outcome.message,
        },
      );
    }

    // An envelope can say SUCCESS while the transport said otherwise; treat a
    // non-2xx as a failure regardless of what the body claims.
    if (response.status < 200 || response.status >= 300) {
      throw new SmartApiError(
        response.status === 401 || response.status === 403
          ? ErrorCode.UPSTREAM_UNAUTHORIZED
          : ErrorCode.UPSTREAM_REJECTED,
        `Smart returned HTTP ${response.status}`,
        {
          endpoint: endpoint.id,
          httpStatus: response.status,
          context: { body: redact(response.data) },
        },
      );
    }

    if (outcome.warning) {
      this.logger.warn(`${endpoint.id} warning: ${outcome.warning}`);
    }

    return outcome.content;
  }

  private toTypedError(endpoint: SmartEndpoint, error: unknown): SmartApiError {
    if (error instanceof SmartApiError) return error;

    if (axios.isAxiosError(error)) {
      const timedOut =
        error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
      return new SmartApiError(
        timedOut ? ErrorCode.UPSTREAM_TIMEOUT : ErrorCode.UPSTREAM_UNAVAILABLE,
        timedOut ? 'Smart did not respond in time' : 'Could not reach Smart',
        {
          endpoint: endpoint.id,
          httpStatus: error.response?.status,
          cause: error,
        },
      );
    }

    return new SmartApiError(
      ErrorCode.UPSTREAM_UNAVAILABLE,
      'Upstream call failed',
      {
        endpoint: endpoint.id,
        cause: error,
      },
    );
  }

  /** Drops undefined values so they do not become the literal string "undefined". */
  private pruneQuery(
    query: SmartCallOptions['query'],
  ): Record<string, string | number | boolean> | undefined {
    if (!query) return undefined;
    const pruned: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) pruned[key] = value;
    }
    return pruned;
  }
}
