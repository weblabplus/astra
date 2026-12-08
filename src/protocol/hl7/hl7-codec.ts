import type { NormalizedResult, OrderRequest, PatientRef } from '../../domain/types';

export const MLLP = {
  VT: 0x0b,
  FS: 0x1c,
  CR: 0x0d,
} as const;

export interface Hl7Delimiters {
  field: string;
  component: string;
  repeat: string;
  escape: string;
  subcomponent: string;
}

export const DEFAULT_HL7_DELIMITERS: Hl7Delimiters = {
  field: '|',
  component: '^',
  repeat: '~',
  escape: '\\',
  subcomponent: '&',
};

export interface Hl7Segment {
  id: string;
  fields: string[];
  raw: string;
}

export interface Hl7Message {
  delimiters: Hl7Delimiters;
  segments: Hl7Segment[];
  messageType?: string;
  triggerEvent?: string;
  controlId?: string;
  sendingApp?: string;
  raw: string;
}

export interface ParsedOru extends Hl7Message {
  patient?: PatientRef;
  sampleId?: string;
  orderCode?: string;
  results: NormalizedResult[];
}

export function splitHl7Segments(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/)
    .map((s) => s.replace(/[\x0b\x1c\x00]/g, '').trimEnd())
    .filter((s) => s.length > 0);
}

export function parseHl7Delimiters(msh: string): Hl7Delimiters {
  if (!msh.startsWith('MSH') || msh.length < 5) return { ...DEFAULT_HL7_DELIMITERS };
  const field = msh[3];
  const encoding = msh.slice(4).split(field)[0] ?? '^~\\&';
  return {
    field,
    component: encoding[0] || '^',
    repeat: encoding[1] || '~',
    escape: encoding[2] || '\\',
    subcomponent: encoding[3] || '&',
  };
}

export function parseHl7Message(raw: string): Hl7Message {
  const segments = splitHl7Segments(raw).map((line) => {
    const delimiters = parseHl7Delimiters(line);
    return {
      id: line.slice(0, 3).toUpperCase(),
      fields: line.split(delimiters.field),
      raw: line,
    };
  });
  const msh = segments.find((s) => s.id === 'MSH');
  const delimiters = msh ? parseHl7Delimiters(msh.raw) : { ...DEFAULT_HL7_DELIMITERS };

  const message: Hl7Message = { delimiters, segments, raw };
  if (msh) {
    message.sendingApp = hl7Field(msh, 3, delimiters);
    const type = hl7Field(msh, 9, delimiters);
    const [code, event] = type.split(delimiters.component);
    message.messageType = code || undefined;
    message.triggerEvent = event || undefined;
    message.controlId = hl7Field(msh, 10, delimiters);
  }
  return message;
}

/** Επιστρέφει HL7 field n (1-based). Για το MSH, το MSH-1 είναι ο field separator. */
export function hl7Field(segment: Hl7Segment, n: number, d: Hl7Delimiters): string {
  if (segment.id === 'MSH') {
    if (n === 1) return d.field;
    return segment.fields[n - 1] ?? '';
  }
  return segment.fields[n] ?? '';
}

export function hl7Component(value: string | undefined, index: number, d: Hl7Delimiters): string | undefined {
  if (!value) return undefined;
  const parts = value.split(d.component);
  return parts[index]?.trim() || undefined;
}

/** Αποκωδικοποιεί HL7 escape sequences (π.χ. \F\, \S\, \T\, \R\, \E\). */
export function unescapeHl7(value: string, d: Hl7Delimiters): string {
  if (!value || !value.includes(d.escape)) return value;
  const map: Record<string, string> = {
    F: d.field,
    S: d.component,
    R: d.repeat,
    T: d.subcomponent,
    E: d.escape,
  };
  return value.replace(/\\([FSRTE])\\/g, (_, key: string) => map[key] ?? '');
}

