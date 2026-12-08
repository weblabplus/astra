import { randomUUID } from 'crypto';
import type {
  ExamCatalogRepository,
  ExamMapping,
  ExamMappingInput,
  HealthUnit,
  HealthUnitInput,
  HealthUnitRepository,
  HealthUnitSyncResult,
  InboundResultMessage,
  InstrumentConfig,
  InstrumentInput,
  InstrumentRepository,
  MessageLogEntry,
  MessageLogRepository,
  OrderRecord,
  OrderRepository,
  Priority,
  ResultRecord,
  ResultRepository,
  UnitExam,
  UnitUser,
  UnitUserInput,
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
      healthUnitId: input.healthUnitId ?? null,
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
      healthUnitId: input.healthUnitId !== undefined ? input.healthUnitId : existing.healthUnitId,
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

export class MemoryExamCatalogRepository implements ExamCatalogRepository {
  readonly items: ExamMapping[] = [];

  async list(filter: { query?: string; limit?: number; offset?: number } = {}): Promise<ExamMapping[]> {
    const term = filter.query?.trim().toLowerCase();
    return this.items
      .filter((exam) =>
        !term
          ? true
          : [exam.examCode, exam.examName, exam.loincCode, exam.analyzerCode ?? '']
              .join(' ')
              .toLowerCase()
              .includes(term),
      )
      .sort((a, b) => a.examCode.localeCompare(b.examCode))
      .slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 200));
  }

  async get(id: string): Promise<ExamMapping | null> {
    return this.items.find((exam) => exam.id === id) ?? null;
  }

  async upsert(input: ExamMappingInput): Promise<ExamMapping> {
    const existing = this.items.find(
      (exam) => exam.examCode === input.examCode && exam.loincCode === input.loincCode,
    );
    const record: ExamMapping = {
      id: existing?.id ?? randomUUID(),
      examCode: input.examCode,
      examName: input.examName,
      loincCode: input.loincCode,
      analyzerCode: input.analyzerCode ?? null,
      analyzerName: input.analyzerName ?? null,
      unit: input.unit ?? null,
      refLow: input.refLow ?? null,
      refHigh: input.refHigh ?? null,
      specimen: input.specimen ?? null,
      active: input.active ?? true,
    };
    if (existing) this.items.splice(this.items.indexOf(existing), 1, record);
    else this.items.push(record);
    return record;
  }

  async remove(id: string): Promise<boolean> {
    const index = this.items.findIndex((exam) => exam.id === id);
    if (index === -1) return false;
    this.items.splice(index, 1);
    return true;
  }

  async findByLoinc(loincCode: string): Promise<ExamMapping[]> {
    return this.items.filter((exam) => exam.active && exam.loincCode === loincCode);
  }

  async findByAnalyzerCode(code: string): Promise<ExamMapping[]> {
    const key = code.toUpperCase();
    return this.items.filter(
      (exam) =>
        exam.active &&
        ((exam.analyzerCode ?? '').toUpperCase() === key || exam.examCode.toUpperCase() === key),
    );
  }
}

export class MemoryHealthUnitRepository implements HealthUnitRepository {
  readonly units: HealthUnit[] = [];
  readonly exams: Array<{ id: string; unitId: string; examMappingId: string; active: boolean }> = [];
  readonly members: UnitUser[] = [];

  constructor(private readonly catalog: MemoryExamCatalogRepository = new MemoryExamCatalogRepository()) {}

