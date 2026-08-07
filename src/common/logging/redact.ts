/**
 * Field names whose values must never reach a log sink. The handover
 * environment sheet circulated these in plain text; this is the last line of
 * defence against them being circulated again through our own logs.
 */
const SECRET_KEYS = [
  'password',
  'client_secret',
  'clientsecret',
  'access_token',
  'refresh_token',
  'authorization',
  'provider-key',
  'providerkey',
  'provider_key',
  'apikey',
  'api-key',
  'api_key',
  'x-api-key',
  'secret',
  'token',
];

const REDACTED = '[redacted]';
const MAX_DEPTH = 6;

function isSecretKey(key: string): boolean {
  const normalised = key.toLowerCase();
  return SECRET_KEYS.some(
    (secret) => normalised === secret || normalised.includes(secret),
  );
}

/**
 * Deep-clones a value with every secret-looking field replaced. Returns a new
 * structure — the caller's object is never mutated.
 */
export function redact<T>(value: T, depth = 0): T {
  if (value === null || value === undefined) return value;
  if (depth >= MAX_DEPTH) return '[truncated]' as unknown as T;

  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map((item) => redact(item, depth + 1)) as unknown as T;
  }

  if (value instanceof Error) {
    return { name: value.name, message: value.message } as unknown as T;
  }

  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) {
      output[key] = isSecretKey(key) ? REDACTED : redact(item, depth + 1);
    }
    return output as unknown as T;
  }

  return value;
}

/**
 * Bearer tokens and provider keys also appear inline in URLs and error strings
 * copied from axios. Catch the common shapes.
 */
export function redactString(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, `$1${REDACTED}`)
    .replace(
      /((?:password|client_secret|token|api[_-]?key)["'\s:=]+)([^\s,&"'}]+)/gi,
      `$1${REDACTED}`,
    );
}
