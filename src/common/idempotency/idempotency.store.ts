export interface IdempotencyRecord {
  /** Hash of method + path + body, so key reuse with a different payload is caught. */
  fingerprint: string;
  statusCode: number;
  body: unknown;
  completedAt: number;
}

export type BeginResult =
  | { outcome: 'acquired' }
  | { outcome: 'in-flight' }
  | { outcome: 'replay'; record: IdempotencyRecord }
  | { outcome: 'fingerprint-mismatch' };

/**
 * Port. The in-memory implementation is correct for a single instance; swap it
 * for a Redis- or table-backed one before running more than one replica, since
 * two replicas would otherwise each accept the same double-click.
 */
export abstract class IdempotencyStore {
  abstract begin(key: string, fingerprint: string): Promise<BeginResult>;
  abstract complete(key: string, record: IdempotencyRecord): Promise<void>;
  /** Releases a reservation so a failed request can be retried with the same key. */
  abstract abandon(key: string): Promise<void>;
}
