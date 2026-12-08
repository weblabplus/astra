import express from 'express';
import { Server as HttpServer } from 'http';
import { createServer, connect, Server as NetServer, Socket } from 'net';
import { buildAstmResultText } from '../protocol/astm/astm-codec';
import { buildHl7ResultMessage } from '../protocol/hl7/hl7-codec';
import { AstmSender, createSender, Hl7Sender } from '../protocol/tcp/sender';
import { logger } from '../logger';

export type SimulatorProtocol = 'ASTM' | 'HL7';
export type SimulatorMode = 'server' | 'client';
export type SimulatorState = 'idle' | 'listening' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface TestSpec {
  testCode: string;
  testName?: string;
  value: string;
  unit?: string;
  refLow?: number;
  refHigh?: number;
  abnormalFlag?: string;
}

export interface SimulatorSettings {
  protocol: SimulatorProtocol;
  mode: SimulatorMode;
  host: string;
  port: number;
  sampleId: string;
  patientId: string;
  patientName: string;
  /** Μία εξέταση ανά γραμμή: CODE=VALUE:UNIT:LOW,HIGH[:FLAG] */
  testsText: string;
  /** Χειροκίνητο payload: αποστέλλεται αυτούσιο αντί για παραγόμενο. */
  manualPayload: boolean;
  /** Το payload του editor (ASTM records ή HL7 μήνυμα). */
  payloadText: string;
  /** ENQ/EOT handshake για ASTM (HL7 δεν επηρεάζεται). */
  sendHandshake: boolean;
  repeat: number;
  intervalMs: number;
  delayMs: number;
  checksum: boolean;
  frameSize: number;
  ackTimeoutMs: number;
  autoSend: boolean;
}

export type LogLevel = 'info' | 'success' | 'warn' | 'error';

export interface LogLine {
  id: number;
  time: string;
  level: LogLevel;
  message: string;
  kind?: 'signal' | 'message' | 'send' | 'order';
  direction?: 'in' | 'out';
  protocol?: SimulatorProtocol;
  payload?: string;
}

type LogDetails = Partial<Pick<LogLine, 'kind' | 'direction' | 'protocol' | 'payload'>>;

export interface SimulatorStatus {
  state: SimulatorState;
  peer: string | null;
  sentCount: number;
  lastError: string | null;
  settings: SimulatorSettings;
}

export function defaultSettings(): SimulatorSettings {
  return {
    protocol: 'ASTM',
    mode: 'server',
    host: '127.0.0.1',
    port: 5100,
    sampleId: 'SAMPLE-001',
    patientId: 'P-100',
    patientName: 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ',
    testsText: 'GLU=95:mg/dL:70,110\nHGB=13.5:g/dL:12,16',
    manualPayload: false,
    payloadText: '',
    sendHandshake: true,
    repeat: 1,
    intervalMs: 5000,
    delayMs: 300,
    checksum: true,
    frameSize: 240,
    ackTimeoutMs: 10000,
    autoSend: true,
  };
}

export function parseTestLines(text: string): TestSpec[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const eq = line.indexOf('=');
      if (eq === -1) throw new Error(`Μη έγκυρη γραμμή εξέτασης: "${line}" (αναμενόμενο CODE=VALUE...)`);
      const code = line.slice(0, eq).trim();
      const parts = line.slice(eq + 1).split(':');
      const [value = '', unit = '', range = '', flag = ''] = parts;
      const [low, high] = range.split(',');
      if (!code) throw new Error(`Λείπει κωδικός εξέτασης στη γραμμή "${line}"`);
      return {
        testCode: code.toUpperCase(),
        testName: code.toUpperCase(),
        value,
        unit: unit || undefined,
        refLow: low ? Number(low) : undefined,
        refHigh: high ? Number(high) : undefined,
        abnormalFlag: flag || undefined,
      };
    });
}

const MAX_LOGS = 500;

/** Κανονικοποίηση χειροκίνητου payload: LF→CR, αφαίρεση MLLP bytes, ένα CR στο τέλος. */
export function normalizePayload(payload: string): string {
  const clean = payload
    .replace(/[\x0b\x1c]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '\r')
    .replace(/\r+$/, '');
  return clean ? `${clean}\r` : '';
}

export interface PayloadPreset {
  id: string;
  label: string;
  protocol: SimulatorProtocol;
  description: string;
  payload: string;
}

