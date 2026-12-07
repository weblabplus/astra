import {
  MemoryInstrumentRepository,
  MemoryMessageLogRepository,
  MemoryOrderRepository,
  MemoryResultRepository,
} from '../db/memory';
import { IngestService } from '../services/ingest.service';
import { makeInstrument } from './fixtures';

describe('IngestService', () => {
  it('links results to an open order and marks it completed', async () => {
    const instruments = new MemoryInstrumentRepository();
    const orders = new MemoryOrderRepository();
    const results = new MemoryResultRepository();
    const messages = new MemoryMessageLogRepository();
    const ingest = new IngestService(orders, results, messages);

    const instrument = await instruments.create({
      code: 'ALINITY-1',
      name: 'Alinity',
      protocol: 'ASTM',
      mode: 'server',
      port: 5100,
    });
    const order = await orders.create({
      instrumentId: instrument.id,
      orderCode: 'ORD-1',
      sampleId: 'S-1',
      tests: [{ code: 'GLU' }],
    });

    const saved = await ingest.handleResults(instrument, {
      protocol: 'ASTM',
      messageType: 'ASTM',
      sampleId: 'S-1',
      results: [
        { testCode: 'GLU', testName: 'Glucose', value: '95', numericValue: 95, unit: 'mg/dL' },
        { testCode: 'HGB', testName: 'Hemoglobin', value: '13.5', numericValue: 13.5, unit: 'g/dL' },
      ],
      raw: 'H|\\^&|||X\rO|1|S-1\rR|1|^^^GLU^Glucose|95|mg/dL\rL|1|N\r',
      receivedAt: new Date().toISOString(),
    });

    expect(saved).toHaveLength(2);
    expect(saved.every((r) => r.orderId === order.id)).toBe(true);
    expect((await orders.get(order.id))?.status).toBe('completed');
    expect(messages.items).toHaveLength(1);
    expect(messages.items[0].direction).toBe('in');
  });

  it('stores results even when no matching order exists', async () => {
    const ingest = new IngestService(
      new MemoryOrderRepository(),
      new MemoryResultRepository(),
      new MemoryMessageLogRepository(),
    );
    const instrument = makeInstrument();

    const saved = await ingest.handleResults(instrument, {
      protocol: 'HL7',
      messageType: 'ORU',
      sampleId: 'UNKNOWN',
      results: [{ testCode: 'K', value: '4.2', numericValue: 4.2 }],
      raw: 'MSH|^~\\&|A|B|C|D|||ORU^R01|1|P|2.5\r',
      receivedAt: new Date().toISOString(),
    });

    expect(saved).toHaveLength(1);
    expect(saved[0].orderId).toBeNull();
  });
});
