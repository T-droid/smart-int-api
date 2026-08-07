import { Injectable, Logger } from '@nestjs/common';
import axios, { type AxiosInstance } from 'axios';
import { AppConfigService } from '../../config/app-config.service';
import { ErrorCode } from '../../common/errors/error-codes';
import { SmartApiError } from '../../common/errors/integration.error';
import { readEnvelope } from '../contracts/envelope';
import { SmartEndpoints } from '../contracts/endpoints';

/**
 * Confirmed against the dev environment. The grant returns far more than the
 * OAuth2 basics — provider_key, roles, a_u_i, abacus_provider_id — but only
 * these are load-bearing here.
 */
interface TokenResponse {
  access_token?: string;
  accessToken?: string;
  token_type?: string;
  /** Observed as 604799 (~7 days) in the dev environment. */
  expires_in?: number;
  refresh_token?: string;
  /** Echoed back by Smart; cross-checked against our configured key. */
  provider_key?: string;
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

/**
 * Owns the OAuth2 token. Kept separate from SmartHttpService because acquiring
 * a token is itself an upstream call that must go out *without* a token —
 * folding the two together makes that circular.
 */
@Injectable()
export class SmartAuthService {
  private readonly logger = new Logger(SmartAuthService.name);
  private readonly client: AxiosInstance;

  private cached?: CachedToken;
  /** Single-flight: concurrent callers await one in-flight refresh. */
  private inFlight?: Promise<string>;

  private static readonly DEFAULT_TTL_SECONDS = 3600;

  constructor(private readonly config: AppConfigService) {
    const smart = this.config.smart;
    this.client = axios.create({
      baseURL: smart.baseUrl,
      timeout: smart.timeoutMs,
      headers: {
        'provider-key': smart.providerKey,
        'accept-language': smart.acceptLanguage,
      },
    });
  }

  /** Returns a valid bearer token, refreshing only when necessary. */
  async getToken(): Promise<string> {
    if (this.cached && Date.now() < this.cached.expiresAt) {
      return this.cached.value;
    }
    return this.refresh();
  }

  /**
   * Drops the cached token. Called by the HTTP layer on a 401 so the very next
   * attempt fetches a fresh one — Smart can invalidate a token before it expires.
   */
  invalidate(): void {
    this.cached = undefined;
  }

  async refresh(): Promise<string> {
    if (this.inFlight) return this.inFlight;

    this.inFlight = this.fetchToken().finally(() => {
      this.inFlight = undefined;
    });

    return this.inFlight;
  }

  private async fetchToken(): Promise<string> {
    const { clientId, clientSecret, username, password } =
      this.config.smartCredentials;
    const endpoint = SmartEndpoints.token;

    try {
      const response = await this.client.request<unknown>({
        method: endpoint.method,
        url: endpoint.path,
        // Confirmed against the dev environment: Smart accepts the OAuth2
        // password grant only as a form-encoded body with the client
        // credentials in an HTTP Basic header. Putting client_id and
        // client_secret in the body — or sending JSON — is answered with a
        // bare 401 carrying no message, which reads exactly like bad
        // credentials and is why this took a packet capture to find.
        data: new URLSearchParams({
          username,
          password,
          grant_type: 'password',
        }),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        auth: { username: clientId, password: clientSecret },
      });

      const outcome = readEnvelope<TokenResponse>(response.data);
      if (outcome.kind === 'error') {
        throw new SmartApiError(
          ErrorCode.UPSTREAM_UNAUTHORIZED,
          'Smart rejected the token request',
          {
            endpoint: endpoint.id,
            httpStatus: response.status,
            upstreamCode: outcome.code,
            upstreamMessage: outcome.message,
          },
        );
      }

      const token =
        outcome.content?.access_token ?? outcome.content?.accessToken;
      if (!token) {
        throw new SmartApiError(
          ErrorCode.UPSTREAM_CONTRACT_VIOLATION,
          'Token response contained no access_token',
          { endpoint: endpoint.id, httpStatus: response.status },
        );
      }

      // Smart echoes the provider key the credentials actually belong to. A
      // mismatch means the account and the configured key are for different
      // providers — every downstream call would go out under the wrong one.
      const echoed = outcome.content?.provider_key;
      if (echoed && echoed !== this.config.smart.providerKey) {
        this.logger.warn(
          `SMART_PROVIDER_KEY is ${this.config.smart.providerKey} but these credentials belong to ${echoed}`,
        );
      }

      const ttl =
        outcome.content?.expires_in ?? SmartAuthService.DEFAULT_TTL_SECONDS;
      const skew = Math.min(
        this.config.smart.tokenSkewSeconds,
        Math.floor(ttl / 2),
      );
      this.cached = {
        value: token,
        expiresAt: Date.now() + (ttl - skew) * 1000,
      };

      this.logger.log(
        `token acquired, valid for ${ttl}s (refreshing ${skew}s early)`,
      );
      return token;
    } catch (error) {
      if (error instanceof SmartApiError) throw error;

      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        const unreachable = status === undefined;
        throw new SmartApiError(
          unreachable
            ? ErrorCode.UPSTREAM_UNAVAILABLE
            : ErrorCode.UPSTREAM_UNAUTHORIZED,
          unreachable
            ? 'Could not reach Smart to obtain a token'
            : 'Smart rejected the service credentials',
          {
            endpoint: endpoint.id,
            httpStatus: status,
            detail: unreachable
              ? undefined
              : 'Check SMART_CLIENT_ID, SMART_CLIENT_SECRET, SMART_USERNAME and SMART_PASSWORD.',
            cause: error,
          },
        );
      }

      throw new SmartApiError(
        ErrorCode.UPSTREAM_UNAVAILABLE,
        'Token request failed',
        {
          endpoint: endpoint.id,
          cause: error,
        },
      );
    }
  }
}
