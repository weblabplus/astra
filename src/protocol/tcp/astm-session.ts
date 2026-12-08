import type { Socket } from 'net';
import type { InboundResultMessage, InstrumentConfig, OrderRequest } from '../../domain/types';
import {
  ASTM,
  ackByte,
  buildAstmFrames,
  eotByte,
  enqByte,
  nakByte,
  parseAstmMessage,
  readAstmFrame,
} from '../astm/astm-codec';
import { buildOrderText } from '../../instruments/profiles';
import { BaseSession, Deferred, SendResult } from './session';
import { logger } from '../../logger';

interface PendingControl {
  deferred: Deferred<number>;
}

/**
 * ASTM E1394 session. Το LIS είναι πάντα ο "receiver" στα εισερχόμενα και ο
 * "sender" στις παραγγελίες, ανεξάρτητα από το ποιος άνοιξε το TCP socket.
 */
export class AstmSession extends BaseSession {
  private receiving = false;
  private receivedText = '';
  private pendingControl: PendingControl | null = null;
  private protocolWarned = false;

  constructor(socket: Socket, instrument: InstrumentConfig) {
    super(socket, instrument);
  }

  protected onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drain();
  }

  private drain(): void {
    while (this.buffer.length > 0) {
      const byte = this.buffer[0];

      // MLLP (HL7) σε ASTM listener → κανένα ACK, ο peer περιμένει HL7 MSA.
      if (byte === 0x0b || this.buffer.slice(0, 4).toString('ascii') === 'MSH|') {
        this.reportProtocolMismatch();
        return;
      }

      if (byte === ASTM.ENQ) {
        this.buffer = this.buffer.subarray(1);
        this.receiving = true;
        this.receivedText = '';
        this.logSignal('in', 'ENQ');
        this.write(ackByte(0));
        this.logSignal('out', 'ACK 0');
        continue;
      }

      if (byte === ASTM.EOT) {
        this.buffer = this.buffer.subarray(1);
        this.logSignal('in', 'EOT');
        this.write(ackByte(0));
        this.logSignal('out', 'ACK 0');
        if (this.receiving && this.receivedText.trim()) {
          const raw = this.receivedText;
          this.receivedText = '';
          this.receiving = false;
          const parsed = parseAstmMessage(raw);
          const message: InboundResultMessage = {
            protocol: 'ASTM',
            controlId: parsed.controlId,
            messageType: 'ASTM',
            sampleId: parsed.sampleId,
            orderCode: parsed.orderCode,
            patient: parsed.patient,
            results: parsed.results,
            raw,
            receivedAt: new Date().toISOString(),
          };
          this.emitResults(message);
        }
        this.receiving = false;
        continue;
      }

      if (byte === ASTM.ACK || byte === ASTM.NAK || byte === ASTM.STX) {
        if (byte === ASTM.STX) {
          const result = readAstmFrame(this.buffer, this.instrument.options.checksum);
          if (!result) return; // ελλιπές frame — περίμενε περισσότερα bytes

          const { frame, bytesConsumed } = result;
          this.buffer = this.buffer.subarray(bytesConsumed);

          const detail = `${frame.text.length} chars` + (frame.checksum ? ` · checksum ${frame.checksum}` : '');
          this.logSignal('in', `FRAME ${frame.frameNumber} · ${detail}`);

          if (!frame.checksumValid) {
            this.write(nakByte(frame.frameNumber));
            this.logSignal('out', `NAK ${frame.frameNumber}`);
            continue;
          }

          this.receiving = true;
          this.receivedText += frame.text;
          this.write(ackByte(frame.frameNumber));
          this.logSignal('out', `ACK ${frame.frameNumber}`);
          continue;
        }

        // ACK / NAK που αφορούν δική μας αποστολή
        const hasFrameNumber =
          this.buffer.length >= 2 && this.buffer[1] >= 0x30 && this.buffer[1] <= 0x37;
        const frameNumber = hasFrameNumber ? this.buffer[1] - 0x30 : null;
        const code = byte === ASTM.ACK ? 'ACK' : 'NAK';
        this.logSignal('in', `${code}${frameNumber !== null ? ` ${frameNumber}` : ''}`);
        this.buffer = this.buffer.subarray(hasFrameNumber ? 2 : 1);

        if (this.pendingControl) {
          const pending = this.pendingControl;
          this.pendingControl = null;
          pending.deferred.resolve(byte);
        }
        continue;
      }

      // Άγνωστο byte (π.χ. LF/CR ή σκουπίδια) — παράλειψη.
      this.buffer = this.buffer.subarray(1);
    }
  }

  /** Καταγραφή low-level σήματος ελέγχου (ENQ/ACK/NAK/EOT/FRAME). */
  private logSignal(direction: 'in' | 'out', signal: string): void {
    this.emit('log', {
      instrumentId: this.instrument.id,
      direction,
      protocol: 'ASTM',
      mode: this.instrument.mode,
      messageType: 'CONTROL',
      controlId: null,
      status: 'ok',
      payload: signal,
    });
  }

  /**
   * Ο peer στέλνει HL7/MLLP σε listener ρυθμισμένο ως ASTM. Χωρίς αυτό, το
   * μήνυμα χάνεται σιωπηλά και ο αποστολέας παίρνει timeout.
   */
  private reportProtocolMismatch(): void {
    this.buffer = Buffer.alloc(0);
    if (this.protocolWarned) return;
    this.protocolWarned = true;

    const detail =
      `Λήφθηκε HL7/MLLP traffic στον ASTM listener ${this.instrument.code}. ` +
      `Άλλαξε το protocol του οργάνου σε HL7 (ή σύνδεσε τον αναλυτή στην HL7 port).`;

    this.emit('log', {
      instrumentId: this.instrument.id,
      direction: 'in',
      protocol: 'ASTM',
      mode: this.instrument.mode,
      messageType: 'PROTOCOL',
      controlId: null,
      status: 'error',
      error: 'Protocol mismatch',
      payload: detail,
    });
    logger.warn(`[${this.instrument.code}] ${detail}`);
  }

  private waitForControl(label: string): Promise<number> {
    if (this.pendingControl) {
      return Promise.reject(new Error('Υπάρχει ήδη εκκρεμής αποστολή ASTM'));
    }
    const deferred = new Deferred<number>();
    this.pendingControl = { deferred };
    return this.timeout(deferred.promise, this.instrument.options.ackTimeoutMs, label).finally(() => {
      if (this.pendingControl?.deferred === deferred) this.pendingControl = null;
    });
  }

  async sendOrder(order: OrderRequest): Promise<SendResult> {
    return this.mutex.run(async () => {
      const { text, controlId } = buildOrderText(order, this.instrument);

      this.emit('log', {
        instrumentId: this.instrument.id,
        direction: 'out',
        protocol: 'ASTM',
        mode: this.instrument.mode,
        messageType: 'ORDER',
        controlId,
        status: 'ok',
        payload: text,
      });

      if (!this.connected) throw new Error(`Ο αναλυτής ${this.instrument.code} δεν είναι συνδεδεμένος`);

      // ENQ → ACK
      this.write(enqByte());
      this.logSignal('out', 'ENQ');
      let response = await this.waitForControl('ENQ').catch((err) => {
        throw new Error(`Δεν ελήφθη ACK για ENQ: ${(err as Error).message}`);
      });
      if (response === ASTM.NAK) {
        this.write(enqByte());
        this.logSignal('out', 'ENQ (retry)');
        response = await this.waitForControl('ENQ retry');
        if (response === ASTM.NAK) throw new Error('Ο αναλυτής απέρριψε το ENQ (NAK)');
      }

      const frames = buildAstmFrames(text, {
        checksum: this.instrument.options.checksum,
        frameSize: this.instrument.options.frameSize,
      });

      for (const frame of frames) {
        const frameNumber = frame[1] - 0x30;
        this.write(frame);
        this.logSignal('out', `FRAME ${frameNumber} · ${frame.length} bytes`);
        let ack: number;
        try {
          ack = await this.waitForControl(`frame ${frameNumber}`);
        } catch (err) {
          throw new Error(`Δεν ελήφθη ACK για frame ${frameNumber}: ${(err as Error).message}`);
        }
        if (ack === ASTM.NAK) {
          throw new Error(`Ο αναλυτής απέρριψε το frame ${frameNumber} (NAK)`);
        }
      }

      this.write(eotByte());
      this.logSignal('out', 'EOT');
      try {
        await this.waitForControl('EOT');
      } catch {
        // Ορισμένοι analyzers δεν απαντούν στο EOT — δεν θεωρείται σφάλμα.
      }

      return { controlId, messageType: 'ASTM' };
    });
  }
}
