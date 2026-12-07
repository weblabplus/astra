import type {
  InboundResultMessage,
  InstrumentConfig,
  MessageLogEntry,
  MessageLogRepository,
  OrderRepository,
  ResultRecord,
  ResultRepository,
} from '../domain/types';
import { logger } from '../logger';

/**
 * Κεντρική ροή εισερχόμενων αποτελεσμάτων:
 * 1. Καταγραφή raw μηνύματος
 * 2. Αντιστοίχιση με ανοιχτή παραγγελία (sample id)
 * 3. Αποθήκευση αποτελεσμάτων
 * 4. Ολοκλήρωση παραγγελίας
 */
export class IngestService {
  /** Σειριοποίηση εγγραφών ώστε τα CONTROL/μηνύματα να διατηρούν τη χρονική τους σειρά. */
  private logQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly orders: OrderRepository,
    private readonly results: ResultRepository,
    private readonly messages: MessageLogRepository,
  ) {}

  async log(entry: MessageLogEntry): Promise<string | null> {
    const task = this.logQueue.then(() => this.messages.add(entry));
    this.logQueue = task.catch(() => undefined);
    try {
      return await task;
    } catch (err) {
      logger.error('[ingest] αδυναμία καταγραφής μηνύματος', err);
      return null;
    }
  }

  async handleResults(
    instrument: InstrumentConfig,
    message: InboundResultMessage,
  ): Promise<ResultRecord[]> {
    const messageId = await this.log({
      instrumentId: instrument.id,
      direction: 'in',
      protocol: message.protocol,
      mode: instrument.mode,
      messageType: message.messageType ?? null,
      controlId: message.controlId ?? null,
      status: 'received',
      payload: message.raw,
    });

    let orderId: string | null = null;
    const candidates = [message.sampleId, message.orderCode].filter(
      (value): value is string => Boolean(value),
    );
    for (const candidate of candidates) {
      const order = await this.orders.findOpenBySample(instrument.id, candidate);
      if (order) {
        orderId = order.id;
        break;
      }
    }

    const saved = await this.results.saveMany(instrument.id, message, orderId, messageId);
    if (orderId) await this.orders.markCompleted(orderId);

    logger.info(
      `[ingest] ${instrument.code}: ${saved.length} αποτελέσματα` +
        (message.sampleId ? ` (sample ${message.sampleId})` : ''),
    );
    return saved;
  }
}