export function escapeHl7(value: string, d: Hl7Delimiters): string {
  return value
    .replace(new RegExp(`\\${d.escape}`, 'g'), `${d.escape}E${d.escape}`)
    .replace(new RegExp(`\\${d.field}`, 'g'), `${d.escape}F${d.escape}`)
    .replace(new RegExp(`\\${d.component}`, 'g'), `${d.escape}S${d.escape}`)
    .replace(new RegExp(`\\${d.repeat}`, 'g'), `${d.escape}R${d.escape}`)
    .replace(new RegExp(`\\${d.subcomponent}`, 'g'), `${d.escape}T${d.escape}`);
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const cleaned = value.trim().replace(',', '.');
  if (!/^[-+]?\d*\.?\d+$/.test(cleaned)) return undefined;
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

function hl7DateToIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/\D/g, '');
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

export function toHl7Timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function parsePatientName(value: string | undefined, d: Hl7Delimiters): string | undefined {
  if (!value) return undefined;
  const [family, given, middle] = value.split(d.component);
  const name = [family, given, middle].filter(Boolean).join(' ').trim();
  return name || undefined;
}

/** Υποστηρίζει τόσο `CODE^NAME` όσο και `^^^CODE^NAME^SYSTEM`. */
function parseHl7TestId(
  value: string | undefined,
  d: Hl7Delimiters,
): { code: string; name?: string; loinc?: string } {
  if (!value) return { code: '' };
  const parts = value.split(d.component).map((p) => p.trim());
  if (parts.length >= 4 && parts.slice(0, 3).every((p) => p === '')) {
    return { code: parts[3], name: parts[4] || undefined, loinc: parts[5] || undefined };
  }
  const code = parts[0] || '';
  const name = parts[1] || undefined;
  const system = (parts[2] || '').toUpperCase();
  const loinc = system === 'LN' ? code : undefined;
  return { code, name, loinc };
}

function parseReferenceRange(value: string | undefined, d: Hl7Delimiters): { low?: number; high?: number } {
  if (!value) return {};
  const comps = value.split(d.component);
  if (comps.length >= 2) return { low: parseNumber(comps[0]), high: parseNumber(comps[1]) };
  const match = value.trim().match(/^(-?\d*\.?\d+)\s*(?:-|–)\s*(-?\d*\.?\d+)$/);
  if (match) return { low: parseNumber(match[1]), high: parseNumber(match[2]) };
  return {};
}

/** Parsing ORU^R01 (και άλλων result messages με OBX). */
export function parseHl7Results(raw: string): ParsedOru {
  const message = parseHl7Message(raw);
  const d = message.delimiters;
  const parsed: ParsedOru = { ...message, results: [] };

  let patient: PatientRef | undefined;
  let sampleId: string | undefined;
  let orderCode: string | undefined;

  for (const segment of message.segments) {
    switch (segment.id) {
      case 'PID': {
        patient = {
          id: hl7Component(hl7Field(segment, 3, d), 0, d) ?? hl7Field(segment, 3, d),
          name: parsePatientName(hl7Field(segment, 5, d), d),
          birthDate: hl7DateToIso(hl7Field(segment, 7, d)),
          sex: hl7Field(segment, 8, d) || undefined,
        };
        break;
      }
      case 'OBR': {
        orderCode = orderCode ?? (hl7Field(segment, 2, d) || hl7Field(segment, 3, d) || undefined);
        sampleId = sampleId ?? (hl7Field(segment, 3, d) || hl7Field(segment, 2, d) || undefined);
        break;
      }
      case 'OBX': {
        const idField = hl7Field(segment, 3, d);
        const testId = parseHl7TestId(idField, d);
        const testCode = testId.code;
        if (!testCode) break;
        const testName = testId.name;
        const value = unescapeHl7(hl7Field(segment, 5, d), d);
        if (!value) break;
        const units = hl7Field(segment, 6, d) || undefined;
        const range = parseReferenceRange(hl7Field(segment, 7, d), d);
        const flag = hl7Field(segment, 8, d) || undefined;
        parsed.results.push({
          testCode,
          testName,
          loincCode: testId.loinc,
          value,
          numericValue: parseNumber(value),
          unit: units,
          refLow: range.low,
          refHigh: range.high,
          abnormalFlag: flag,
          status: hl7Field(segment, 11, d) || undefined,
          observedAt: hl7DateToIso(hl7Field(segment, 14, d)),
        });
        break;
      }
      case 'NTE': {
        const last = parsed.results[parsed.results.length - 1];
        const comment = unescapeHl7(hl7Field(segment, 3, d), d).trim();
        if (last && comment) last.comment = last.comment ? `${last.comment} ${comment}` : comment;
        break;
      }
      default:
        break;
    }
  }

  parsed.patient = patient;
  parsed.sampleId = sampleId;
  parsed.orderCode = orderCode;
  return parsed;
}

