import { createServer, connect, Server, Socket } from 'net';
import type { InstrumentConfig, OrderRequest } from '../domain/types';
import { createSession } from '../instruments/factory';
import type { AnalyzerSession, SendResult } from '../protocol/tcp/session';
import { makeAllowListChecker } from '../protocol/tcp/ip-allow-list';
import type { IngestService } from '../services/ingest.service';
import type { BarcodeQueryService } from '../services/barcode-query.service';
import type { BarcodeQueryExam } from '../domain/types';
type BarcodeQueryExamItem = BarcodeQueryExam;
import { env } from '../config/env';
import { logger, truncate } from '../logger';

export type LinkState = 'stopped' | 'listening' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface RuntimeStatus {
  instrumentId: string;
  code: string;
  mode: InstrumentConfig['mode'];
  protocol: InstrumentConfig['protocol'];
  host: string | null;
  port: number;
  state: LinkState;
  peer: string | null;
  lastError: string | null;
  since: string;
}

/** Διαχειρίζεται τη TCP σύνδεση ενός αναλυτή (server ή client mode). */
export class InstrumentRuntime {
  private server: Server | null = null;
  private session: AnalyzerSession | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private state: LinkState = 'stopped';
  private peer: string | null = null;
  private lastError: string | null = null;
  private since = new Date().toISOString();
  private readonly allowed = makeAllowListChecker(env.allowedIps);

  /** Per-instrument allow-list· αν είναι κενή, ισχύει το global `ASTRA_ALLOWED_IPS`. */
  private allowsRemote(address: string | undefined): boolean {
    const perInstrument = this.instrument.allowedIps ?? [];
    if (perInstrument.length > 0) {
      return makeAllowListChecker(perInstrument.join(',')).allows(address);
    }
    return this.allowed.allows(address);
  }

  constructor(
    readonly instrument: InstrumentConfig,
    private readonly ingest: IngestService,
    private readonly queryService?: BarcodeQueryService,
  ) {}

  status(): RuntimeStatus {
    return {
      instrumentId: this.instrument.id,
      code: this.instrument.code,
      mode: this.instrument.mode,
      protocol: this.instrument.protocol,
      host: this.instrument.host,
      port: this.instrument.port,
      state: this.state,
      peer: this.peer,
      lastError: this.lastError,
      since: this.since,
    };
  }

  start(): void {
    if (!this.instrument.enabled) {
      this.setState('stopped');
      return;
    }
    this.stopped = false;
    if (this.instrument.mode === 'server') this.startServer();
    else this.startClient();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.session?.close();
    this.session = null;
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.peer = null;
    this.setState('stopped');
  }

  async sendOrder(order: OrderRequest): Promise<SendResult> {
    const session = this.session;
    if (!session || !session.connected) {
      throw new Error(
        `Ο αναλυτής ${this.instrument.code} δεν είναι συνδεδεμένος (state: ${this.state})`,
      );
    }
    return session.sendOrder(order);
  }

  private startServer(): void {
    const bindHost = this.instrument.host || '0.0.0.0';
    const server = createServer((socket) => this.acceptSocket(socket));
    this.server = server;

    server.on('error', (err) => {
      this.lastError = err.message;
      this.setState('error');
      logger.error(`[${this.instrument.code}] listener error: ${err.message}`);
    });

    server.listen(this.instrument.port, bindHost, () => {
      this.setState('listening');
      logger.info(
        `[${this.instrument.code}] ASTM/HL7 TCP listener στο ${bindHost}:${this.instrument.port}`,
      );
    });
  }

