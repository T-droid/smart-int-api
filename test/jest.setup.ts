/**
 * Runs before any module is imported.
 *
 * `ConfigModule.forRoot()` validates the environment while the module file is
 * being evaluated, which happens at import time — earlier than any `beforeAll`.
 * Test credentials therefore have to be in place before the first import.
 *
 * These are fake values pointing at an unroutable host: nothing here can reach
 * a real Smart environment even if a test accidentally issues a request.
 */
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',

  INBOUND_API_KEYS: 'KIJABE:key-alpha,AGAKHAN:key-beta',

  SMART_BASE_URL: 'https://smart.invalid/providerapi',
  SMART_PROVIDER_KEY: 'PK_TEST',
  SMART_CLIENT_ID: 'test-client',
  SMART_CLIENT_SECRET: 'test-secret',
  SMART_USERNAME: 'test-user',
  SMART_PASSWORD: 'test-password',

  SMART_TIMEOUT_MS: '2000',
  SMART_RETRY_ATTEMPTS: '0',

  COUNTRY: 'KE',

  FEATURE_SBB_RULES: 'false',
  FEATURE_PREAUTH: 'false',
  FEATURE_CLOSE_SESSION: 'false',
  FEATURE_NEW_MAPPING: 'false',
  FEATURE_CLINICAL: 'false',
  FEATURE_INTERIM_CLAIM: 'false',
} satisfies Record<string, string>);