/** Έτοιμα παραδείγματα για το χειροκίνητο payload editor. */
export function payloadPresets(): PayloadPreset[] {
  const astmBasic = [
    'H|\\^&|||SIMULATOR^1.0|||||||P|E1394-97|20261204120000',
    'P|1|P-1001|P-1001||ΠΑΠΑΔΟΠΟΥΛΟΣ^ΓΙΩΡΓΟΣ||19800517|M',
    'O|1|S-1001|S-1001||R||20261204120000|||||||F',
    'R|1|^^^GLU^Glucose|95|mg/dL|70^110||N||F||||20261204120000',
    'R|2|^^^HGB^Hemoglobin|17.2|g/dL|12^16|H||F||||20261204120000',
    'L|1|N',
  ]
    .join('\r')
    .concat('\r');

  const astmLong = [
    'H|\\^&|||SIMULATOR^1.0|||||||P|E1394-97|20261204121000',
    'P|1|P-2002|P-2002||ΔΗΜΗΤΡΙΟΥ^ΜΑΡΙΑ||19750322|F',
    'O|1|S-2002|S-2002||R||20261204121000|||||||F',
    'R|1|^^^GLU^Glucose|112|mg/dL|70^110|H||F||||20261204121000',
    'R|2|^^^UREA^Urea|48|mg/dL|15^40|H||F||||20261204121000',
    'R|3|^^^CREA^Creatinine|1.1|mg/dL|0.6^1.2|||F||||20261204121000',
    'R|4|^^^NA^Sodium|138|mmol/L|135^145|||F||||20261204121000',
    'R|5|^^^K^Potassium|4.2|mmol/L|3.5^5.1|||F||||20261204121000',
    'R|6|^^^CL^Chloride|101|mmol/L|98^107|||F||||20261204121000',
    'R|7|^^^CA^Calcium|9.4|mg/dL|8.6^10.3|||F||||20261204121000',
    'R|8|^^^PHOS^Phosphorus|3.1|mg/dL|2.5^4.5|||F||||20261204121000',
    'R|9|^^^AST^AST|31|U/L|5^40|||F||||20261204121000',
    'R|10|^^^ALT^ALT|45|U/L|5^45|||F||||20261204121000',
    'R|11|^^^ALP^ALP|78|U/L|40^130|||F||||20261204121000',
    'R|12|^^^TBIL^Total Bilirubin|0.8|mg/dL|0.2^1.2|||F||||20261204121000',
    'L|1|N',
  ]
    .join('\r')
    .concat('\r');

  const hl7Oru = [
    'MSH|^~\\&|SIMULATOR|LAB|ASTRA|MEDILAB|20261204122000||ORU^R01|SIM0001|P|2.5',
    'PID|1||P-3003||ΠΑΠΑΔΟΠΟΥΛΟΣ^ΓΙΩΡΓΟΣ||19800517|M',
    'OBR|1|ORD-3003|S-3003|PANEL||20261204122000',
    'OBX|1|NM|GLU^Glucose^L||95|mg/dL|70-110|N|||F|||20261204122000',
    'OBX|2|NM|HGB^Hemoglobin^L||17.2|g/dL|12-16|H|||F|||20261204122000',
    'NTE|1|L|Αυτόματο σχόλιο αναλυτή',
  ]
    .join('\r')
    .concat('\r');

  // Παράδειγμα με LOINC: το routing χρησιμοποιεί OBX-3.3 = LN.
  const hl7Loinc = [
    'MSH|^~\\&|ANALYZER|LAB|ASTRA|MEDILAB|20261208140000||ORU^R01|UNITSIM1|P|2.5',
    'PID|1||P-UNIT-1||ΠΑΠΑΔΟΠΟΥΛΟΣ^ΓΙΩΡΓΟΣ||19800517|M',
    'OBR|1|UNIT-ORD-1|UNIT-S-1|PANEL||20261208140000',
    'OBX|1|NM|2345-7^Glucose^LN||96|mg/dL|70-110|N|||F|||20261208140000',
    'OBX|2|NM|2823-3^Potassium^LN||4.3|mmol/L|3.5-5.1|N|||F|||20261208140000',
    'OBX|3|NM|3016-3^TSH^LN||2.0|uIU/mL|0.4-4.0|N|||F|||20261208140000',
    'NTE|1|L|Το TSH δεν ανήκει στη μονάδα → αποθηκεύεται χωρίς exam_code',
  ]
    .join('\r')
    .concat('\r');

  // Παράδειγμα με LOINC: το routing χρησιμοποιεί το 6ο component (LN).
  const astmLoinc = [
    'H|\\^&|||ANALYZER^1.0|||||||P|E1394-97|20261208140000',
    'P|1|P-UNIT-2|P-UNIT-2||ΔΗΜΗΤΡΙΟΥ^ΜΑΡΙΑ||19750322|F',
    'O|1|UNIT-S-2|UNIT-S-2||R||20261208140000|||||||F',
    'R|1|^^^2345-7^Glucose^LN|101|mg/dL|70^110|H||F||||20261208140000',
    'R|2|^^^2823-3^Potassium^LN|4.1|mmol/L|3.5^5.1|||F||||20261208140000',
    'R|3|^^^3016-3^TSH^LN|2.2|uIU/mL|0.4^4.0|||F||||20261208140000',
    'L|1|N',
  ]
    .join('\r')
    .concat('\r');

  const hl7OruAbnormal = [
    'MSH|^~\\&|ALINITY|LAB|ASTRA|MEDILAB|20261204123000||ORU^R01|SIM0002|P|2.5',
    'PID|1||P-4004||ΔΗΜΗΤΡΙΟΥ^ΜΑΡΙΑ||19750322|F',
    'OBR|1|ORD-4004|S-4004|PANEL||20261204123000',
    'OBX|1|NM|K^Potassium^L||6.1|mmol/L|3.5-5.1|HH|||F|||20261204123000',
    'NTE|1|L|Κρίσιμη τιμή - ελέγξτε άμεσα',
    'OBX|2|NM|CREA^Creatinine^L||1.4|mg/dL|0.6-1.2|H|||F|||20261204123000',
  ]
    .join('\r')
    .concat('\r');

  return [
    {
      id: 'astm-basic',
      label: 'ASTM — βασικά αποτελέσματα',
      protocol: 'ASTM',
      description: 'H/P/O + 2 αποτελέσματα (GLU, HGB)',
      payload: astmBasic,
    },
    {
      id: 'astm-loinc',
      label: 'ASTM — με LOINC (μονάδα)',
      protocol: 'ASTM',
      description: 'LOINC 2345-7/2823-3/3016-3 → routing σε εξετάσεις μονάδας',
      payload: astmLoinc,
    },
    {
      id: 'astm-long',
      label: 'ASTM — πολλά αποτελέσματα',
      protocol: 'ASTM',
      description: '12 αποτελέσματα (πολλαπλά frames)',
      payload: astmLong,
    },
    {
      id: 'hl7-oru',
      label: 'HL7 ORU^R01 — βασικό',
      protocol: 'HL7',
      description: 'PID/OBR + 2 OBX + NTE',
      payload: hl7Oru,
    },
    {
      id: 'hl7-loinc',
      label: 'HL7 ORU^R01 — με LOINC (μονάδα)',
      protocol: 'HL7',
      description: 'OBX-3.3=LN → LOINC routing (2345-7, 2823-3, εκτός μονάδας 3016-3)',
      payload: hl7Loinc,
    },
    {
      id: 'hl7-oru-critical',
      label: 'HL7 ORU^R01 — κρίσιμη τιμή',
      protocol: 'HL7',
      description: 'OBX με flag HH και σχόλιο',
      payload: hl7OruAbnormal,
    },
  ];
}

