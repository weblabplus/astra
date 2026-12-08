import type { NormalizedResult, OrderRequest, PatientRef, Priority } from '../../domain/types';

export const ASTM = {
  ENQ: 0x05,
  ACK: 0x06,
  NAK: 0x15,
  EOT: 0x04,
  STX: 0x02,
  ETX: 0x03,
  CR: 0x0d,
  LF: 0x0a,
} as const;

export interface AstmDelimiters {
  field: string;
  repeat: string;
  component: string;
  escape: string;
}

export const DEFAULT_ASTM_DELIMITERS: AstmDelimiters = {
  field: '|',
  repeat: '\\',
  component: '^',
  escape: '&',
};

export interface AstmRecord {
  type: string;
  fields: string[];
  raw: string;
}

export interface AstmMessage {
  delimiters: AstmDelimiters;
  records: AstmRecord[];
  patient?: PatientRef;
  sampleId?: string;
  orderCode?: string;
  controlId?: string;
  /** Barcode από Q record (host query). */
  queryBarcode?: string;
  results: NormalizedResult[];
  raw: string;
}

/** Χωρισμός σε records. Υποστηρίζει CR, LF και CRLF. */
export function splitAstmRecords(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\x00/g, '').trimEnd())
    .filter((line) => line.length > 0);
}

/** Διαβάζει τα delimiters από το H record (π.χ. `H|\^&`). */
export function parseAstmDelimiters(headerRecord: string): AstmDelimiters {
  if (headerRecord.length < 2 || headerRecord[0].toUpperCase() !== 'H') {
    return { ...DEFAULT_ASTM_DELIMITERS };
  }
  const field = headerRecord[1] || '|';
  const headerFields = headerRecord.split(field);
  const encoding = headerFields[1] ?? '\\^&';
  return {
    field,
    repeat: encoding[0] || '\\',
    component: encoding[1] || '^',
    escape: encoding[2] || '&',
  };
}

export function parseAstmRecords(text: string, delimiters?: AstmDelimiters): AstmRecord[] {
  const lines = splitAstmRecords(text);
  const resolved = delimiters ?? parseAstmDelimiters(lines[0] ?? '');
  return lines.map((raw) => {
    const fields = raw.split(resolved.field);
    return { type: (fields[0] || '').toUpperCase(), fields, raw };
  });
}

export function components(value: string | undefined, d: AstmDelimiters): string[] {
  return value ? value.split(d.component) : [];
}

