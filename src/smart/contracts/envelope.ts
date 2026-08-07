/**
 * Smart wraps most responses in this envelope. `content` carries the payload
 * and `response_type` — not the HTTP status — is what actually says whether the
 * call succeeded: a rejected claim can arrive as 200 with response_type ERROR.
 */
/** The three values documented for `response_type`. */
export type SmartResponseType = 'SUCCESS' | 'WARNING' | 'ERROR';

export interface SmartEnvelope<T = unknown> {
  code?: string | number;
  message?: string;
  /**
   * Typed as a plain string, not the union: this is what Smart actually sent,
   * and a fourth value must be classifiable rather than a type error. See
   * SmartResponseType for the documented set.
   */
  response_type?: string;
  content?: T;
  object_type?: string;
}

export function isEnvelope(body: unknown): body is SmartEnvelope {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return false;
  const candidate = body as Record<string, unknown>;
  return (
    'response_type' in candidate ||
    ('content' in candidate && 'code' in candidate)
  );
}

export type EnvelopeOutcome<T> =
  | { kind: 'success'; content: T; warning?: string }
  | { kind: 'error'; code?: string | number; message?: string };

/**
 * Classifies an envelope without throwing, so the HTTP layer can decide how to
 * turn it into a typed error with the endpoint attached.
 *
 * A body that is not an envelope is passed through unchanged — the token
 * endpoint returns a bare OAuth2 response.
 */
export function readEnvelope<T>(body: unknown): EnvelopeOutcome<T> {
  if (!isEnvelope(body)) {
    return { kind: 'success', content: body as T };
  }

  const type = String(body.response_type ?? 'SUCCESS').toUpperCase();

  if (type === 'ERROR') {
    return { kind: 'error', code: body.code, message: body.message };
  }

  return {
    kind: 'success',
    content: (body.content ?? null) as T,
    warning: type === 'WARNING' ? body.message : undefined,
  };
}
