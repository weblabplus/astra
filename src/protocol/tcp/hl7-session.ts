import type { Socket } from 'net';
import type { InboundResultMessage, InstrumentConfig, OrderRequest } from '../../domain/types';
import {
  buildHl7Ack,
  buildHl7OrderMessage,
  hl7Field,
  parseHl7Message,
  parseHl7Results,
  readMllpFrame,
  wrapMllp,
} from '../hl7/hl7-codec';
import { BaseSession, Deferred, SendResult } from './session';
import { logger } from '../../logger';

export class Hl7Session extends BaseSession {
  private pendingAcks = new Map<string, Deferred<string>>();
  private pendingQueue: Array<Deferred<string>> = [];
  private protocolWarned = false;

  constructor(socket: Socket, instrument: InstrumentConfig) {
    super(socket, instrument);
  }

  protected onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drain();
  }

  private drain(): void {
    for (;;) {
      // ASTM control bytes (ENQ/STX) σε HL7 listener → ο peer δεν θα πάρει MSA.
      if (this.buffer.length > 0 && (this.buffer[0] === 0x05 || this.buffer[0] === 0x02)) {
        this.reportProtocolMismatch();
        return;
      }

      const result = readMllpFrame(this.buffer);
      if (!result) return;

      this.buffer = this.buffer.subarray(result.bytesConsumed);
      const raw = result.message;
      let message;
      try {
        message = parseHl7Message(raw);
      } catch (err) {
        this.emit('error', new Error(`Αδυναμία parsing HL7: ${(err as Error).message}`));
        continue;
      }

      if (message.messageType === 'ACK') {
        const msa = message.segments.find((s) => s.id === 'MSA');
        const code = msa ? hl7Field(msa, 1, message.delimiters) : '';
        const originalControlId = msa ? hl7Field(msa, 2, message.delimiters) : '';
        this.logSignal('in', `ACK ${code || 'AA'}${originalControlId ? ` · ${originalControlId}` : ''}`);
        this.resolveAck(message);
        continue;
      }

      const parsed = parseHl7Results(raw);
      const inbound: InboundResultMessage = {
        protocol: 'HL7',
        controlId: parsed.controlId,
        messageType: parsed.messageType,
        sampleId: parsed.sampleId,
        orderCode: parsed.orderCode,
        patient: parsed.patient,
        results: parsed.results,
        raw,
        receivedAt: new Date().toISOString(),
      };

      // Επιβεβαίωση λήψης (AA) — απαιτείται από HL7 MLLP.
      try {
        if (this.connected) {
          this.write(wrapMllp(buildHl7Ack(parsed)));
          this.logSignal('out', `ACK AA${parsed.controlId ? ` · ${parsed.controlId}` : ''}`);
        }
      } catch (err) {
        this.emit('error', err as Error);
      }

      if (parsed.results.length > 0) this.emitResults(inbound);
    }
  }

  /** Καταγραφή σήματος ελέγχου HL7 (ACK). */
  private logSignal(direction: 'in' | 'out', signal: string): void {    this.emit('log', {
      instrumentId: this.instrument.id,
      direction,
      protocol: 'HL7',
      mode: this.instrument.mode,
      messageType: 'CONTROL',
      controlId: null,
      status: 'ok',
      payload: signal,
    });
  }

  /**
   * Ο peer στέλνει ASTM σε listener ρυθμισμένο ως HL7. Χωρίς αυτό, το μήνυμα
   * χάνεται σιωπηλά και ο αποστολέας παίρνει timeout.
   */
  private reportProtocolMismatch(): void {
    this.buffer = Buffer.alloc(0);
    if (this.protocolWarned) return;
    this.protocolWarned = true;

    const detail =
      `Λήφθηκε ASTM traffic στον HL7 listener ${this.instrument.code}. ` +
      `Άλλαξε το protocol του οργάνου σε ASTM (ή σύνδεσε τον αναλυτή στην ASTM port).`;

    this.emit('log', {
      instrumentId: this.instrument.id,
      direction: 'in',
      protocol: 'HL7',
      mode: this.instrument.mode,
      messageType: 'PROTOCOL',
      controlId: null,
      status: 'error',
      error: 'Protocol mismatch',
      payload: detail,
    });
    logger.warn(`[${this.instrument.code}] ${detail}`);
  }

  private resolveAck(message: ReturnType<typeof parseHl7Message>): void {    const msa = message.segments.find((s) => s.id === 'MSA');
    const ackCode = msa ? hl7Field(msa, 1, message.delimiters) : '';
    const originalControlId = msa ? hl7Field(msa, 2, message.delimiters) : '';

    let deferred: Deferred<string> | undefined;
    if (originalControlId) {
      deferred = this.pendingAcks.get(originalControlId);
      if (deferred) this.pendingAcks.delete(originalControlId);
    }
    if (!deferred) deferred = this.pendingQueue.shift();
    deferred?.resolve(ackCode || 'AA');
  }

  private waitForAck(controlId: string): Promise<string> {
    const deferred = new Deferred<string>();
    this.pendingAcks.set(controlId, deferred);
    this.pendingQueue.push(deferred);

    return this.timeout(deferred.promise, this.instrument.options.ackTimeoutMs, `HL7 ACK ${controlId}`)
      .finally(() => {
        this.pendingAcks.delete(controlId);
        const idx = this.pendingQueue.indexOf(deferred);
        if (idx >= 0) this.pendingQueue.splice(idx, 1);
      });
  }

  async sendOrder(order: OrderRequest): Promise<SendResult> {
    return this.mutex.run(async () => {
      const controlId = Hl7Session.newControlId();
      const text = buildHl7OrderMessage(order, {
        controlId,
        receivingApp: this.instrument.code,
        receivingFacility: this.instrument.model ?? 'LAB',
        version: this.instrument.options.hl7Version,
        messageType: this.instrument.options.orderMessageType,
      });

      this.emit('log', {
        instrumentId: this.instrument.id,
        direction: 'out',
        protocol: 'HL7',
        mode: this.instrument.mode,
        messageType: this.instrument.options.orderMessageType,
        controlId,
        status: 'ok',
        payload: text,
      });

      if (!this.connected) throw new Error(`Ο αναλυτής ${this.instrument.code} δεν είναι συνδεδεμένος`);

      const ackPromise = this.waitForAck(controlId);
      // Αποφυγή unhandled rejection αν η εγγραφή αποτύχει πριν το await.
      ackPromise.catch(() => undefined);
      this.write(wrapMllp(text));
      const ackCode = await ackPromise;
      if (ackCode === 'AE' || ackCode === 'AR') {
        throw new Error(`Ο αναλυτής απέρριψε την παραγγελία (MSA-1=${ackCode})`);
      }
      return { controlId, messageType: this.instrument.options.orderMessageType };
    });
  }

  private static newControlId(): string {
    return `A${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  }
}
