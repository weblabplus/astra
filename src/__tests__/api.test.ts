import { AddressInfo } from 'net';
import { createServer, Server } from 'http';
import { createApp } from '../api/server';
import {
  MemoryExamCatalogRepository,
  MemoryHealthUnitRepository,
  MemoryInstrumentRepository,
  MemoryMessageLogRepository,
  MemoryOrderRepository,
  MemoryResultRepository,
  MemoryWorklistRepository,
} from '../db/memory';
import { IngestService } from '../services/ingest.service';
import { InstrumentService } from '../services/instrument.service';
import { OrderService } from '../services/order.service';
import { ExamRoutingService } from '../services/exam-routing.service';
import { BarcodeQueryService } from '../services/barcode-query.service';
import { RuntimeManager } from '../runtime/runtime-manager';

describe('REST API', () => {
  let server: Server;
  let baseUrl: string;
  let runtime: RuntimeManager;
  let catalog: MemoryExamCatalogRepository;
  let units: MemoryHealthUnitRepository;

  beforeAll(async () => {
    const instruments = new MemoryInstrumentRepository();
    const orders = new MemoryOrderRepository();
    const results = new MemoryResultRepository();
    const messages = new MemoryMessageLogRepository();
    catalog = new MemoryExamCatalogRepository();
    units = new MemoryHealthUnitRepository(catalog);
    const worklist = new MemoryWorklistRepository(units, orders, catalog);
    const routing = new ExamRoutingService(units, catalog, worklist, orders);
    const barcodeQuery = new BarcodeQueryService(units, catalog, async () => null);
    const ingest = new IngestService(orders, results, messages, routing);
    runtime = new RuntimeManager(instruments, ingest);

    const deps = {
      instruments: new InstrumentService(instruments, runtime),
      orders: new OrderService(orders, instruments, runtime),
      orderRepo: orders,
      results,
      messages,
      runtime,
      units,
      exams: catalog,
      routing,
      barcodeQuery,
    };

    const app = createApp(deps);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    runtime.stopAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('exposes health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, service: 'astra' });
  });

  it('creates an instrument and returns profiles', async () => {
    const profiles = (await (await fetch(`${baseUrl}/api/profiles`)).json()) as Array<{ name: string }>;
    expect(Array.isArray(profiles)).toBe(true);
    expect(profiles.some((p) => p.name === 'abbott-alinity')).toBe(true);

    const res = await fetch(`${baseUrl}/api/instruments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'ALINITY-1',
        name: 'Abbott Alinity c1',
        protocol: 'ASTM',
        mode: 'server',
        port: 54567,
        profile: 'abbott-alinity',
        enabled: true,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; code: string; options: { checksum: boolean } };
    expect(body.code).toBe('ALINITY-1');
    expect(body.options.checksum).toBe(true);
    (globalThis as Record<string, unknown>).instrumentId = body.id;
  });

  it('exposes an effective endpoint for analyzers to connect to', async () => {
    const created = await fetch(`${baseUrl}/api/instruments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'ENDPOINT-1',
        name: 'Endpoint test',
        protocol: 'ASTM',
        mode: 'server',
        port: 5421,
        enabled: false,
      }),
    });
    const server = (await created.json()) as { id: string; effectiveEndpoint: string };
    expect(server.effectiveEndpoint).toBe('0.0.0.0:5421');

    const patched = await fetch(`${baseUrl}/api/instruments/${server.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ publicEndpoint: 'lab.example.com:9000' }),
    });
    const withEndpoint = (await patched.json()) as { publicEndpoint: string };
    expect(withEndpoint.publicEndpoint).toBe('lab.example.com:9000');

    const list = (await (await fetch(`${baseUrl}/api/instruments`)).json()) as Array<{
      code: string;
      effectiveEndpoint: string;
    }>;
    expect(list.find((item) => item.code === 'ENDPOINT-1')?.effectiveEndpoint).toBe('lab.example.com:9000');

    const client = await fetch(`${baseUrl}/api/instruments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'ENDPOINT-2',
        name: 'Client endpoint',
        protocol: 'HL7',
        mode: 'client',
        host: '10.0.0.5',
        port: 6000,
        enabled: false,
      }),
    });
    const clientBody = (await client.json()) as { effectiveEndpoint: string; publicEndpoint: string | null };
    expect(clientBody.effectiveEndpoint).toBe('10.0.0.5:6000');
    expect(clientBody.publicEndpoint).toBeNull();
  });

  it('validates instrument input', async () => {
    const res = await fetch(`${baseUrl}/api/instruments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'BAD', name: 'Bad', protocol: 'ASTM', mode: 'client', port: 70000 }),
    });
    expect(res.status).toBe(400);
  });

  it('creates an order and fails send when analyzer is offline', async () => {
    const instrumentId = (globalThis as Record<string, unknown>).instrumentId as string;

    const invalid = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instrumentId, orderCode: 'ORD-1', sampleId: 'S-1', tests: [] }),
    });
    expect(invalid.status).toBe(400);

    const created = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        instrumentId,
        orderCode: 'ORD-1',
        sampleId: 'S-1',
        tests: [{ code: 'GLU', name: 'Glucose' }],
      }),
    });
    expect(created.status).toBe(201);
    const order = (await created.json()) as { id: string; status: string };
    expect(order.status).toBe('pending');

    const send = await fetch(`${baseUrl}/api/orders/${order.id}/send`, { method: 'POST' });
    expect(send.status).toBe(502);

    const after = (await (await fetch(`${baseUrl}/api/orders/${order.id}`)).json()) as {
      status: string;
      error: string;
    };
    expect(after.status).toBe('failed');
    expect(after.error).toMatch(/δεν είναι συνδεδεμένος/);

    const list = (await (await fetch(`${baseUrl}/api/orders?instrumentId=${instrumentId}`)).json()) as unknown[];
    expect(list).toHaveLength(1);
  });
});
