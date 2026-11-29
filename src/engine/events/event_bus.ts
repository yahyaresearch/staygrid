import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DomainEventRecord, DomainEventType } from '../../types.ts';

export type EventHandler<TPayload = Record<string, unknown>> = (
  event: DomainEventRecord<TPayload>,
) => void | Promise<void>;

export interface PublishEventInput<TPayload = Record<string, unknown>> {
  eventType: DomainEventType;
  aggregateType: string;
  aggregateId: string;
  actorId: string;
  payload: TPayload;
  correlationId?: string;
  occurredAt?: string;
}

export interface ListenerErrorRecord {
  eventId: string;
  eventType: DomainEventType;
  errorMessage: string;
  occurredAt: string;
}

interface RegisteredListener {
  id: string;
  eventType: DomainEventType | '*';
  once: boolean;
  handler: EventHandler<Record<string, unknown>>;
}

/**
 * Typed synchronous and asynchronous domain event bus for StayGrid PMS.
 * Persists every emitted event to SQLite `domain_events` when available,
 * dispatches synchronous/async subscribers, and retains diagnostic error telemetry.
 */
export class PmsEventBus {
  private readonly db: DatabaseSync | null;
  private readonly listeners: Map<DomainEventType | '*', RegisteredListener[]> = new Map();
  private readonly memoryLog: DomainEventRecord<Record<string, unknown>>[] = [];
  private readonly listenerErrors: ListenerErrorRecord[] = [];
  private readonly countsByType: Map<DomainEventType, number> = new Map();
  private readonly pendingPromises: Set<Promise<void>> = new Set();
  private persistenceChecked = false;
  private hasDomainEventsTable = false;

  constructor(db: DatabaseSync | null = null) {
    this.db = db;
  }

  public on<TPayload = Record<string, unknown>>(
    eventType: DomainEventType,
    handler: EventHandler<TPayload>,
  ): () => void {
    return this.addListener(eventType, false, handler as EventHandler<Record<string, unknown>>);
  }

  public once<TPayload = Record<string, unknown>>(
    eventType: DomainEventType,
    handler: EventHandler<TPayload>,
  ): () => void {
    return this.addListener(eventType, true, handler as EventHandler<Record<string, unknown>>);
  }

  public onAny(handler: EventHandler<Record<string, unknown>>): () => void {
    return this.addListener('*', false, handler);
  }

  public off(eventType: DomainEventType | '*', listenerId: string): void {
    const list = this.listeners.get(eventType);
    if (!list) {
      return;
    }
    this.listeners.set(
      eventType,
      list.filter((item) => item.id !== listenerId),
    );
  }

  /**
   * Publishes a domain event synchronously, persisting it to `domain_events`
   * and invoking matching subscribers immediately. Async handlers are tracked
   * so callers can optionally await `drain()`.
   */
  public publish<TPayload extends Record<string, unknown>>(
    input: PublishEventInput<TPayload>,
  ): DomainEventRecord<TPayload> {
    const record = this.buildAndPersist(input);
    const matching = this.collectListeners(input.eventType);

    for (const listener of matching) {
      try {
        const maybePromise = listener.handler(record as DomainEventRecord<Record<string, unknown>>);
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          const tracked = (maybePromise as Promise<void>)
            .catch((err: unknown) => {
              this.recordListenerError(record.eventId, record.eventType, err);
            })
            .finally(() => {
              this.pendingPromises.delete(tracked);
            });
          this.pendingPromises.add(tracked);
        }
      } catch (err) {
        this.recordListenerError(record.eventId, record.eventType, err);
      }
    }