export function repeats(value: string | undefined, d: AstmDelimiters): string[] {
  return value ? value.split(d.repeat) : [];
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const cleaned = value.trim().replace(',', '.');
  if (!/^[-+]?\d*\.?\d+$/.test(cleaned)) return undefined;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Αναγνωρίζει 70^110, 70-110, <5, >10, 4.0–10.0. */
export function parseReferenceRange(
  value: string | undefined,
  d: AstmDelimiters = DEFAULT_ASTM_DELIMITERS,
): { low?: number; high?: number } {
  if (!value) return {};
  const raw = value.trim();
  if (!raw) return {};

  const parts = components(raw, d).filter((p) => p.trim().length > 0);
  if (parts.length >= 2) {
    return { low: parseNumber(parts[0]), high: parseNumber(parts[1]) };
  }

  if (/^[<>]=?\s*/.test(raw)) {
    const num = parseNumber(raw.replace(/^[<>]=?\s*/, ''));
    return raw.startsWith('<') ? { high: num } : { low: num };
  }

  const range = raw.match(/^(-?\d*\.?\d+)\s*(?:-|–|to)\s*(-?\d*\.?\d+)$/i);
  if (range) {
    return { low: parseNumber(range[1]), high: parseNumber(range[2]) };
  }

  const single = parseNumber(raw);
  return single === undefined ? {} : { low: single };
}

/** ASTM timestamp: YYYYMMDD[HHMM[SS]] → ISO (UTC). */
export function astmDateToIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.trim().replace(/\D/g, '');
  if (digits.length < 8) return undefined;
  const date = new Date(
    Date.UTC(
      +digits.slice(0, 4),
      +digits.slice(4, 6) - 1,
      +digits.slice(6, 8),
      +(digits.slice(8, 10) || '00'),
      +(digits.slice(10, 12) || '00'),
      +(digits.slice(12, 14) || '00'),
    ),
  );
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export function toAstmTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function formatPatientName(name: string | undefined, d: AstmDelimiters): string {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  // Σύμβαση: «ΕΠΩΝΥΜΟ ΟΝΟΜΑ» → ΕΠΩΝΥΜΟ^ΟΝΟΜΑ
  const [last, ...rest] = parts;
  return [last, ...rest].join(d.component);
}

function parsePatientName(value: string | undefined, d: AstmDelimiters): string | undefined {
  const parts = components(value, d).filter((p) => p.trim());
  if (parts.length === 0) return undefined;
  return parts.join(' ');
}

function parseTestId(
  value: string | undefined,
  d: AstmDelimiters,
): { code: string; name?: string; loinc?: string } {
  const parts = components(value, d).map((p) => p.trim());
  // Συνήθης μορφή: ^^^CODE^NAME[^SYSTEM] — SYSTEM 'LN' σημαίνει LOINC.
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) return { code: '' };

  const system = (parts[5] ?? '').toUpperCase();
  const loinc = system === 'LN' && parts[3] ? parts[3] : undefined;
  // Κάποιοι αναλυτές στέλνουν ^^^<LOINC>^LN (system στη θέση του name).
  const loincInName = (parts[4] ?? '').toUpperCase() === 'LN' && parts[3] ? parts[3] : undefined;

  if (parts.length >= 5) {
    return {
      code: parts[3] || nonEmpty[0],
      name: parts[4] || undefined,
      loinc: loinc ?? loincInName,
    };
  }
  return { code: nonEmpty[0], name: nonEmpty[1] };
}

export function parseAstmMessage(raw: string): AstmMessage {
  const records = parseAstmRecords(raw);
  const delimiters = parseAstmDelimiters(records[0]?.raw ?? '');
  const message: AstmMessage = { delimiters, records, results: [], raw };
  let currentSampleId: string | undefined;

  for (const record of records) {
    const f = record.fields;
    switch (record.type) {
      case 'H': {
        const control = f[6] || f[7] || f[8];
        if (control) message.controlId = control;
        break;
      }
      case 'P': {
        const patientId = f[3] || f[2] || '';
        message.patient = {
          id: patientId || undefined,
          name: parsePatientName(f[5], delimiters),
          birthDate: astmDateToIso(f[7] || f[8]),
          sex: f[8] || f[9] || undefined,
        };
        break;
      }
      case 'O': {
        currentSampleId = f[2] || currentSampleId;
        message.sampleId = message.sampleId ?? currentSampleId;
        if (f[2]) message.orderCode = f[2];
        break;
      }
      case 'R': {
        const testId = parseTestId(f[2], delimiters);
        if (!testId.code) break;
        const value = (f[3] ?? '').trim();
        if (!value) break;
        const range = parseReferenceRange(f[5], delimiters);
        message.results.push({
          testCode: testId.code,
          testName: testId.name,
          loincCode: testId.loinc,
          value,
          numericValue: parseNumber(value),
          unit: f[4]?.trim() || undefined,
          refLow: range.low,
          refHigh: range.high,
          abnormalFlag: f[6]?.trim() || undefined,
          status: f[8]?.trim() || undefined,
          observedAt: astmDateToIso(f[12] || f[11]),
        });
        break;
      }
      case 'Q': {
        // Host query: Q|seq|^<barcode> — ζητά τις εξετάσεις για το δείγμα.
        const candidate = (f[3] || f[2] || '').trim();
        const cleaned = candidate.replace(/^\^+/, '').trim();
        if (cleaned) message.queryBarcode = cleaned;
        break;
      }
      case 'C': {
        const last = message.results[message.results.length - 1];
        if (last) {
          const comment = f.slice(2).filter(Boolean).join(' ').trim();
          if (comment) last.comment = last.comment ? `${last.comment} ${comment}` : comment;
        }
        break;
      }
      default:
        break;
    }
  }

  if (!message.sampleId) message.sampleId = currentSampleId;
  return message;
}