export class SimulatorEngine {
  private settings: SimulatorSettings;
  private server: NetServer | null = null;
  private socket: Socket | null = null;
  private sender: AstmSender | Hl7Sender | null = null;
  private timer: NodeJS.Timeout | null = null;
  private state: SimulatorState = 'idle';
  private peer: string | null = null;
  private sentCount = 0;
  private lastError: string | null = null;
  private sending = false;
  private logs: LogLine[] = [];
  private nextLogId = 1;
  private reservedPort: number | null = null;

  constructor(settings?: Partial<SimulatorSettings>) {
    this.settings = { ...defaultSettings(), ...(settings ?? {}) };
    this.log('info', 'Simulator έτοιμος. Πάτησε Start.');
  }

  getSettings(): SimulatorSettings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<SimulatorSettings>): SimulatorSettings {
    const previous = this.settings;
    const next = { ...this.settings, ...patch };
    if (next.mode && !['server', 'client'].includes(next.mode)) next.mode = 'server';
    if (!['ASTM', 'HL7'].includes(next.protocol)) next.protocol = 'ASTM';
    if (!Number.isFinite(next.port) || next.port < 1 || next.port > 65535) next.port = 5100;
    if (!Number.isFinite(next.repeat) || next.repeat < 1) next.repeat = 1;
    if (!Number.isFinite(next.intervalMs) || next.intervalMs < 0) next.intervalMs = 0;
    if (!Number.isFinite(next.delayMs) || next.delayMs < 0) next.delayMs = 0;
    if (!Number.isFinite(next.frameSize) || next.frameSize < 16) next.frameSize = 240;
    if (!Number.isFinite(next.ackTimeoutMs) || next.ackTimeoutMs < 500) next.ackTimeoutMs = 10000;
    if (typeof next.payloadText !== 'string') next.payloadText = '';
    if (typeof next.manualPayload !== 'boolean') next.manualPayload = false;
    if (typeof next.sendHandshake !== 'boolean') next.sendHandshake = true;

    const connectionChanged =
      next.protocol !== previous.protocol ||
      next.mode !== previous.mode ||
      next.host !== previous.host ||
      next.port !== previous.port;

    this.settings = next;
    if (connectionChanged && this.state !== 'idle') {
      this.log('warn', 'Άλλαξαν protocol/mode/host/port — η σύνδεση σταμάτησε. Πάτησε Start.');
      this.stop();
    }
    return this.getSettings();
  }

  getStatus(): SimulatorStatus {
    return {
      state: this.state,
      peer: this.peer,
      sentCount: this.sentCount,
      lastError: this.lastError,
      settings: this.getSettings(),
    };
  }

  getLogs(sinceId = 0): LogLine[] {
    return this.logs.filter((line) => line.id > sinceId);
  }

  /** Ξεχωριστά entries (σήματα/μηνύματα) για το block-style log του GUI. */
  getLogEntries(sinceId = 0): LogLine[] {
    return this.logs.filter((line) => line.id > sinceId && line.kind);
  }

  log(level: LogLevel, message: string, details: LogDetails = {}): void {
    this.logs.push({
      id: this.nextLogId++,
      time: new Date().toISOString(),
      level,
      message,
      ...details,
    });
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    logger.debug(`[simulator] ${message}`);
  }

  /** Η port του GUI δεν μπορεί να χρησιμοποιηθεί ως TCP port αναλυτή/LIS. */
  setReservedPort(port: number | null): void {
    this.reservedPort = port;
  }

  start(): void {
    this.stop();
    this.lastError = null;
    this.sentCount = 0;
    const { protocol, mode, host, port } = this.settings;

    const localHosts = ['127.0.0.1', 'localhost', '::1', '0.0.0.0'];
    if (this.reservedPort && port === this.reservedPort && localHosts.includes(host)) {
      this.fail(
        new Error(
          `Η port ${port} είναι η port του GUI, όχι TCP port αναλυτή/LIS. ` +
            'Σε client mode βάλε την port του astra (π.χ. 5310).',
        ),
      );
      return;
    }

    this.log('info', `Εκκίνηση ${protocol} ${mode} ${mode === 'server' ? `στην port ${port}` : `→ ${host}:${port}`}`);

    if (mode === 'server') {
      this.state = 'connecting';
      const server = createServer((socket) => this.attach(socket));
      this.server = server;
      server.on('error', (err) => this.fail(err));
      server.listen(port, '0.0.0.0', () => {
        this.state = 'listening';
        this.log('success', `Αναμονή σύνδεσης LIS στην port ${port}…`);
      });
      return;
    }

    this.state = 'connecting';
    const socket = connect({ host, port });
    socket.setNoDelay(true);
    socket.once('connect', () => this.attach(socket));
    socket.once('error', (err) => this.fail(err));
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.sender?.dispose();
    this.sender = null;
    if (this.socket && !this.socket.destroyed) this.socket.destroy();
    this.socket = null;
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.peer = null;
    if (this.state !== 'idle') this.log('info', 'Σταμάτησε.');
    this.state = 'idle';
  }

  async send(): Promise<{ ok: boolean; error?: string }> {
    if (this.sending) {
      this.log('warn', 'Υπάρχει ήδη αποστολή σε εξέλιξη.');
      return { ok: false, error: 'busy' };
    }
    if (!this.socket || !this.sender || this.state !== 'connected') {
      this.log('error', 'Δεν υπάρχει ενεργή σύνδεση. Πάτησε πρώτα Start.');
      return { ok: false, error: 'not connected' };
    }

    let payload: string;
    let summary: string;
    try {
      if (this.settings.manualPayload) {
        payload = normalizePayload(this.settings.payloadText);
        if (!payload.trim()) throw new Error('Το χειροκίνητο payload είναι κενό.');
        summary = `Χειροκίνητο ${this.settings.protocol} payload`;
      } else {
        const tests = parseTestLines(this.settings.testsText);
        if (tests.length === 0) throw new Error('Δεν έχουν οριστεί εξετάσεις.');
        if (!this.settings.sampleId.trim()) throw new Error('Λείπει sample id.');

        payload =
          this.settings.protocol === 'HL7'
            ? buildHl7ResultMessage({
                sampleId: this.settings.sampleId,
                patient: {
                  id: this.settings.patientId || undefined,
                  name: this.settings.patientName || undefined,
                },
                results: tests.map((test) => ({
                  testCode: test.testCode,
                  testName: test.testName,
                  value: test.value,
                  unit: test.unit,
                  refLow: test.refLow,
                  refHigh: test.refHigh,
                  abnormalFlag: test.abnormalFlag,
                })),
              })
            : buildAstmResultText({
                sampleId: this.settings.sampleId,
                patient: {
                  id: this.settings.patientId || undefined,
                  name: this.settings.patientName || undefined,
                },
                results: tests.map((test) => ({
                  testCode: test.testCode,
                  testName: test.testName,
                  value: test.value,
                  unit: test.unit,
                  refLow: test.refLow,
                  refHigh: test.refHigh,
                  abnormalFlag: test.abnormalFlag,
                  status: 'F',
                })),
              });
        summary = `${tests.length} εξετάσεις`;
      }
    } catch (err) {
      const message = (err as Error).message;
      this.log('error', message);
      return { ok: false, error: message };
    }

    this.sending = true;
    try {
      const sender = this.sender;
      const repeat = Math.max(1, this.settings.repeat);
      for (let i = 0; i < repeat; i++) {
        if (!this.socket || this.state !== 'connected') break;
        if (this.settings.protocol === 'HL7') {
          const ack = await (sender as Hl7Sender).send(payload);
          this.sentCount++;
          this.log('success', `${summary} στάλθηκε — ACK ${ack}`);
        } else {
          await (sender as AstmSender).send(payload, this.settings.sendHandshake);
          this.sentCount++;
          this.log('success', `${summary} στάλθηκε`);
        }

        if (i < repeat - 1) await new Promise((r) => setTimeout(r, this.settings.intervalMs));
      }
      return { ok: true };
    } catch (err) {
      const message = (err as Error).message;
      this.lastError = message;
      const hint = this.hintForError(message);
      this.log('error', `Αποστολή απέτυχε: ${message}${hint ? ` — ${hint}` : ''}`);
      return { ok: false, error: message };
    } finally {
      this.sending = false;
    }
  }

  /** Υπόδειξη όταν το timeout προέρχεται από λάθος protocol/port. */
  private hintForError(message: string): string | null {
    if (!/timeout/i.test(message)) return null;
    const protocol = this.settings.protocol;
    const other = protocol === 'HL7' ? 'ASTM' : 'HL7';
    return (
      `Το όργανο στο astra πρέπει να είναι ${protocol} στην port ${this.settings.port}. ` +
      `Αν συνδέθηκες σε ${other} listener, άλλαξε protocol ή port.`
    );
  }

  /** Τελευταία υπόδειξη για το CLI. */
  lastHint(): string | null {
    return this.lastError ? this.hintForError(this.lastError) : null;
  }

  private attach(socket: Socket): void {
    this.socket = socket;
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    this.peer = `${socket.remoteAddress ?? '?'}:${socket.remotePort ?? '?'}`;
    this.state = 'connected';
    this.log('success', `Συνδέθηκε με ${this.peer}`);

    this.sender = createSender(
      this.settings.protocol,
      socket,
      {
        checksum: this.settings.checksum,
        frameSize: this.settings.frameSize,
        ackTimeoutMs: this.settings.ackTimeoutMs,
      },
      {
        onOrder: (protocol, raw) => {
          const preview = raw.replace(/[\r\n]+/g, ' ').slice(0, 90);
          this.log('info', `⇐ Παραγγελία ${protocol}: ${preview}…`, {
            kind: 'order',
            direction: 'in',
            protocol,
            payload: raw,
          });
        },
        onSend: (protocol, raw) => {
          this.log('info', `⇒ Αποστολή ${protocol}`, {
            kind: 'send',
            direction: 'out',
            protocol,
            payload: raw,
          });
        },
        onSignal: (direction, protocol, signal) => {
          this.log('info', `${direction === 'in' ? '⇐' : '⇒'} ${signal}`, {
            kind: 'signal',
            direction,
            protocol,
            payload: signal,
          });
        },
        onError: (err) => this.log('warn', `Σφάλμα ανάγνωσης: ${err.message}`),
      },
    );

    socket.once('close', () => {
      if (this.socket !== socket) return;
      this.sender?.dispose();
      this.sender = null;
      this.socket = null;
      this.peer = null;
      if (this.settings.mode === 'server' && this.state !== 'idle') {
        this.state = 'listening';
        this.log('warn', 'Ο LIS αποσυνδέθηκε. Αναμονή νέας σύνδεσης…');
      } else if (this.state !== 'idle') {
        this.state = 'disconnected';
        this.log('warn', 'Η σύνδεση έκλεισε.');
      }
    });

    if (this.settings.autoSend) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.send();
      }, this.settings.delayMs);
      this.timer.unref();
    }
  }

  private fail(err: Error): void {
    this.lastError = err.message;
    this.state = 'error';
    this.log('error', err.message);
  }

  waitForConnected(timeoutMs = 10_000): Promise<void> {
    if (this.state === 'connected') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (this.state === 'connected') {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          reject(new Error('Δεν πραγματοποιήθηκε σύνδεση εγκαίρως.'));
        }
      }, 100);
      timer.unref();
    });
  }
}

