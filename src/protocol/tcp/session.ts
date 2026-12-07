import { EventEmitter } from 'events';
import type { Socket } from 'net';
import type { InboundResultMessage, InstrumentConfig, MessageLogEntry, OrderRequest } from '../../domain/types';
import { logger } from '../../logger';

export interface SendResult {
  controlId: string;
  messageType: string;
}

export interface SessionResultEvents {
  results: [InboundResultMessage];
  log: [MessageLogEntry];
  error: [Error];
  close: [];
}

export interface AnalyzerSession {
  readonly instrumentId: string;
  readonly connected: boolean;
  sendOrder(order: OrderRequest): Promise<SendResult>;
  close(): void;
  on<K extends keyof SessionResultEvents>(event: K, listener: (...args: SessionResultEvents[K]) => void): this;
  once<K extends keyof SessionResultEvents>(event: K, listener: (...args: SessionResultEvents[K]) => void): this;
  off<K extends keyof SessionResultEvents>(event: K, listener: (...args: SessionResultEvents[K]) => void): this;
}

export class Deferred<T> {
  readonly promise: Promise<T>;
  private resolveFn!: (value: T) => void;
  private rejectFn!: (reason?: unknown) => void;
  settled = false;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolveFn = resolve;
      this.rejectFn = reject;
    });
    // Αποφυγή unhandled rejection όταν το timeout "κερδίσει" το race.
    this.promise.catch(() => undefined);
  }

  resolve(value: T): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveFn(value);
  }

  reject(reason?: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.rejectFn(reason);
  }
}

/** Απλό async mutex για σειριοποίηση αποστολών στο ίδιο socket. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export abstract class BaseSession extends EventEmitter implements AnalyzerSession {
  protected buffer: Buffer = Buffer.alloc(0);
  protected closed = false;
  protected readonly mutex = new Mutex();

  constructor(
    readonly socket: Socket,
    readonly instrument: InstrumentConfig,
  ) {
    super();
    // Αποφυγή crash όταν κάποιος consumer δεν έχει προσαρτήσει listener σφάλματος.
    this.on('error', (err: Error) => logger.warn(`[session ${this.instrument.code}] ${err.message}`));
    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.on('close', () => {
      this.closed = true;
      this.emit('close');
    });
  }

  get instrumentId(): string {
    return this.instrument.id;
  }

  get connected(): boolean {
    return !this.closed && !this.socket.destroyed && this.socket.writable;
  }

  close(): void {
    this.closed = true;
    if (!this.socket.destroyed) this.socket.destroy();
  }

  protected abstract onData(chunk: Buffer): void;

  abstract sendOrder(order: OrderRequest): Promise<SendResult>;

  protected write(data: Buffer): void {
    if (!this.connected) throw new Error(`Η σύνδεση με τον αναλυτή ${this.instrument.code} είναι κλειστή`);
    this.socket.write(data);
  }

  protected emitResults(message: InboundResultMessage): void {
    this.emit('results', message);
  }

  protected emitLog(entry: MessageLogEntry): void {
    this.emit('log', entry);
  }

  protected timeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}: timeout ${ms}ms`)), ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }
}