export interface BuildOrderOptions {
  delimiters?: AstmDelimiters;
  now?: Date;
  senderName?: string;
  senderVersion?: string;
  controlId?: string;
}

/** Κατασκευάζει H/P/O/L records για αποστολή παραγγελίας. */
export function buildAstmOrderRecords(order: OrderRequest, options: BuildOrderOptions = {}): string[] {
  const d = options.delimiters ?? DEFAULT_ASTM_DELIMITERS;
  const now = options.now ?? new Date();
  const ts = toAstmTimestamp(now);
  const controlId = options.controlId ?? `A${now.getTime().toString(36)}`.toUpperCase().slice(0, 8);
  const sender = options.senderName ?? 'ASTRA';
  const version = options.senderVersion ?? '1.0';

  const header = [
    'H',
    `${d.repeat}${d.component}${d.escape}`,
    '',
    '',
    `${sender}${d.component}${version}`,
    '',
    controlId,
    '',
    '',
    '',
    '',
    'P',
    'E1394-97',
    ts,
  ].join(d.field);

  const patient = order.patient ?? {};
  const patientId = patient.id ?? '';
  const patientRecord = [
    'P',
    '1',
    patientId,
    patientId,
    '',
    formatPatientName(patient.name, d),
    '',
    (patient.birthDate ?? '').replace(/\D/g, '').slice(0, 8),
    patient.sex ?? '',
  ].join(d.field);

  const records = [header, patientRecord];
  const priority: Priority = order.priority ?? 'R';

  order.tests.forEach((test, index) => {
    records.push(
      [
        'O',
        String(index + 1),
        order.sampleId,
        order.instrumentSampleId ?? order.sampleId,
        `^^^${test.code}${d.component}${test.name ?? ''}`,
        priority,
        '',
        ts,
      ].join(d.field),
    );
  });

  if (order.tests.length === 0) {
    records.push(['O', '1', order.sampleId, order.instrumentSampleId ?? order.sampleId, '', priority, '', ts].join(d.field));
  }

  records.push(['L', '1', 'N'].join(d.field));
  return records;
}

export function buildAstmOrderText(order: OrderRequest, options: BuildOrderOptions = {}): string {
  return `${buildAstmOrderRecords(order, options).join('\r')}\r`;
}

export interface AstmFrame {
  frameNumber: number;
  text: string;
  checksum?: string;
  checksumValid: boolean;
}

export interface BuildFramesOptions {
  checksum: boolean;
  frameSize: number;
}

function checksumOf(body: Buffer): number {
  let sum = 0;
  for (const byte of body) sum = (sum + byte) & 0xff;
  return sum;
}

/** Χωρίζει το κείμενο σε low-level frames (STX FN … ETX [C1 C2] FN CR). */
export function buildAstmFrames(text: string, options: BuildFramesOptions): Buffer[] {
  const frameSize = Math.max(1, options.frameSize || 240);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += frameSize) chunks.push(text.slice(i, i + frameSize));
  if (chunks.length === 0) chunks.push('');

  return chunks.map((chunk, index) => {
    const frameNumber = (index % 7) + 1; // 1..7
    const body = Buffer.concat([
      Buffer.from(String(frameNumber), 'ascii'),
      Buffer.from(chunk, 'utf8'),
      Buffer.from([ASTM.ETX]),
    ]);
    const tail = options.checksum
      ? Buffer.from(`${checksumOf(body).toString(16).toUpperCase().padStart(2, '0')}${frameNumber}\r`, 'ascii')
      : Buffer.from(`${frameNumber}\r`, 'ascii');
    return Buffer.concat([Buffer.from([ASTM.STX]), body, tail]);
  });
}

/**
 * Διαβάζει ένα πλήρες frame από την αρχή του buffer.
 * Επιστρέφει null αν δεν έχει φτάσει ακόμη ολόκληρο.
 */