// ── GUI ──────────────────────────────────────────────────────────────────

export function simulatorHtml(): string {
  return `<!doctype html>
<html lang="el">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ASTRA Analyzer Simulator</title>
<style>
  :root { --bg:#0b1220; --card:#121b2e; --card2:#0f1728; --line:#24314b; --text:#e6edf7; --muted:#8ea0bd; --accent:#3b82f6; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:"Segoe UI",system-ui,sans-serif; background:var(--bg); color:var(--text); }
  header { display:flex; align-items:center; gap:14px; padding:18px 24px; border-bottom:1px solid var(--line); background:linear-gradient(90deg,#0f1a2e,#0b1220); }
  header h1 { font-size:20px; margin:0; letter-spacing:.5px; }
  header h1 span { color:var(--muted); font-weight:400; font-size:14px; margin-left:8px; }
  #badge { margin-left:auto; padding:6px 14px; border-radius:999px; font-size:13px; font-weight:600; background:#1e293b; color:var(--muted); }
  #badge.connected, #badge.listening { background:rgba(34,197,94,.15); color:var(--ok); }
  #badge.connecting { background:rgba(245,158,11,.15); color:var(--warn); }
  #badge.error, #badge.disconnected { background:rgba(239,68,68,.15); color:var(--err); }
  main { display:grid; grid-template-columns: minmax(320px, 1.15fr) minmax(300px, .85fr); gap:18px; padding:18px 24px 32px; max-width:1500px; margin:0 auto; }
  @media (max-width: 980px) { main { grid-template-columns: 1fr; } }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:18px; }
  .card h2 { font-size:13px; text-transform:uppercase; letter-spacing:1.2px; color:var(--muted); margin:0 0 12px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin-bottom:14px; }
  label { display:flex; flex-direction:column; gap:6px; font-size:13px; color:var(--muted); }
  input, select, textarea { background:var(--card2); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:9px 10px; font:inherit; font-size:14px; }
  input:focus, select:focus, textarea:focus { outline:2px solid rgba(59,130,246,.45); border-color:var(--accent); }
  textarea { resize:vertical; font-family:Consolas,monospace; font-size:13px; }
  .check { flex-direction:row; align-items:center; gap:9px; color:var(--text); margin:6px 0; }
  .actions { display:flex; gap:10px; margin-top:16px; flex-wrap:wrap; }
  button { border:1px solid var(--line); background:#1b2740; color:var(--text); padding:10px 18px; border-radius:9px; font:inherit; font-weight:600; cursor:pointer; }
  button:hover:not(:disabled) { border-color:var(--accent); }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button.danger { background:#3a1720; border-color:#5b2330; color:#fca5a5; }
  button:disabled { opacity:.5; cursor:not-allowed; }
  dl { display:grid; grid-template-columns:auto 1fr; gap:8px 16px; font-size:14px; margin:0 0 16px; }
  dt { color:var(--muted); }
  dd { margin:0; font-family:Consolas,monospace; word-break:break-all; }
  .log-list { height:360px; overflow:auto; background:var(--card2); border:1px solid var(--line); border-radius:10px; padding:10px; }
  .log-line { font-family:Consolas,monospace; font-size:12.5px; line-height:1.55; white-space:pre-wrap; }
  .log-block { margin-bottom:8px; border:1px solid var(--line); border-radius:10px; padding:8px 10px; background:rgba(255,255,255,.02); }
  .log-block.signal { border-style:dashed; border-color:#4a3a17; background:rgba(245,158,11,.07); }
  .log-block.send { border-color:#1f3a5c; background:rgba(59,130,246,.07); }
  .log-block.order { border-color:#1c4532; background:rgba(34,197,94,.06); }
  .log-block.message { border-color:#2a3752; }
  .log-block-head { display:flex; align-items:center; gap:8px; margin-bottom:4px; }
  .log-block-badge { font-size:10px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; padding:2px 6px; border-radius:5px; background:#1e293b; color:#9fb3d1; }
  .log-block.signal .log-block-badge { background:#3a2f14; color:#fbbf24; }
  .log-block.send .log-block-badge { background:#12304f; color:#7dd3fc; }
  .log-block.order .log-block-badge { background:#12351f; color:#86efac; }
  .log-block-dir { font-size:10px; font-weight:700; padding:2px 6px; border-radius:5px; }
  .dir-in { background:rgba(34,197,94,.15); color:#86efac; }
  .dir-out { background:rgba(59,130,246,.15); color:#93c5fd; }
  .log-block-time { margin-left:auto; font-family:Consolas,monospace; font-size:10.5px; color:var(--muted); }
  .log-block-signal { font-family:Consolas,monospace; font-size:12px; color:#fde68a; }
  .log-block pre { margin:6px 0 0; max-height:180px; overflow:auto; white-space:pre-wrap; word-break:break-word; font-family:Consolas,monospace; font-size:11.5px; line-height:1.5; color:#c9d6ea; }
  .log-info { color:#9fb3d1; } .log-success { color:var(--ok); } .log-warn { color:var(--warn); } .log-error { color:var(--err); }
  .row { display:flex; gap:10px; }
  .hint { color:var(--muted); font-size:12px; margin:6px 0 12px; }
  .field-head { display:flex; align-items:center; justify-content:space-between; gap:10px; margin:10px 0 8px; }
  .mini-btn { border:1px solid var(--line); background:#1b2740; color:var(--text); padding:7px 12px; border-radius:8px; font:inherit; font-size:12px; font-weight:600; cursor:pointer; }
  .mini-btn:hover { border-color:var(--accent); }
  textarea#payloadText { min-height:220px; background:#0b1220; color:#c9d6ea; }
  input:disabled, textarea:disabled, select:disabled { opacity:.45; cursor:not-allowed; }
  .offline-banner { display:flex; align-items:center; gap:10px; margin:14px 24px 0; padding:11px 16px; border-radius:10px; background:rgba(239,68,68,.12); border:1px solid #5b2330; color:#fca5a5; font-size:13.5px; }
  .offline-banner code { color:#fff; background:#2a1720; padding:2px 7px; border-radius:5px; }
  .offline-banner[hidden] { display:none; }
</style>
</head>
<body>
<header>
  <h1>ASTRA <span>Analyzer Simulator</span></h1>
  <div id="badge">idle</div>
</header>
<div id="offline" class="offline-banner" hidden>
  <span>⚠ Ο server του simulator δεν τρέχει. Ξεκίνα τον με</span>
  <code>npm run simulator:gui</code>
  <span>— η σελίδα θα επανασυνδεθεί αυτόματα.</span>
</div>
<main>
  <section class="card">
    <h2>Σύνδεση</h2>
    <div class="grid">
      <label>Πρωτόκολλο
        <select id="protocol">
          <option value="ASTM">ASTM E1394</option>
          <option value="HL7">HL7 v2 / MLLP</option>
        </select>
      </label>
      <label>Mode
        <select id="mode">
          <option value="server">Server (αναμονή LIS)</option>
          <option value="client">Client (σύνδεση σε LIS)</option>
        </select>
      </label>
      <label>Host (client mode)<input id="host" /></label>
      <label>Port<input id="port" type="number" min="1" max="65535" /></label>
    </div>
    <p class="hint">Σε <b>client mode</b> βάλε την <b>TCP port του astra/LIS</b> (π.χ. 5310) — <b>όχι</b> τη port του GUI (3400).</p>

    <h2>Δεδομένα αποτελεσμάτων</h2>
    <div class="grid">
      <label>Sample ID<input id="sampleId" /></label>
      <label>Patient ID<input id="patientId" /></label>
      <label>Patient Name<input id="patientName" /></label>
    </div>
    <label>Εξετάσεις — μία ανά γραμμή
      <textarea id="testsText" rows="5" spellcheck="false"></textarea>
    </label>
    <p class="hint">Μορφή: <code>CODE=VALUE:UNIT:LOW,HIGH[:FLAG]</code> · π.χ. <code>GLU=95:mg/dL:70,110</code></p>

    <div class="field-head">
      <label class="check" style="margin:0"><input type="checkbox" id="manualPayload" /> Χειροκίνητο payload</label>
      <select id="presetSelect" class="mini-btn" style="max-width:320px">
        <option value="">Φόρτωση έτοιμου παραδείγματος…</option>
      </select>
    </div>
    <label>Payload προς αποστολή
      <textarea id="payloadText" rows="12" spellcheck="false" placeholder="Εδώ μπορείς να γράψεις/επικολλήσεις ολόκληρο ASTM block (H/P/O/R/L) ή HL7 μήνυμα (MSH/PID/OBR/OBX)."></textarea>
    </label>
    <p class="hint">Το payload στέλνεται αυτούσιο (LF → CR αυτόματα). Τα σήματα <code>ENQ/ACK/FRAME/EOT</code> ελέγχονται από το handshake.</p>
    <label class="check"><input type="checkbox" id="sendHandshake" /> Αποστολή με handshake (ENQ/ACK/EOT) — ASTM</label>

    <div class="grid">
      <label>Repeat<input id="repeat" type="number" min="1" /></label>
      <label>Interval (ms)<input id="intervalMs" type="number" min="0" /></label>
      <label>Delay (ms)<input id="delayMs" type="number" min="0" /></label>
      <label>ASTM frame size<input id="frameSize" type="number" min="16" /></label>
      <label>ACK timeout (ms)<input id="ackTimeoutMs" type="number" min="500" /></label>
    </div>
    <label class="check"><input type="checkbox" id="checksum" /> ASTM checksum</label>
    <label class="check"><input type="checkbox" id="autoSend" /> Αυτόματη αποστολή μόλις συνδεθεί το LIS</label>

    <div class="actions">
      <button id="btnStart" class="primary">Start</button>
      <button id="btnSend">Send results</button>
      <button id="btnStop" class="danger">Stop</button>
    </div>
  </section>

  <section class="card">
    <h2>Κατάσταση</h2>
    <dl>
      <dt>State</dt><dd id="stState">idle</dd>
      <dt>Peer</dt><dd id="stPeer">—</dd>
      <dt>Sent</dt><dd id="stSent">0</dd>
      <dt>Last error</dt><dd id="stError">—</dd>
    </dl>
    <h2>Live log</h2>
    <div id="log" class="log-list"></div>
  </section>
</main>
<script type="application/json" id="presets-data">${JSON.stringify(payloadPresets())}</script>
<script>
(function () {
  const $ = (id) => document.getElementById(id);
  const FIELDS = ['protocol','mode','host','port','sampleId','patientId','patientName','testsText','payloadText','repeat','intervalMs','delayMs','frameSize','ackTimeoutMs'];
  let lastLogId = 0;
  let busy = false;
  let wired = false;
  let collapsed = false;

  function readForm() {
    const out = {};
    for (const f of FIELDS) out[f] = $(f).value;
    out.port = Number(out.port);
    out.repeat = Number(out.repeat);
    out.intervalMs = Number(out.intervalMs);
    out.delayMs = Number(out.delayMs);
    out.frameSize = Number(out.frameSize);
    out.ackTimeoutMs = Number(out.ackTimeoutMs);
    out.checksum = $('checksum').checked;
    out.autoSend = $('autoSend').checked;
    out.manualPayload = $('manualPayload').checked;
    out.sendHandshake = $('sendHandshake').checked;
    return out;
  }

  function updateManualState() {
    const manual = $('manualPayload').checked;
    ['sampleId', 'patientId', 'patientName', 'testsText'].forEach((id) => {
      $(id).disabled = manual;
    });
    $('payloadText').disabled = !manual;
    $('sendHandshake').disabled = $('protocol').value === 'HL7';
  }

  function writeForm(s) {
    for (const f of FIELDS) if (s[f] !== undefined) $(f).value = s[f];
    $('checksum').checked = !!s.checksum;
    $('autoSend').checked = !!s.autoSend;
    $('manualPayload').checked = !!s.manualPayload;
    $('sendHandshake').checked = s.sendHandshake !== false;
    updateManualState();
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  async function api(path, options) {
    const res = await fetch('/api/sim/' + path, Object.assign({ headers: { 'content-type': 'application/json' } }, options || {}));
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.status === 204 ? null : res.json();
  }

  async function syncConfig() {
    try {
      writeForm(await api('config', { method: 'POST', body: JSON.stringify(readForm()) }));
      return true;
    } catch {
      // Ο server είναι offline — το banner και το polling αναλαμβάνουν.
      return false;
    }
  }

  const KIND_LABELS = { signal: 'Σήμα', send: 'Αποστολή', order: 'Παραγγελία', message: 'Μήνυμα' };

  function timeOf(value) {
    return new Date(value).toLocaleTimeString('el-GR');
  }

  function appendLine(line) {
    const el = document.createElement('div');
    el.className = 'log-line log-' + line.level;
    el.textContent = timeOf(line.time) + '  ' + line.message;
    $('log').appendChild(el);
  }

  function appendEntry(entry) {
    const box = document.createElement('div');
    box.className = 'log-block ' + entry.kind;

    const head = document.createElement('div');
    head.className = 'log-block-head';

    const badge = document.createElement('span');
    badge.className = 'log-block-badge';
    badge.textContent = KIND_LABELS[entry.kind] || entry.kind;
    head.appendChild(badge);

    if (entry.direction) {
      const dir = document.createElement('span');
      dir.className = 'log-block-dir ' + (entry.direction === 'in' ? 'dir-in' : 'dir-out');
      dir.textContent = entry.direction === 'in' ? 'IN' : 'OUT';
      head.appendChild(dir);
    }

    const time = document.createElement('span');
    time.className = 'log-block-time';
    time.textContent = timeOf(entry.time);
    head.appendChild(time);
    box.appendChild(head);

    if (entry.kind === 'signal') {
      const signal = document.createElement('div');
      signal.className = 'log-block-signal';
      signal.textContent = entry.payload || entry.message;
      box.appendChild(signal);
    } else {
      const pre = document.createElement('pre');
      pre.textContent = (entry.payload || entry.message).replace(/\\r\\n?/g, '\\n');
      box.appendChild(pre);
    }

    $('log').appendChild(box);
  }

  function append(line) {
    if (line.id > 0 && line.id <= lastLogId) return;
    if (line.id > 0) lastLogId = line.id;
    if (line.kind) appendEntry(line);
    else appendLine(line);
    $('log').scrollTop = $('log').scrollHeight;
  }

  async function refresh() {
    try {
      const [status, logs] = await Promise.all([api('status'), api('log?since=' + lastLogId)]);
      $('offline').hidden = true;
      const badge = $('badge');
      badge.textContent = status.state;
      badge.className = status.state;
      $('stState').textContent = status.state;
      $('stPeer').textContent = status.peer || '—';
      $('stSent').textContent = status.sentCount;
      $('stError').textContent = status.lastError || '—';

      if (collapsed) {
        // Ο server επανήλθε με νέα (μικρότερα) ids — καθαρίζουμε την παλιά προβολή.
        $('log').textContent = '';
        lastLogId = 0;
        collapsed = false;
      }
      const merged = new Map();
      (logs.lines || []).forEach((line) => merged.set(line.id, line));
      (logs.entries || []).forEach((line) => merged.set(line.id, line));
      [...merged.values()].sort((a, b) => a.id - b.id).forEach(append);
    } catch {
      $('offline').hidden = false;
      $('badge').textContent = 'offline';
      $('badge').className = 'error';
      $('stState').textContent = 'offline';
      $('stPeer').textContent = '—';
      $('stSent').textContent = '—';
      $('stError').textContent = '—';
      if (!collapsed && $('log').textContent) {
        append({ id: ++lastLogId, level: 'warn', message: 'Ο server του simulator δεν είναι διαθέσιμος.', time: new Date().toISOString() });
      }
      collapsed = true;
    }
  }

  async function action(name) {
    if (busy) return;
    busy = true;
    try {
      if (!(await syncConfig())) return;
      if (name === 'send') await api('send', { method: 'POST' });
      else await api(name, { method: 'POST' });
      await refresh();
    } catch {
      // Το αποτέλεσμα/σφάλμα καταγράφεται από τον server και εμφανίζεται στο log.
      await refresh();
    } finally {
      busy = false;
    }
  }

  function setupPresets() {
    const dataEl = $('presets-data');
    if (!dataEl) return;
    let presets = [];
    try {
      presets = JSON.parse(dataEl.textContent || '[]');
    } catch {
      return;
    }
    const select = $('presetSelect');
    presets.forEach((preset) => {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.protocol + ' · ' + preset.label;
      option.title = preset.description || '';
      select.appendChild(option);
    });
    select.addEventListener('change', () => {
      const preset = presets.find((item) => item.id === select.value);
      select.value = '';
      if (!preset) return;
      $('payloadText').value = preset.payload;
      $('manualPayload').checked = true;
      $('protocol').value = preset.protocol;
      updateManualState();
      void syncConfig();
    });
  }

  async function init() {
    try {
      const status = await api('status');
      writeForm(status.settings);
      if (!wired) {
        wired = true;
        setupPresets();
        document.querySelectorAll('input,select,textarea').forEach((el) => el.addEventListener('change', syncConfig));
        $('manualPayload').addEventListener('change', updateManualState);
        $('protocol').addEventListener('change', updateManualState);
        $('btnStart').addEventListener('click', () => action('start'));
        $('btnSend').addEventListener('click', () => action('send'));
        $('btnStop').addEventListener('click', () => action('stop'));
      }
      await refresh();
    } catch {
      $('offline').hidden = false;
      $('badge').textContent = 'offline';
      $('badge').className = 'error';
      setTimeout(init, 2000);
    }
  }

  setInterval(refresh, 1000);
  init();
})();
</script>
</body>
</html>`;
}

