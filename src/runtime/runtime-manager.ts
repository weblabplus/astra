import type { InstrumentConfig, InstrumentRepository, OrderRequest } from '../domain/types';
import type { SendResult } from '../protocol/tcp/session';
import type { IngestService } from '../services/ingest.service';
import { logger } from '../logger';
import { InstrumentRuntime, RuntimeStatus } from './instrument-runtime';
import type { BarcodeQueryService } from '../services/barcode-query.service';

/** Διαχειρίζεται όλα τα ενεργά instrument runtimes της διεργασίας. */
export class RuntimeManager {
  private readonly runtimes = new Map<string, InstrumentRuntime>();

  constructor(
    private readonly instruments: InstrumentRepository,
    private readonly ingest: IngestService,
    private readonly queryService?: BarcodeQueryService,
  ) {}

  async startAll(): Promise<void> {
    const list = await this.instruments.list();
    for (const instrument of list) {
      this.startInstrument(instrument);
    }
  }

  private startInstrument(instrument: InstrumentConfig): void {
    const existing = this.runtimes.get(instrument.id);
    if (existing) existing.stop();
    const runtime = new InstrumentRuntime(instrument, this.ingest, this.queryService);
    this.runtimes.set(instrument.id, runtime);
    try {
      runtime.start();
    } catch (err) {
      logger.error(`[${instrument.code}] αδυναμία εκκίνησης runtime`, err);
    }
  }

  /** Επανεκκίνηση ενός ή όλων των runtimes (μετά από αλλαγή ρυθμίσεων). */
  async reload(instrumentId?: string): Promise<void> {
    if (instrumentId) {
      const instrument = await this.instruments.get(instrumentId);
      const existing = this.runtimes.get(instrumentId);
      existing?.stop();
      this.runtimes.delete(instrumentId);
      if (instrument && instrument.enabled) this.startInstrument(instrument);
      return;
    }

    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
    await this.startAll();
  }

  async sendOrder(instrument: InstrumentConfig, order: OrderRequest): Promise<SendResult> {
    const runtime = this.runtimes.get(instrument.id);
    if (!runtime) throw new Error(`Το όργανο ${instrument.code} δεν έχει ενεργό runtime`);
    return runtime.sendOrder(order);
  }

  status(instrumentId?: string): RuntimeStatus[] {
    if (instrumentId) {
      const runtime = this.runtimes.get(instrumentId);
      return runtime ? [runtime.status()] : [];
    }
    return [...this.runtimes.values()].map((runtime) => runtime.status());
  }

  stopAll(): void {
    for (const runtime of this.runtimes.values()) runtime.stop();
    this.runtimes.clear();
  }
}
