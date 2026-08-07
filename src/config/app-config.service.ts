import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './env.schema';

export interface SmartCredentials {
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
}

export interface SmartHttpSettings {
  baseUrl: string;
  providerKey: string;
  acceptLanguage: string;
  timeoutMs: number;
  retryAttempts: number;
  retryBaseMs: number;
  tokenSkewSeconds: number;
}

export interface FeatureFlags {
  sbbRules: boolean;
  preauth: boolean;
  closeSession: boolean;
  newMapping: boolean;
  clinical: boolean;
  interimClaim: boolean;
}

export type FeatureName = keyof FeatureFlags;

/**
 * Typed accessor over the validated environment. Nothing else in the codebase
 * reads `process.env` — that is what makes the base-host question answerable
 * by looking at exactly one file.
 */
@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService<Env, true>) {}

  private get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  get nodeEnv(): Env['NODE_ENV'] {
    return this.get('NODE_ENV');
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get port(): number {
    return this.get('PORT');
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.get('LOG_LEVEL');
  }

  /** Keyed by secret; the value is the facility code that secret belongs to. */
  get inboundApiKeys(): ReadonlyMap<string, string> {
    return this.get('INBOUND_API_KEYS');
  }

  get smart(): SmartHttpSettings {
    return {
      baseUrl: this.get('SMART_BASE_URL').replace(/\/+$/, ''),
      providerKey: this.get('SMART_PROVIDER_KEY'),
      acceptLanguage: this.get('SMART_ACCEPT_LANGUAGE'),
      timeoutMs: this.get('SMART_TIMEOUT_MS'),
      retryAttempts: this.get('SMART_RETRY_ATTEMPTS'),
      retryBaseMs: this.get('SMART_RETRY_BASE_MS'),
      tokenSkewSeconds: this.get('SMART_TOKEN_SKEW_SECONDS'),
    };
  }

  get smartCredentials(): SmartCredentials {
    return {
      clientId: this.get('SMART_CLIENT_ID'),
      clientSecret: this.get('SMART_CLIENT_SECRET'),
      username: this.get('SMART_USERNAME'),
      password: this.get('SMART_PASSWORD'),
    };
  }

  /** Only guaranteed present when `features.newMapping` is on — see validateEnv. */
  get smartIdentifiers(): { userId?: string; provId?: string } {
    return {
      userId: this.get('SMART_USER_ID'),
      provId: this.get('SMART_PROV_ID'),
    };
  }

  get country(): Env['COUNTRY'] {
    return this.get('COUNTRY');
  }

  /** eTIMS fields are Kenya-only; everywhere else they go out null. */
  get etimsEnabled(): boolean {
    return this.country === 'KE';
  }

  get activateRetry(): { windowMs: number; intervalMs: number } {
    return {
      windowMs: this.get('ACTIVATE_RETRY_WINDOW_MS'),
      intervalMs: this.get('ACTIVATE_RETRY_INTERVAL_MS'),
    };
  }

  get idempotencyTtlMs(): number {
    return this.get('IDEMPOTENCY_TTL_MS');
  }

  /** Defaults to on outside production — see the note in the env schema. */
  get swaggerEnabled(): boolean {
    return this.get('SWAGGER_ENABLED') ?? !this.isProduction;
  }

  get swaggerPath(): string {
    return this.get('SWAGGER_PATH').replace(/^\/+/, '');
  }

  get features(): FeatureFlags {
    return {
      sbbRules: this.get('FEATURE_SBB_RULES'),
      preauth: this.get('FEATURE_PREAUTH'),
      closeSession: this.get('FEATURE_CLOSE_SESSION'),
      newMapping: this.get('FEATURE_NEW_MAPPING'),
      clinical: this.get('FEATURE_CLINICAL'),
      interimClaim: this.get('FEATURE_INTERIM_CLAIM'),
    };
  }

  isEnabled(feature: FeatureName): boolean {
    return this.features[feature];
  }
}