export function readAstmFrame(
  buffer: Buffer,
  expectChecksum: boolean,
): { frame: AstmFrame; bytesConsumed: number } | null {
  if (buffer.length < 2 || buffer[0] !== ASTM.STX) return null;
  const etx = buffer.indexOf(ASTM.ETX, 1);
  if (etx === -1) return null;

  const frameNumber = buffer[1] - 0x30;
  const text = buffer.slice(2, etx).toString('utf8');
  const afterEtx = etx + 1;
  let checksum: string | undefined;
  let checksumValid = true;
  let crIndex: number;

  if (expectChecksum) {
    if (buffer.length < afterEtx + 4) return null;
    checksum = buffer.slice(afterEtx, afterEtx + 2).toString('ascii').toUpperCase();
    if (!/^[0-9A-F]{2}$/.test(checksum)) return null;
    crIndex = buffer.indexOf(ASTM.CR, afterEtx + 2);
    if (crIndex === -1) return null;
  } else {
    crIndex = buffer.indexOf(ASTM.CR, afterEtx);
    if (crIndex === -1) return null;
  }

  if (expectChecksum && checksum) {
    const body = buffer.slice(1, afterEtx);
    checksumValid = checksumOf(body).toString(16).toUpperCase().padStart(2, '0') === checksum;
  }

  return {
    frame: { frameNumber, text, checksum, checksumValid },
    bytesConsumed: crIndex + 1,
  };
}

export function ackByte(frameNumber = 0): Buffer {
  return Buffer.from([ASTM.ACK, 0x30 + (frameNumber % 8)]);
}

export function nakByte(frameNumber = 0): Buffer {
  return Buffer.from([ASTM.NAK, 0x30 + (frameNumber % 8)]);
}

export function enqByte(): Buffer {
  return Buffer.from([ASTM.ENQ]);
}

export function eotByte(): Buffer {
  return Buffer.from([ASTM.EOT]);
}

export interface AstmResultPayload {
  sampleId: string;
  patient?: PatientRef;
  results: Array<{
    testCode: string;
    testName?: string;
    value: string;
    unit?: string;
    refLow?: number;
    refHigh?: number;
    abnormalFlag?: string;
    status?: string;
    observedAt?: Date;
  }>;
}

/** Κατασκευάζει H/P/O/R/L records αποτελεσμάτων (χρήση από simulator/tests). */
export function buildAstmResultText(
  payload: AstmResultPayload,
  options: { now?: Date; delimiters?: AstmDelimiters; senderName?: string } = {},
): string {
  const d = options.delimiters ?? DEFAULT_ASTM_DELIMITERS;
  const now = options.now ?? new Date();
  const ts = toAstmTimestamp(now);
  const sender = options.senderName ?? 'ANALYZER';

  const header = [
    'H',
    `${d.repeat}${d.component}${d.escape}`,
    '',
    '',
    `${sender}${d.component}1.0`,
    '',
    '',
    '',
    '',
    '',
    '',
    'P',
    'E1394-97',
    ts,
  ].join(d.field);

  const patient = payload.patient ?? {};
  const patientRecord = [
    'P',
    '1',
    patient.id ?? '',
    patient.id ?? '',
    '',
    formatPatientName(patient.name, d),
    '',
    (patient.birthDate ?? '').replace(/\D/g, '').slice(0, 8),
    patient.sex ?? '',
  ].join(d.field);

  const orderRecord = ['O', '1', payload.sampleId, payload.sampleId, '', 'R', '', ts, '', '', '', '', '', '', 'F'].join(
    d.field,
  );

  const resultRecords = payload.results.map((result, index) => {
    const testId = `^^^${result.testCode}${d.component}${result.testName ?? ''}`;
    const reference =
      result.refLow !== undefined || result.refHigh !== undefined
        ? `${result.refLow ?? ''}${d.component}${result.refHigh ?? ''}`
        : '';
    return [
      'R',
      String(index + 1),
      testId,
      result.value,
      result.unit ?? '',
      reference,
      result.abnormalFlag ?? '',
      '',
      result.status ?? 'F',
      '',
      '',
      '',
      toAstmTimestamp(result.observedAt ?? now),
    ].join(d.field);
  });

  return [...[header, patientRecord, orderRecord], ...resultRecords, ['L', '1', 'N'].join(d.field)].join('\r') + '\r';
}

