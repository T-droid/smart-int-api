import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import {
  type BeginResult,
  IdempotencyStore,
  type IdempotencyRecord,
} from './idempotency.store';

interface Slot {
  fingerprint: string;
  record?: IdempotencyRecord;
  reservedAt: number;
}

/**
 * Single-instance implementation. Reservations older than the in-flight ceiling
 * are treated as abandoned so a crashed request cannot wedge a key forever.
 */
@Injectable()
export class InMemoryIdempotencyStore
  extends IdempotencyStore
  implements OnModuleDestroy
{
  private readonly logger = new Logger(InMemoryIdempotencyStore.name);
  private readonly slots = new Map<string, Slot>();
  private readonly sweeper: NodeJS.Timeout;

  private static readonly IN_FLIGHT_CEILING_MS = 60_000;
  private static readonly SWEEP_INTERVAL_MS = 60_000;

  constructor(private readonly config: AppConfigService) {
    super();
    this.sweeper = setInterval(
      () => this.sweep(),
      InMemoryIdempotencyStore.SWEEP_INTERVAL_MS,
    );
    this.sweeper.unref();
  }

  begin(key: string, fingerprint: string): Promise<BeginResult> {
    const existing = this.slots.get(key);

    if (!existing) {
      this.slots.set(key, { fingerprint, reservedAt: Date.now() });
      return Promise.resolve({ outcome: 'acquired' });
    }

    if (existing.fingerprint !== fingerprint) {
      return Promise.resolve({ outcome: 'fingerprint-mismatch' });
    }

    if (existing.record) {
      return Promise.resolve({ outcome: 'replay', record: existing.record });
    }

    // Reserved but never completed. Past the ceiling we assume the original
    // request died and let this one take over.
    if (
      Date.now() - existing.reservedAt >
      InMemoryIdempotencyStore.IN_FLIGHT_CEILING_MS
    ) {
      this.slots.set(key, { fingerprint, reservedAt: Date.now() });
      return Promise.resolve({ outcome: 'acquired' });
    }

    return Promise.resolve({ outcome: 'in-flight' });
  }

  complete(key: string, record: IdempotencyRecord): Promise<void> {
    const existing = this.slots.get(key);
    this.slots.set(key, {
      fingerprint: existing?.fingerprint ?? record.fingerprint,
      reservedAt: existing?.reservedAt ?? Date.now(),
      record,
    });
    return Promise.resolve();
  }

  abandon(key: string): Promise<void> {
    const existing = this.slots.get(key);
    if (existing && !existing.record) this.slots.delete(key);
    return Promise.resolve();
  }

  private sweep(): void {
    const ttl = this.config.idempotencyTtlMs;
    const now = Date.now();
    let removed = 0;

    for (const [key, slot] of this.slots) {
      const age = now - (slot.record?.completedAt ?? slot.reservedAt);
      const limit = slot.record
        ? ttl
        : InMemoryIdempotencyStore.IN_FLIGHT_CEILING_MS;
      if (age > limit) {
        this.slots.delete(key);
        removed += 1;
      }
    }

    if (removed > 0) this.logger.debug(`swept ${removed} idempotency slots`);
  }

  onModuleDestroy(): void {
    clearInterval(this.sweeper);
  }
}
