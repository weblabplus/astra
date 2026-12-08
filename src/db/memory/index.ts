import { randomUUID } from 'crypto';
import type {
  InboundResultMessage,
  InstrumentConfig,
  InstrumentInput,
  InstrumentRepository,
  MessageLogEntry,
  MessageLogRepository,
  OrderRecord,
  OrderRepository,
  ResultRecord,
  ResultRepository,
} from '../../domain/types';
import { defaultOptions } from '../../instruments/profiles';

/** In-memory implementations για tests και για λειτουργία χωρίς DB (dry-run). */

export class MemoryInstrumentRepository implements InstrumentRepository {
  private items = new Map<string, InstrumentConfig>();

  async list(): Promise<InstrumentConfig[]> {
    return [...this.items.values()].sort((a, b) => a.code.localeCompare(b.code));
  }

  async get(id: string): Promise<InstrumentConfig | null> {
    return this.items.get(id) ?? null;
  }

  async getByCode(code: string): Promise<InstrumentConfig | null> {
    return [...this.items.values()].find((i) => i.code === code) ?? null;
  }

  async create(input: InstrumentInput): Promise<InstrumentConfig> {
    if (await this.getByCode(input.code)) throw new Error(`Υπάρχει ήδη όργανο με code "${input.code}"`);
    const profile = input.profile ?? 'generic';
    const config: InstrumentConfig = {
      id: randomUUID(),
      code: input.code,
      name: input.name,
      model: input.model ?? null,
      protocol: input.protocol,
      mode: input.mode,
      host: input.host ?? null,
      port: input.port,
      profile,
      enabled: input.enabled ?? true,
      allowedIps: Array.isArray(input.allowedIps) ? [...input.allowedIps] : [],
      publicEndpoint: input.publicEndpoint?.trim() || null,
      options: { ...defaultOptions(input.protocol, profile), ...(input.options ?? {}) },
    };
    this.items.set(config.id, config);
    return config;
  }

  async update(id: string, input: Partial<InstrumentInput>): Promise<InstrumentConfig | null> {
    const existing = this.items.get(id);
    if (!existing) return null;
    const updated: InstrumentConfig = {
      ...existing,
      ...input,
      model: input.model ?? existing.model,
      host: input.host ?? existing.host,
      profile: input.profile ?? existing.profile,
      enabled: input.enabled ?? existing.enabled,
      allowedIps: input.allowedIps ?? existing.allowedIps,
      publicEndpoint:
        input.publicEndpoint !== undefined
          ? input.publicEndpoint?.trim() || null
          : existing.publicEndpoint,
      options: { ...existing.options, ...(input.options ?? {}) },
    };
    this.items.set(id, updated);
    return updated;
  }

  async remove(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
}

export class MemoryOrderRepository implements OrderRepository {
  private items = new Map<string, OrderRecord>();

  async create(input: {
    instrumentId: string;
    orderCode: string;
    sampleId: string;
    priority?: 'R' | 'S';
    patient?: OrderRecord['patient'];
    tests: OrderRecord['tests'];
    controlId?: string | null;
  }): Promise<OrderRecord> {
    const now = new Date().toISOString();
    const record: OrderRecord = {
      id: randomUUID(),
      instrumentId: input.instrumentId,
      orderCode: input.orderCode,
      sampleId: input.sampleId,
      priority: input.priority ?? 'R',
      patient: input.patient ?? {},
      tests: input.tests ?? [],
      status: 'pending',
      controlId: input.controlId ?? null,
      error: null,
      sentAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return record;
  }

  async get(id: string): Promise<OrderRecord | null> {
    return this.items.get(id) ?? null;
  }

  async list(filter: {
    instrumentId?: string;
    status?: string;
    limit: number;
    offset?: number;
  }): Promise<OrderRecord[]> {
    return [...this.items.values()]
      .filter((o) => !filter.instrumentId || o.instrumentId === filter.instrumentId)
      .filter((o) => !filter.status || o.status === filter.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(filter.offset ?? 0, (filter.offset ?? 0) + filter.limit);
  }

  async markSent(id: string, controlId: string | null): Promise<void> {
    const order = this.items.get(id);
    if (!order) return;
    order.status = 'sent';
    order.controlId = controlId;
    order.sentAt = new Date().toISOString();
    order.updatedAt = order.sentAt;
  }

  async markFailed(id: string, error: string): Promise<void> {
    const order = this.items.get(id);
    if (!order) return;
    order.status = 'failed';
    order.error = error;
    order.updatedAt = new Date().toISOString();
  }

  async markCompleted(orderId: string): Promise<void> {
    const order = this.items.get(orderId);
    if (!order) return;
    order.status = 'completed';
    order.updatedAt = new Date().toISOString();
  }

  async findOpenBySample(instrumentId: string, sampleId: string): Promise<OrderRecord | null> {
    return (
      [...this.items.values()].find(
        (o) =>
          o.instrumentId === instrumentId &&
          o.sampleId === sampleId &&
          (o.status === 'pending' || o.status === 'sent'),
      ) ?? null
    );
  }
}

export class MemoryResultRepository implements ResultRepository {
  readonly items: ResultRecord[] = [];

  async saveMany(
    instrumentId: string,
    message: InboundResultMessage,
    orderId: string | null,
    messageId?: string | null,
  ): Promise<ResultRecord[]> {
    const saved = message.results.map((result) => {
      const record: ResultRecord = {
        id: randomUUID(),
        instrumentId,
        orderId,
        messageId: messageId ?? null,
        sampleId: message.sampleId ?? null,
        patient: message.patient ?? {},
        testCode: result.testCode,
        testName: result.testName ?? null,
        value: result.value ?? null,
        numericValue: result.numericValue ?? null,
        unit: result.unit ?? null,
        refLow: result.refLow ?? null,
        refHigh: result.refHigh ?? null,
        abnormalFlag: result.abnormalFlag ?? null,
        status: result.status ?? null,
        observedAt: result.observedAt ?? message.receivedAt,
        receivedAt: new Date().toISOString(),
      };
      this.items.push(record);
      return record;
    });
    return saved;
  }

  async list(filter: {
    instrumentId?: string;
    sampleId?: string;
    limit: number;
    offset?: number;
  }): Promise<ResultRecord[]> {
    return this.items
      .filter((r) => !filter.instrumentId || r.instrumentId === filter.instrumentId)
      .filter((r) => !filter.sampleId || r.sampleId === filter.sampleId)
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(filter.offset ?? 0, (filter.offset ?? 0) + filter.limit);
  }
}

export class MemoryMessageLogRepository implements MessageLogRepository {
  readonly items: Array<MessageLogEntry & { id: string; createdAt: string }> = [];

  async add(entry: MessageLogEntry): Promise<string> {
    const id = randomUUID();
    this.items.push({ ...entry, id, createdAt: new Date().toISOString() });
    return id;
  }

  async list(filter: {
    instrumentId?: string;
    limit: number;
    offset?: number;
  }): Promise<Array<MessageLogEntry & { id: string; createdAt: string }>> {
    return this.items
      .filter((m) => !filter.instrumentId || m.instrumentId === filter.instrumentId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(filter.offset ?? 0, (filter.offset ?? 0) + filter.limit);
  }

  /** Επιστρέφει το id του πιο πρόσφατου μηνύματος (tests). */
  lastId(): string | null {
    return this.items.length ? this.items[this.items.length - 1].id : null;
  }
}
