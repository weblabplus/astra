import type { Socket } from 'net';
import { ASTM, ackByte, buildAstmFrames, eotByte, enqByte, nakByte, readAstmFrame } from '../astm/astm-codec';
import { buildHl7Ack, hl7Field, parseHl7Message, readMllpFrame, wrapMllp } from '../hl7/hl7-codec';
import { Deferred } from './session';

export interface SenderOptions {
  checksum: boolean;
  frameSize: number;
  ackTimeoutMs: number;
}

export interface SenderHooks {
  /** Κλήση όταν φτάνει εισερχόμενη παραγγελία (analyzer role). */
  onOrder?: (protocol: 'ASTM' | 'HL7', raw: string) => void;
  /** Κλήση για κάθε σήμα ελέγχου (ENQ/ACK/NAK/EOT/FRAME). */
  onSignal?: (direction: 'in' | 'out', protocol: 'ASTM' | 'HL7', signal: string) => void;
  /** Κλήση όταν στέλνεται πλήρες μήνυμα (αποστολή). */
  onSend?: (protocol: 'ASTM' | 'HL7', raw: string) => void;
  onError?: (err: Error) => void;
}

function timeoutRejection<T>(ms: number, label: string): Promise<T> {
  return new Promise<T>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timeout ${ms}ms`)), ms);
    timer.unref();
  });
}

export class AstmSender {
  private buffer: Buffer = Buffer.alloc(0);
  private waiter: Deferred<number> | null = null;
  private receiving = false;
  private orderText = '';

  constructor(
    private readonly socket: Socket,
    private readonly options: SenderOptions,
    private readonly hooks: SenderHooks = {},
  ) {
    socket.on('data', this.onData);
  }

  dispose(): void {
    this.socket.off('data', this.onData);
    this.waiter = null;
  }

  private onData = (chunk: Buffer): void => {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      this.drain();
    } catch (err) {
      this.hooks.onError?.(err as Error);
    }
  };

  private drain(): void {
    while (this.buffer.length > 0) {
      const byte = this.buffer[0];

      if (byte === ASTM.ENQ) {
        this.buffer = this.buffer.subarray(1);
        this.receiving = true;
        this.orderText = '';
        this.hooks.onSignal?.('in', 'ASTM', 'ENQ');
        this.socket.write(ackByte(0));
        this.hooks.onSignal?.('out', 'ASTM', 'ACK 0');
        continue;
      }

      if (byte === ASTM.EOT) {
        this.buffer = this.buffer.subarray(1);
        this.hooks.onSignal?.('in', 'ASTM', 'EOT');
        this.socket.write(ackByte(0));
        this.hooks.onSignal?.('out', 'ASTM', 'ACK 0');
        if (this.receiving && this.orderText.trim()) {
          const raw = this.orderText;
          this.orderText = '';
          this.receiving = false;
          this.hooks.onOrder?.('ASTM', raw);
        }
        continue;
      }

      if (byte === ASTM.STX) {
        const parsed = readAstmFrame(this.buffer, this.options.checksum);
        if (!parsed) return;
        this.buffer = this.buffer.subarray(parsed.bytesConsumed);
        this.hooks.onSignal?.(
          'in',
          'ASTM',
          `FRAME ${parsed.frame.frameNumber} · ${parsed.frame.text.length} chars` +
            (parsed.frame.checksum ? ` · checksum ${parsed.frame.checksum}` : ''),
        );
        if (!parsed.frame.checksumValid) {
          this.socket.write(nakByte(parsed.frame.frameNumber));
          this.hooks.onSignal?.('out', 'ASTM', `NAK ${parsed.frame.frameNumber}`);
          continue;
        }
        this.receiving = true;
        this.orderText += parsed.frame.text;
        this.socket.write(ackByte(parsed.frame.frameNumber));
        this.hooks.onSignal?.('out', 'ASTM', `ACK ${parsed.frame.frameNumber}`);
        continue;
      }

      if (byte === ASTM.ACK || byte === ASTM.NAK) {
        const hasFrameNumber =
          this.buffer.length >= 2 && this.buffer[1] >= 0x30 && this.buffer[1] <= 0x37;
        const frameNumber = hasFrameNumber ? this.buffer[1] - 0x30 : null;
        const code = byte === ASTM.ACK ? 'ACK' : 'NAK';
        this.hooks.onSignal?.('in', 'ASTM', `${code}${frameNumber !== null ? ` ${frameNumber}` : ''}`);
        this.buffer = this.buffer.subarray(hasFrameNumber ? 2 : 1);
        const waiter = this.waiter;
        this.waiter = null;
        waiter?.resolve(byte);
        continue;
      }

      this.buffer = this.buffer.subarray(1);
    }
  }

  private waitForControl(timeoutMs: number, label: string): Promise<number> {
    if (this.waiter) return Promise.reject(new Error('Υπάρχει ήδη εκκρεμής ASTM αποστολή'));
    const deferred = new Deferred<number>();
    this.waiter = deferred;
    return Promise.race([deferred.promise, timeoutRejection<number>(timeoutMs, label)]).finally(() => {
      if (this.waiter === deferred) this.waiter = null;
    });
  }

  async send(text: string, handshake = true): Promise<void> {
    this.hooks.onSend?.('ASTM', text);

    if (handshake) {
      this.socket.write(enqByte());
      this.hooks.onSignal?.('out', 'ASTM', 'ENQ');
      const enqAck = await this.waitForControl(this.options.ackTimeoutMs, 'ASTM ENQ');
      if (enqAck === ASTM.NAK) throw new Error('Το LIS απέρριψε το ENQ (NAK)');
    }

    const frames = buildAstmFrames(text, {
      checksum: this.options.checksum,
      frameSize: this.options.frameSize,
    });

    for (const frame of frames) {
      const frameNumber = frame[1] - 0x30;
      this.socket.write(frame);
      this.hooks.onSignal?.('out', 'ASTM', `FRAME ${frameNumber} · ${frame.length} bytes`);
      if (handshake) {
        const ack = await this.waitForControl(this.options.ackTimeoutMs, `ASTM frame ${frameNumber}`);
        if (ack === ASTM.NAK) throw new Error(`Το LIS απέρριψε το frame ${frameNumber} (NAK)`);
      }
    }

    if (handshake) {
      this.socket.write(eotByte());
      this.hooks.onSignal?.('out', 'ASTM', 'EOT');
      await this.waitForControl(this.options.ackTimeoutMs, 'ASTM EOT').catch(() => undefined);
    }
  }
}

export class Hl7Sender {
  private buffer: Buffer = Buffer.alloc(0);
  private waiter: Deferred<string> | null = null;

  constructor(
    private readonly socket: Socket,
    private readonly options: SenderOptions,
    private readonly hooks: SenderHooks = {},
  ) {
    socket.on('data', this.onData);
  }

  dispose(): void {
    this.socket.off('data', this.onData);
    this.waiter = null;
  }

  private onData = (chunk: Buffer): void => {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      this.drain();
    } catch (err) {
      this.hooks.onError?.(err as Error);
    }
  };

  private drain(): void {
    for (;;) {
      const frame = readMllpFrame(this.buffer);
      if (!frame) return;
      this.buffer = this.buffer.subarray(frame.bytesConsumed);

      const message = parseHl7Message(frame.message);
      if (message.messageType === 'ACK') {
        const msa = message.segments.find((s) => s.id === 'MSA');
        const code = msa ? hl7Field(msa, 1, message.delimiters) || 'AA' : 'AA';
        const originalControlId = msa ? hl7Field(msa, 2, message.delimiters) : '';
        this.hooks.onSignal?.(
          'in',
          'HL7',
          `ACK ${code}${originalControlId ? ` · ${originalControlId}` : ''}`,
        );
        const waiter = this.waiter;
        this.waiter = null;
        waiter?.resolve(code);
        continue;
      }

      // Analyzer role: επιβεβαίωση εισερχόμενης παραγγελίας.
      this.socket.write(wrapMllp(buildHl7Ack(message, { code: 'AA' })));
      this.hooks.onSignal?.('out', 'HL7', `ACK AA${message.controlId ? ` · ${message.controlId}` : ''}`);
      this.hooks.onOrder?.('HL7', frame.message);
    }
  }

  private waitForAck(timeoutMs: number, label: string): Promise<string> {
    if (this.waiter) return Promise.reject(new Error('Υπάρχει ήδη εκκρεμής HL7 αποστολή'));
    const deferred = new Deferred<string>();
    this.waiter = deferred;
    return Promise.race([deferred.promise, timeoutRejection<string>(timeoutMs, label)]).finally(() => {
      if (this.waiter === deferred) this.waiter = null;
    });
  }

  async send(message: string): Promise<string> {
    this.hooks.onSend?.('HL7', message);
    const ackPromise = this.waitForAck(this.options.ackTimeoutMs, 'HL7 ACK');
    ackPromise.catch(() => undefined);
    this.socket.write(wrapMllp(message));
    const code = await ackPromise;
    if (code === 'AE' || code === 'AR') {
      throw new Error(`Το LIS απέρριψε το μήνυμα (MSA-1=${code})`);
    }
    return code;
  }
}

export function createSender(
  protocol: 'ASTM' | 'HL7',
  socket: Socket,
  options: SenderOptions,
  hooks?: SenderHooks,
): AstmSender | Hl7Sender {
  return protocol === 'HL7' ? new Hl7Sender(socket, options, hooks) : new AstmSender(socket, options, hooks);
}

/** Στατική βοήθεια για tests: στέλνει ASTM και κλείνει το sender. */
export async function sendAstmText(socket: Socket, text: string, options: SenderOptions): Promise<void> {
  const sender = new AstmSender(socket, options);
  try {
    await sender.send(text);
  } finally {
    sender.dispose();
  }
}

/** Στατική βοήθεια για tests: στέλνει HL7 και επιστρέφει το ACK code. */
export async function sendHl7Message(socket: Socket, message: string, options: SenderOptions): Promise<string> {
  const sender = new Hl7Sender(socket, options);
  try {
    return await sender.send(message);
  } finally {
    sender.dispose();
  }
}