    return record;
  }

  /**
   * Publishes a domain event and awaits every synchronous and asynchronous
   * subscriber before returning the persisted event and any handler errors.
   */
  public async publishAsync<TPayload extends Record<string, unknown>>(
    input: PublishEventInput<TPayload>,
  ): Promise<{ event: DomainEventRecord<TPayload>; errors: ListenerErrorRecord[] }> {
    const record = this.buildAndPersist(input);
    const matching = this.collectListeners(input.eventType);
    const errors: ListenerErrorRecord[] = [];

    for (const listener of matching) {
      try {
        await listener.handler(record as DomainEventRecord<Record<string, unknown>>);
      } catch (err) {
        const entry = this.recordListenerError(record.eventId, record.eventType, err);
        errors.push(entry);
      }
    }

    return { event: record, errors };
  }

  public async drain(): Promise<void> {
    if (this.pendingPromises.size === 0) {
      return;
    }
    await Promise.allSettled(Array.from(this.pendingPromises));
  }

  public listEvents(filter?: {
    eventType?: DomainEventType;
    aggregateId?: string;
    limit?: number;
  }): DomainEventRecord<Record<string, unknown>>[] {
    const limit = Math.max(1, Math.min(500, filter?.limit ?? 100));

    if (this.canPersist()) {
      const clauses: string[] = [];
      const params: Array<string | number> = [];

      if (filter?.eventType) {
        clauses.push('event_type = ?');
        params.push(filter.eventType);
      }
      if (filter?.aggregateId) {
        clauses.push('aggregate_id = ?');
        params.push(filter.aggregateId);
      }

      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      params.push(limit);

      const rows = this.db!
        .prepare(
          `SELECT seq, event_id, event_type, aggregate_type, aggregate_id, correlation_id, actor_id, payload_json, occurred_at
           FROM domain_events ${where} ORDER BY seq DESC LIMIT ?`,
        )
        .all(...params) as Record<string, unknown>[];

      return rows.map((row) => ({
        seq: Number(row.seq),
        eventId: String(row.event_id),
        eventType: row.event_type as DomainEventType,
        aggregateType: String(row.aggregate_type),
        aggregateId: String(row.aggregate_id),
        correlationId: String(row.correlation_id),
        actorId: String(row.actor_id),
        payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
        occurredAt: String(row.occurred_at),
      }));
    }

    return this.memoryLog
      .filter((ev) => {
        if (filter?.eventType && ev.eventType !== filter.eventType) {
          return false;
        }
        if (filter?.aggregateId && ev.aggregateId !== filter.aggregateId) {
          return false;
        }
        return true;
      })
      .slice(-limit)
      .reverse();
  }

  public async replay(
    eventType: DomainEventType,
    handler: EventHandler<Record<string, unknown>>,
  ): Promise<number> {
    const events = this.listEvents({ eventType, limit: 500 }).reverse();
    for (const ev of events) {
      await handler(ev);
    }
    return events.length;
  }

  public getStats(): {
    totalPublished: number;
    countsByType: Record<string, number>;
    recentErrors: ListenerErrorRecord[];
  } {
    let total = 0;
    const counts: Record<string, number> = {};
    for (const [key, value] of this.countsByType.entries()) {
      counts[key] = value;
      total += value;
    }
    return {
      totalPublished: total,
      countsByType: counts,
      recentErrors: [...this.listenerErrors.slice(-20)],
    };
  }

  private addListener(
    eventType: DomainEventType | '*',
    once: boolean,
    handler: EventHandler<Record<string, unknown>>,
  ): () => void {
    const id = randomUUID();
    const list = this.listeners.get(eventType) ?? [];
    list.push({ id, eventType, once, handler });
    this.listeners.set(eventType, list);
    return () => this.off(eventType, id);
  }

  private collectListeners(eventType: DomainEventType): RegisteredListener[] {
    const specific = this.listeners.get(eventType) ?? [];
    const wildcard = this.listeners.get('*') ?? [];
    const combined = [...specific, ...wildcard];

    this.pruneOnceListeners(eventType);
    this.pruneOnceListeners('*');
    return combined;
  }

  private pruneOnceListeners(key: DomainEventType | '*'): void {
    const list = this.listeners.get(key);
    if (!list || list.length === 0) {
      return;
    }
    const remaining = list.filter((item) => !item.once);
    if (remaining.length !== list.length) {
      this.listeners.set(key, remaining);
    }
  }

  private buildAndPersist<TPayload extends Record<string, unknown>>(
    input: PublishEventInput<TPayload>,
  ): DomainEventRecord<TPayload> {
    const record: DomainEventRecord<TPayload> = {
      eventId: randomUUID(),
      eventType: input.eventType,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      correlationId: input.correlationId ?? randomUUID(),
      actorId: input.actorId,
      payload: input.payload,
      occurredAt: input.occurredAt ?? new Date().toISOString(),
    };

    this.countsByType.set(input.eventType, (this.countsByType.get(input.eventType) ?? 0) + 1);
    this.memoryLog.push(record as DomainEventRecord<Record<string, unknown>>);
    if (this.memoryLog.length > 500) {
      this.memoryLog.shift();
    }

    if (this.canPersist()) {
      const result = this.db!
        .prepare(
          `INSERT INTO domain_events (
             event_id, event_type, aggregate_type, aggregate_id, correlation_id, actor_id, payload_json, occurred_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.eventId,
          record.eventType,
          record.aggregateType,
          record.aggregateId,
          record.correlationId,
          record.actorId,
          JSON.stringify(record.payload),
          record.occurredAt,
        );
      record.seq = Number(result.lastInsertRowid);
    }

    return record;
  }

  private canPersist(): boolean {
    if (!this.db) {
      return false;
    }
    if (!this.persistenceChecked) {
      const row = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'domain_events'")
        .get() as { name?: string } | undefined;
      this.hasDomainEventsTable = Boolean(row?.name);
      this.persistenceChecked = true;
    }
    return this.hasDomainEventsTable;
  }

  private recordListenerError(eventId: string, eventType: DomainEventType, err: unknown): ListenerErrorRecord {
    const entry: ListenerErrorRecord = {
      eventId,
      eventType,
      errorMessage: err instanceof Error ? err.message : String(err),
      occurredAt: new Date().toISOString(),
    };
    this.listenerErrors.push(entry);
    if (this.listenerErrors.length > 100) {
      this.listenerErrors.shift();
    }
    return entry;
  }
}