export interface SimulatorGui {
  server: HttpServer;
  engine: SimulatorEngine;
  close: () => Promise<void>;
}

export async function startSimulatorGui(
  settings: Partial<SimulatorSettings>,
  port: number,
): Promise<SimulatorGui> {
  const engine = new SimulatorEngine(settings);
  engine.setReservedPort(port);
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/', (_req, res) => {
    res.type('html').send(simulatorHtml());
  });

  app.get('/api/sim/status', (_req, res) => {
    res.json(engine.getStatus());
  });

  app.post('/api/sim/config', (req, res) => {
    res.json(engine.updateSettings(req.body ?? {}));
  });

  app.post('/api/sim/start', (_req, res) => {
    engine.start();
    res.json(engine.getStatus());
  });

  app.post('/api/sim/stop', (_req, res) => {
    engine.stop();
    res.json(engine.getStatus());
  });

  app.post('/api/sim/send', async (_req, res) => {
    const result = await engine.send();
    res.status(result.ok ? 200 : 409).json({ ...result, status: engine.getStatus() });
  });

  app.get('/api/sim/log', (req, res) => {
    const since = Number.parseInt(String(req.query.since ?? '0'), 10) || 0;
    res.json({ lines: engine.getLogs(since), entries: engine.getLogEntries(since) });
  });

  const server = await new Promise<HttpServer>((resolve, reject) => {
    const srv = app.listen(port, () => resolve(srv));
    srv.once('error', reject);
  });

  return {
    server,
    engine,
    close: async () => {
      engine.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