  private acceptSocket(socket: Socket): void {
    const remote = socket.remoteAddress ?? '';
    if (!this.allowsRemote(remote)) {
      logger.warn(
        `[${this.instrument.code}] απόρριψη σύνδεσης από ${remote} (εκτός allow-list)`,
      );
      this.ingest
        .log({
          instrumentId: this.instrument.id,
          direction: 'in',
          protocol: this.instrument.protocol,
          mode: this.instrument.mode,
          messageType: 'CONNECTION',
          controlId: null,
          status: 'error',
          error: 'IP not allowed',
          payload: `rejected connection from ${remote}`,
        })
        .catch(() => undefined);
      socket.destroy();
      return;
    }

    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    this.peer = `${socket.remoteAddress ?? '?'}:${socket.remotePort ?? '?'}`;
    logger.info(`[${this.instrument.code}] σύνδεση από ${this.peer}`);

    // Ένας ενεργός αναλυτής ανά όργανο — τερματισμός παλιάς σύνδεσης.
    if (this.session) this.session.close();

    const session = createSession(socket, this.instrument, this.sessionHooks());
    this.attach(session);
    this.setState('connected');
  }

  private startClient(): void {
    const { host, port } = this.instrument;
    if (!host) {
      this.lastError = 'Λείπει το host για client mode';
      this.setState('error');
      return;
    }

    this.setState('connecting');
    const socket = connect({ host, port });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);

    let attached = false;
    const onClose = () => {
      if (attached) return;
      this.scheduleReconnect();
    };
    const onError = (err: Error) => {
      this.lastError = err.message;
      this.setState('error');
      logger.warn(`[${this.instrument.code}] connect error: ${err.message}`);
    };

    socket.once('connect', () => {
      attached = true;
      socket.off('error', onError);
      this.peer = `${socket.remoteAddress ?? host}:${socket.remotePort ?? port}`;
      logger.info(`[${this.instrument.code}] συνδέθηκε στο ${this.peer}`);
      const session = createSession(socket, this.instrument, this.sessionHooks());
      this.attach(session);
      this.setState('connected');
    });

    socket.once('error', onError);

    socket.once('close', onClose);
  }

  private attach(session: AnalyzerSession): void {
    this.session = session;    session.on('results', (message) => {
      this.ingest.handleResults(this.instrument, message).catch((err) => {
        logger.error(`[${this.instrument.code}] αποτυχία αποθήκευσης αποτελεσμάτων`, err);
      });
    });

    session.on('log', (entry) => {
      this.ingest.log(entry).catch(() => undefined);
      if (entry.messageType === 'CONTROL') {
        logger.debug(`[${this.instrument.code}] ${entry.direction === 'in' ? '⇐' : '⇒'} ${entry.payload}`);
        return;
      }
      if (entry.direction === 'in') {
        logger.debug(`[${this.instrument.code}] ⇐ ${truncate(entry.payload, 160)}`);
      } else {
        logger.debug(`[${this.instrument.code}] ⇒ ${truncate(entry.payload, 160)}`);
      }
    });

    session.on('error', (err) => {
      this.lastError = err.message;
      logger.warn(`[${this.instrument.code}] session error: ${err.message}`);
    });

    session.on('close', () => {
      if (this.session === session) this.session = null;
      this.peer = null;
      if (this.stopped) return;
      if (this.instrument.mode === 'server') {
        this.setState('listening');
      } else {
        this.setState('disconnected');
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.max(1_000, this.instrument.options.reconnectMs);
    logger.info(`[${this.instrument.code}] επανασύνδεση σε ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.startClient();
    }, delay);
    this.reconnectTimer.unref();
  }

  /** Hooks για host query (Q record) — απαντά με τις εξετάσεις του barcode. */
  private sessionHooks() {
    return {
      onQuery: async (barcode: string) => {
        if (!this.queryService) return null;
        const result = await this.queryService.resolve(this.instrument, barcode);
        if (!result) return null;
        return {
          sampleId: result.barcode,
          patient: result.patient,
          tests: result.exams.map((exam: BarcodeQueryExamItem) => ({
            code: exam.analyzerCode ?? exam.loincCode ?? exam.examId,
            name: exam.examName,
            unit: exam.unit ?? undefined,
            refLow: exam.refLow ?? undefined,
            refHigh: exam.refHigh ?? undefined,
          })),
        };
      },
    };
  }

  private setState(state: LinkState): void {
    if (this.state !== state) {
      this.state = state;
      this.since = new Date().toISOString();
    }
  }
}