export interface BuildOrderOptions {
  now?: Date;
  controlId?: string;
  sendingApp?: string;
  sendingFacility?: string;
  receivingApp?: string;
  receivingFacility?: string;
  version?: string;
  messageType?: string;
}

function controlIdFor(now: Date): string {
  return `A${now.getTime().toString(36)}`.toUpperCase().slice(0, 12);
}

function buildMsh(
  type: string,
  controlId: string,
  options: BuildOrderOptions,
  now: Date,
  d: Hl7Delimiters,
): string {
  const sender = options.sendingApp ?? 'ASTRA';
  const senderFacility = options.sendingFacility ?? 'MEDILAB';
  const receiver = options.receivingApp ?? 'ANALYZER';
  const receiverFacility = options.receivingFacility ?? 'LAB';
  const version = options.version ?? '2.5';
  return [
    'MSH',
    `${d.component}${d.repeat}${d.escape}${d.subcomponent}`,
    sender,
    senderFacility,
    receiver,
    receiverFacility,
    toHl7Timestamp(now),
    '',
    type,
    controlId,
    'P',
    version,
  ].join(d.field);
}

/** Κατασκευάζει OML^O21 (order message) — μία ομάδα ORC/OBR ανά εξέταση. */
export function buildHl7OrderMessage(order: OrderRequest, options: BuildOrderOptions = {}): string {
  const now = options.now ?? new Date();
  const d = DEFAULT_HL7_DELIMITERS;
  const controlId = options.controlId ?? controlIdFor(now);
  const messageType = options.messageType ?? 'OML^O21';
  const segments: string[] = [buildMsh(messageType, controlId, options, now, d)];

  const patient = order.patient ?? {};
  // Σύμβαση: «ΕΠΩΝΥΜΟ ΟΝΟΜΑ» → PID-5 = ΕΠΩΝΥΜΟ^ΟΝΟΜΑ
  const patientName = patient.name ? patient.name.trim().split(/\s+/).join(d.component) : '';
  segments.push(
    [
      'PID',
      '1',
      '',
      patient.id ?? '',
      '',
      patientName,
      '',
      (patient.birthDate ?? '').replace(/\D/g, '').slice(0, 8),
      patient.sex ?? '',
    ].join(d.field),
  );
  segments.push(['PV1', '1', 'O'].join(d.field));

  const priority = order.priority === 'S' ? 'S' : 'R';
  order.tests.forEach((test, index) => {
    segments.push(
      ['ORC', 'NW', order.orderCode, order.sampleId, '', priority, toHl7Timestamp(now)].join(d.field),
    );
    segments.push(
      [
        'OBR',
        String(index + 1),
        order.orderCode,
        order.sampleId,
        `${test.code}${d.component}${test.name ?? ''}${d.component}L`,
        priority,
        toHl7Timestamp(now),
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
      ].join(d.field),
    );
  });

  return `${segments.join('\r')}\r`;
}