  async list(): Promise<HealthUnit[]> {
    return [...this.units].sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(id: string): Promise<HealthUnit | null> {
    return this.units.find((unit) => unit.id === id) ?? null;
  }

  async getByUserId(userId: string): Promise<HealthUnit | null> {
    const member = this.members.find((entry) => entry.userId === userId);
    if (member) return this.get(member.unitId);
    return this.units.find((unit) => unit.userId === userId) ?? null;
  }

  async create(input: HealthUnitInput): Promise<HealthUnit> {
    const record: HealthUnit = {
      id: randomUUID(),
      userId: input.userId ?? null,
      code: input.code,
      name: input.name,
      vatNumber: input.vatNumber ?? null,
      hdykaUnitId: input.hdykaUnitId ?? null,
      active: input.active ?? true,
    };
    this.units.push(record);
    if (input.userId) {
      await this.assignUser(record.id, { userId: input.userId, source: 'manual' });
    }
    return record;
  }

  async update(id: string, input: Partial<HealthUnitInput>): Promise<HealthUnit | null> {
    const unit = this.units.find((item) => item.id === id);
    if (!unit) return null;
    Object.assign(unit, {
      code: input.code ?? unit.code,
      name: input.name ?? unit.name,
      active: input.active ?? unit.active,
      userId: input.userId ?? unit.userId,
      vatNumber: input.vatNumber ?? unit.vatNumber,
      hdykaUnitId: input.hdykaUnitId ?? unit.hdykaUnitId,
    });
    return unit;
  }

  async remove(id: string): Promise<boolean> {
    const index = this.units.findIndex((unit) => unit.id === id);
    if (index === -1) return false;
    this.units.splice(index, 1);
    for (let i = this.exams.length - 1; i >= 0; i--) {
      if (this.exams[i].unitId === id) this.exams.splice(i, 1);
    }
    return true;
  }

  async listExams(unitId: string): Promise<UnitExam[]> {
    const result: UnitExam[] = [];
    for (const link of this.exams.filter((item) => item.unitId === unitId)) {
      const exam = await this.catalog.get(link.examMappingId);
      if (exam) result.push({ id: link.id, unitId, active: link.active, exam });
    }
    return result;
  }

  async addExam(unitId: string, examMappingId: string): Promise<UnitExam> {
    const exam = await this.catalog.get(examMappingId);
    if (!exam) throw new Error(`Δεν βρέθηκε εξέταση με id ${examMappingId}`);
    let link = this.exams.find((item) => item.unitId === unitId && item.examMappingId === examMappingId);
    if (!link) {
      link = { id: randomUUID(), unitId, examMappingId, active: true };
      this.exams.push(link);
    } else {
      link.active = true;
    }
    return { id: link.id, unitId, active: link.active, exam };
  }

  async removeExam(unitId: string, examMappingId: string): Promise<boolean> {
    const index = this.exams.findIndex(
      (item) => item.unitId === unitId && item.examMappingId === examMappingId,
    );
    if (index === -1) return false;
    this.exams.splice(index, 1);
    return true;
  }

  async listUsers(unitId: string): Promise<UnitUser[]> {
    return this.members.filter((member) => member.unitId === unitId);
  }

  async assignUser(unitId: string, input: UnitUserInput): Promise<UnitUser> {
    const existing = this.members.find((member) => member.userId === input.userId);
    if (existing) {
      existing.unitId = unitId;
      existing.userName = input.userName ?? existing.userName;
      existing.userEmail = input.userEmail ?? existing.userEmail;
      existing.source = input.source ?? existing.source;
      return existing;
    }
    const member: UnitUser = {
      id: randomUUID(),
      unitId,
      userId: input.userId,
      userName: input.userName ?? null,
      userEmail: input.userEmail ?? null,
      source: input.source ?? 'manual',
    };
    this.members.push(member);
    return member;
  }

  async removeUser(unitId: string, userId: string): Promise<boolean> {
    const index = this.members.findIndex(
      (member) => member.unitId === unitId && member.userId === userId,
    );
    if (index === -1) return false;
    this.members.splice(index, 1);
    return true;
  }

  /** Στο in-memory mode δεν υπάρχει ΗΔΥΚΑ — επιστρέφει μηδενικά. */
  async syncFromHdyka(): Promise<HealthUnitSyncResult> {
    return { users: 0, unitsCreated: 0, unitsUpdated: 0, memberships: 0, skipped: 0 };
  }
}

export class MemoryWorklistRepository {
  constructor(
    private readonly units: MemoryHealthUnitRepository,
    private readonly orders: MemoryOrderRepository,
    private readonly catalog?: MemoryExamCatalogRepository,
  ) {}

  async pendingForUnit(unitId: string, instrumentId: string) {
    const unit = await this.units.get(unitId);
    if (!unit) return [];
    const unitExams = (await this.units.listExams(unitId)).filter((entry) => entry.active);
    const orders = await this.orders.list({ instrumentId, limit: 500 });
    const rows: Array<Record<string, unknown>> = [];

    for (const order of orders) {
      if (order.status !== 'pending' && order.status !== 'sent') continue;
      for (const exam of unitExams) {
        const requested = order.tests.some(
          (test) =>
            test.code.toUpperCase() === exam.exam.examCode.toUpperCase() ||
            (test.loinc ?? '').toUpperCase() === exam.exam.loincCode.toUpperCase() ||
            (exam.exam.analyzerCode ?? '').toUpperCase() === test.code.toUpperCase(),
        );
        if (!requested) continue;
        rows.push({
          order_code: order.orderCode,
          sample_id: order.sampleId,
          priority: order.priority as Priority,
          patient: order.patient,
          unit_id: unit.id,
          unit_code: unit.code,
          unit_name: unit.name,
          exam_code: exam.exam.examCode,
          exam_name: exam.exam.examName,
          loinc_code: exam.exam.loincCode,
          analyzer_code: exam.exam.analyzerCode,
          unit_of_measure: exam.exam.unit,
          ref_low: exam.exam.refLow === null ? null : String(exam.exam.refLow),
          ref_high: exam.exam.refHigh === null ? null : String(exam.exam.refHigh),
        });
      }
    }
    return rows as never;
  }
}
