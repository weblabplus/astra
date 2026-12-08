export type Protocol = 'ASTM' | 'HL7';
export type ConnectionMode = 'server' | 'client';
export type Priority = 'R' | 'S';

export interface PatientRef {
  id?: string;
  name?: string;
  birthDate?: string;
  sex?: string;
}

export interface TestRequest {
  code: string;
  name?: string;
  loinc?: string;
  unit?: string;
}

export interface NormalizedResult {
  testCode: string;
  testName?: string;
  value: string;
  numericValue?: number;
  unit?: string;
  refLow?: number;
  refHigh?: number;
  abnormalFlag?: string;
  status?: string;
  observedAt?: string;
  comment?: string;
}

export interface OrderRequest {
  orderCode: string;
  sampleId: string;
  priority?: Priority;
  patient?: PatientRef;
  tests: TestRequest[];
  instrumentSampleId?: string;
}

export interface InboundResultMessage {
  protocol: Protocol;
  controlId?: string;
  messageType?: string;
  sampleId?: string;
  orderCode?: string;
  patient?: PatientRef;
  results: NormalizedResult[];
  raw: string;
  receivedAt: string;
}

export interface InstrumentOptions {
  ackTimeoutMs: number;
  reconnectMs: number;
  frameSize: number;
  checksum: boolean;
  hl7Version: string;
  orderMessageType: string;
}

export interface InstrumentConfig {
  id: string;
  code: string;
  name: string;
  model: string | null;
  protocol: Protocol;
  mode: ConnectionMode;
  host: string | null;
  port: number;
  profile: string;
  enabled: boolean;
  /** Server mode: επιτρεπόμενες IP/CIDR για εισερχόμενες συνδέσεις. Κενό = global default. */
  allowedIps: string[];
  /** Endpoint που χρησιμοποιούν οι αναλυτές (π.χ. `lab.example.com:5310` ή ngrok). */
  publicEndpoint: string | null;
  options: InstrumentOptions;
}

export interface InstrumentInput {
  code: string;
  name: string;
  model?: string | null;
  protocol: Protocol;
  mode: ConnectionMode;
  host?: string | null;
  port: number;
  profile?: string;
  enabled?: boolean;
  allowedIps?: string[];
  publicEndpoint?: string | null;
  options?: Partial<InstrumentOptions>;
}

export interface OrderRecord {
  id: string;
  instrumentId: string | null;
  orderCode: string;
  sampleId: string;
  priority: Priority;
  patient: PatientRef;
  tests: TestRequest[];
  status: 'pending' | 'sent' | 'failed' | 'completed';
  controlId: string | null;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResultRecord {
  id: string;
  instrumentId: string | null;
  orderId: string | null;
  messageId: string | null;
  sampleId: string | null;
  patient: PatientRef;
  testCode: string;
  testName: string | null;
  value: string | null;
  numericValue: number | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  abnormalFlag: string | null;
  status: string | null;
  observedAt: string | null;
  receivedAt: string;
}

export interface MessageLogEntry {
  instrumentId: string | null;
  direction: 'in' | 'out';
  protocol: Protocol;
  mode: ConnectionMode | null;
  messageType: string | null;
  controlId: string | null;
  status: 'ok' | 'error' | 'received';
  error?: string | null;
  payload: string;
}

export interface PageOptions {
  limit: number;
  offset?: number;
}

// ── Repository contracts (για in-memory υλοποιήσεις στα tests) ──

export interface InstrumentRepository {
  list(): Promise<InstrumentConfig[]>;
  get(id: string): Promise<InstrumentConfig | null>;
  getByCode(code: string): Promise<InstrumentConfig | null>;
  create(input: InstrumentInput): Promise<InstrumentConfig>;
  update(id: string, input: Partial<InstrumentInput>): Promise<InstrumentConfig | null>;
  remove(id: string): Promise<boolean>;
}

export interface OrderRepository {
  create(input: OrderRequest & { instrumentId: string; controlId?: string | null }): Promise<OrderRecord>;
  get(id: string): Promise<OrderRecord | null>;
  list(filter: { instrumentId?: string; status?: string; limit: number; offset?: number }): Promise<OrderRecord[]>;
  markSent(id: string, controlId: string | null): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  markCompleted(orderId: string): Promise<void>;
  findOpenBySample(instrumentId: string, sampleId: string): Promise<OrderRecord | null>;
}

export interface ResultRepository {
  saveMany(
    instrumentId: string,
    message: InboundResultMessage,
    orderId: string | null,
    messageId?: string | null,
  ): Promise<ResultRecord[]>;
  list(filter: {
    instrumentId?: string;
    sampleId?: string;
    limit: number;
    offset?: number;
  }): Promise<ResultRecord[]>;
}

export interface MessageLogRepository {
  add(entry: MessageLogEntry): Promise<string>;
  list(filter: { instrumentId?: string; limit: number; offset?: number }): Promise<
    Array<MessageLogEntry & { id: string; createdAt: string }>
  >;
}
