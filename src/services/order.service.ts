import type { InstrumentConfig, InstrumentRepository, OrderRepository, OrderRecord, OrderRequest } from '../domain/types';
import type { RuntimeManager } from '../runtime/runtime-manager';

export class OrderService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly instruments: InstrumentRepository,
    private readonly runtime: RuntimeManager,
  ) {}

  private async requireInstrument(instrumentId: string): Promise<InstrumentConfig> {
    const instrument = await this.instruments.get(instrumentId);
    if (!instrument) throw new OrderError(404, `Δεν βρέθηκε όργανο με id ${instrumentId}`);
    if (!instrument.enabled) throw new OrderError(409, `Το όργανο ${instrument.code} είναι ανενεργό`);
    return instrument;
  }

  async create(instrumentId: string, request: OrderRequest, autoSend = false): Promise<OrderRecord> {
    if (!request.orderCode || !request.sampleId) {
      throw new OrderError(400, 'Απαιτούνται orderCode και sampleId');
    }
    if (!Array.isArray(request.tests) || request.tests.length === 0) {
      throw new OrderError(400, 'Απαιτείται τουλάχιστον μία εξέταση (tests)');
    }
    await this.requireInstrument(instrumentId);

    const order = await this.orders.create({ ...request, instrumentId });
    if (autoSend) return this.send(order.id);
    return order;
  }

  async send(orderId: string): Promise<OrderRecord> {
    const order = await this.orders.get(orderId);
    if (!order) throw new OrderError(404, `Δεν βρέθηκε παραγγελία με id ${orderId}`);
    if (!order.instrumentId) throw new OrderError(409, 'Η παραγγελία δεν συνδέεται με όργανο');
    if (order.status === 'completed') throw new OrderError(409, 'Η παραγγελία έχει ήδη ολοκληρωθεί');

    const instrument = await this.requireInstrument(order.instrumentId);
    try {
      const result = await this.runtime.sendOrder(instrument, {
        orderCode: order.orderCode,
        sampleId: order.sampleId,
        priority: order.priority,
        patient: order.patient,
        tests: order.tests,
      });
      await this.orders.markSent(order.id, result.controlId);
      return (await this.orders.get(order.id)) ?? order;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.orders.markFailed(order.id, message);
      throw new OrderError(502, message);
    }
  }
}

export class OrderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'OrderError';
  }
}
