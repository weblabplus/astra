import { AddressInfo, connect, createServer, Server, Socket } from 'net';
import { once } from 'events';
import { InstrumentRuntime } from '../runtime/instrument-runtime';
import { MemoryMessageLogRepository, MemoryOrderRepository, MemoryResultRepository } from '../db/memory';
import { IngestService } from '../services/ingest.service';
import { makeInstrument } from './fixtures';
import type { InboundResultMessage } from '../domain/types';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

describe('InstrumentRuntime allow-list', () => {
  let runtime: InstrumentRuntime | null = null;
  let client: Socket | null = null;
  const seen: InboundResultMessage[] = [];

  afterEach(() => {
    client?.destroy();
    client = null;
    runtime?.stop();
    runtime = null;
  });

  function buildRuntime(allowedIps: string[]) {
    const orders = new MemoryOrderRepository();
    const results = new MemoryResultRepository();
    const messages = new MemoryMessageLogRepository();
    const ingest = new IngestService(orders, results, messages);
    const instrument = makeInstrument({
      protocol: 'ASTM',
      mode: 'server',
      host: '127.0.0.1',
      allowedIps,
    });
    const created = new InstrumentRuntime(instrument, ingest);
    return { created, messages };
  }

  it('accepts connections when the per-instrument list allows the peer', async () => {
    const port = await freePort();
    const { created } = buildRuntime(['127.0.0.1']);
    runtime = created;
    const instrument = runtime.instrument as unknown as { port: number };
    instrument.port = port;
    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 150));

    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');
    expect(runtime.status().state).toBe('connected');
  }, 15000);

  it('rejects connections outside the per-instrument list and logs it', async () => {
    const port = await freePort();
    const { created, messages } = buildRuntime(['203.0.113.0/24']);
    runtime = created;
    const instrument = runtime.instrument as unknown as { port: number };
    instrument.port = port;
    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 150));

    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');
    // Ο server κάνει destroy — περιμένουμε κλείσιμο από την πλευρά του server.
    await new Promise<void>((resolve) => {
      client?.once('close', () => resolve());
      setTimeout(resolve, 1500);
    });

    expect(runtime.status().state).toBe('listening');
    const entry = messages.items.find((item) => item.messageType === 'CONNECTION');
    expect(entry).toBeDefined();
    expect(entry?.error).toBe('IP not allowed');
    seen.length = 0;
  }, 15000);
});
