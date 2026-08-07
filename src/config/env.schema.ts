import { z } from 'zod';

/**
 * Inbound API keys arrive as a comma-separated list of `facilityCode:secret`
 * pairs so one deployment can serve several hospitals without a database
 * lookup on the hot path.
 */
const inboundApiKeys = z
  .string()
  .min(1)
  .transform((raw, ctx) => {
    const entries = raw
      .split(',')
      .map((pair) => pair.trim())
      .filter(Boolean);

    if (entries.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'must contain at least one facility:secret pair',
      });
      return z.NEVER;
    }

    const parsed = new Map<string, string>();
    for (const entry of entries) {
      const separator = entry.indexOf(':');
      if (separator < 1 || separator === entry.length - 1) {
        ctx.addIssue({
          code: 'custom',
          message: `"${entry}" is not in facility:secret form`,
        });
        return z.NEVER;
      }
      const secret = entry.slice(separator + 1);
      if (parsed.has(secret)) {
        ctx.addIssue({
          code: 'custom',
          message: 'the same secret is assigned to two facilities',
        });
        return z.NEVER;
      }
      parsed.set(secret, entry.slice(0, separator));
    }
    // keyed by secret: the guard looks up by what the caller presented
    return parsed;
  });

const bool = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z
    .enum(['error', 'warn', 'log', 'debug', 'verbose'])
    .default('log'),

  // --- inbound: how the HMIS authenticates to us -------------------------
  INBOUND_API_KEYS: inboundApiKeys,

  // --- upstream: Smart Provider API --------------------------------------
  // Two hosts appear across the source documents. This is the single place
  // that decides which one is authoritative.
  SMART_BASE_URL: z.url(),
  SMART_PROVIDER_KEY: z.string().min(1),
  SMART_ACCEPT_LANGUAGE: z.string().min(1).default('en'),

  SMART_CLIENT_ID: z.string().min(1),
  SMART_CLIENT_SECRET: z.string().min(1),
  SMART_USERNAME: z.string().min(1),
  SMART_PASSWORD: z.string().min(1),

  // Required by /api/new-mapping and absent from the specification. Optional
  // until FEATURE_NEW_MAPPING is switched on — cross-checked below.
  SMART_USER_ID: z.string().min(1).optional(),
  SMART_PROV_ID: z.string().min(1).optional(),

  SMART_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  SMART_RETRY_ATTEMPTS: z.coerce.number().int().min(0).max(5).default(2),
  SMART_RETRY_BASE_MS: z.coerce.number().int().positive().default(300),
  /** Refresh this many seconds before the token actually expires. */
  SMART_TOKEN_SKEW_SECONDS: z.coerce.number().int().min(0).default(60),

  // --- behaviour ---------------------------------------------------------
  /** Drives eTIMS: populated for Kenya, sent null elsewhere. */
  COUNTRY: z.enum(['KE', 'UG', 'SS']).default('KE'),
  /** Bounded wait for SmartLink to forward the card before we give up. */
  ACTIVATE_RETRY_WINDOW_MS: z.coerce.number().int().min(0).default(2_000),
  ACTIVATE_RETRY_INTERVAL_MS: z.coerce.number().int().positive().default(400),
  IDEMPOTENCY_TTL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(24 * 60 * 60 * 1000),

  /**
   * Swagger UI mounts outside the Nest router, so the global ApiKeyGuard does
   * not cover it. Left unset it follows NODE_ENV — on everywhere but
   * production. Set it explicitly only if something else fronts the route.
   */
  SWAGGER_ENABLED: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) =>
      v === undefined ? undefined : v === 'true' || v === '1',
    ),
  SWAGGER_PATH: z.string().min(1).default('docs'),

  // --- feature flags: each flips one module from stub to real ------------
  FEATURE_SBB_RULES: bool,
  FEATURE_PREAUTH: bool,
  FEATURE_CLOSE_SESSION: bool,
  FEATURE_NEW_MAPPING: bool,
  FEATURE_CLINICAL: bool,
  FEATURE_INTERIM_CLAIM: bool,
});

export type Env = z.infer<typeof envSchema>;

/**
 * Passed to NestJS ConfigModule as `validate`. Throwing here aborts the boot,
 * which is the point: a missing credential should fail at startup, not on the
 * first claim of the day.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const key = issue.path.join('.') || '(root)';
      return `  ${key}: ${issue.message}`;
    });
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }

  const env = result.data;

  // new-mapping needs two identifiers Smart issues separately; catching this
  // at boot beats discovering it when the first unmapped item appears.
  if (env.FEATURE_NEW_MAPPING && (!env.SMART_USER_ID || !env.SMART_PROV_ID)) {
    throw new Error(
      'Invalid environment configuration:\n' +
        '  FEATURE_NEW_MAPPING requires both SMART_USER_ID and SMART_PROV_ID',
    );
  }

  return env;
}