export function buildHl7Ack(
  original: Hl7Message,
  options: { code?: 'AA' | 'AE' | 'AR'; text?: string; now?: Date } = {},
): string {
  const now = options.now ?? new Date();
  const d = original.delimiters;
  const controlId = `ACK${now.getTime().toString(36)}`.toUpperCase();
  const msh = buildMsh(
    'ACK',
    controlId,
    {
      sendingApp: original.sendingApp ?? 'ASTRA',
      receivingApp: 'ANALYZER',
      version: '2.5',
    },
    now,
    d,
  );
  const msa = ['MSA', options.code ?? 'AA', original.controlId ?? '', options.text ?? ''].join(d.field);
  return `${msh}\r${msa}\r`;
}

/** MLLP framing: VT + message + FS CR */
export function wrapMllp(message: string): Buffer {
  return Buffer.concat([
    Buffer.from([MLLP.VT]),
    Buffer.from(message, 'utf8'),
    Buffer.from([MLLP.FS, MLLP.CR]),
  ]);
}

/** Διαβάζει ένα πλήρες MLLP frame. null αν είναι ελλιπές. */
export function readMllpFrame(buffer: Buffer): { message: string; bytesConsumed: number } | null {
  const start = buffer.indexOf(MLLP.VT);
  if (start === -1) return null;
  const end = buffer.indexOf(MLLP.FS, start + 1);
  if (end === -1) return null;
  const message = buffer.slice(start + 1, end).toString('utf8');
  let consumed = end + 1;
  if (buffer[consumed] === MLLP.CR) consumed += 1;
  const skipped = start;
  return { message, bytesConsumed: skipped + consumed };
}

/** Καθαρίζει τυχόν VT/FS/CR πριν το parsing. */
export function stripMllp(buffer: string): string {
  return buffer.replace(/[\x0b\x1c]/g, '').replace(/\r\n?/g, '\r');
}

export interface Hl7ResultPayload {
  sampleId: string;
  orderCode?: string;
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
    comment?: string;
  }>;
}

/** Κατασκευάζει ORU^R01 (χρήση από simulator/tests). */
export function buildHl7ResultMessage(
  payload: Hl7ResultPayload,
  options: BuildOrderOptions = {},
): string {
  const now = options.now ?? new Date();
  const d = DEFAULT_HL7_DELIMITERS;
  const controlId = options.controlId ?? controlIdFor(now);
  const ts = toHl7Timestamp(now);
  const segments: string[] = [
    buildMsh(options.messageType ?? 'ORU^R01', controlId, options, now, d),
  ];

  const patient = payload.patient ?? {};
  const patientParts = (patient.name ?? '').trim().split(/\s+/).filter(Boolean);
  const patientName = patientParts.join(d.component);
  segments.push(
    [
      'PID',
      '1',
      '',
      patient.id ?? '',
      '',
      patientName,
      '',
      (patient.birthDate ?? '').replace(/\D/g, '').slice(0, 8),
      patient.sex ?? '',
    ].join(d.field),
  );

  segments.push(
    [
      'OBR',
      '1',
      payload.orderCode ?? '',
      payload.sampleId,
      'PANEL',
      '',
      ts,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'F',
    ].join(d.field),
  );

  payload.results.forEach((result, index) => {
    const reference =
      result.refLow !== undefined || result.refHigh !== undefined
        ? `${result.refLow ?? ''}-${result.refHigh ?? ''}`
        : '';
    segments.push(
      [
        'OBX',
        String(index + 1),
        'NM',
        `${result.testCode}${d.component}${result.testName ?? ''}${d.component}L`,
        '',
        escapeHl7(result.value, d),
        result.unit ?? '',
        reference,
        result.abnormalFlag ?? '',
        '',
        '',
        result.status ?? 'F',
        '',
        '',
        toHl7Timestamp(result.observedAt ?? now),
      ].join(d.field),
    );
    if (result.comment) {
      segments.push(['NTE', '1', 'L', escapeHl7(result.comment, d)].join(d.field));
    }
  });

  return `${segments.join('\r')}\r`;
}

