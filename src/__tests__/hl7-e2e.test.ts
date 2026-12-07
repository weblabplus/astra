import { AddressInfo, connect, createServer, Server, Socket } from 'net';
import { once } from 'events';
import { Hl7Session } from '../protocol/tcp/hl7-session';
import { sendHl7Message } from '../protocol/tcp/sender';
import {
  buildHl7Ack,
  buildHl7ResultMessage,
  parseHl7Message,
  readMllpFrame,
  wrapMllp,
} from '../protocol/hl7/hl7-codec';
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

describe('HL7 MLLP over TCP (server mode, inbound results)', () => {
  let server: Server | null = null;
  let client: Socket | null = null;

  afterEach(async () => {
    client?.destroy();
    client = null;
    if (server) await closeServer(server);
    server = null;
  });

  it('receives ORU^R01, stores results and ACKs with AA', async () => {
    const instrument = makeInstrument({ protocol: 'HL7', code: 'ALINITY-HL7' });
    let resolveResults!: (msg: InboundResultMessage) => void;
    const resultsPromise = new Promise<InboundResultMessage>((resolve) => {
      resolveResults = resolve;
    });
    const signals: string[] = [];

    server = createServer((socket) => {
      const session = new Hl7Session(socket, instrument);
      session.on('results', resolveResults);
      session.on('log', (entry) => {
        if (entry.messageType === 'CONTROL') signals.push(`${entry.direction}:${entry.payload}`);
      });
    });
    const port = await listen(server);

    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');

    const ack = await sendHl7Message(
      client,
      buildHl7ResultMessage({
        sampleId: 'S-HL7',
        patient: { id: 'P-HL7', name: 'DOE JOHN' },
        results: [{ testCode: 'GLU', testName: 'Glucose', value: '95', unit: 'mg/dL', refLow: 70, refHigh: 110 }],
      }),
      { checksum: false, frameSize: 0, ackTimeoutMs: 5000 },
    );

    expect(ack).toBe('AA');
    const message = await resultsPromise;
    expect(message.protocol).toBe('HL7');
    expect(message.sampleId).toBe('S-HL7');
    expect(message.results[0]).toMatchObject({ testCode: 'GLU', numericValue: 95, unit: 'mg/dL' });
    expect(signals.some((signal) => signal.startsWith('out:ACK AA'))).toBe(true);
  }, 15000);
});

describe('HL7 MLLP over TCP (client mode, outbound order)', () => {
  let server: Server | null = null;
  let client: Socket | null = null;

  afterEach(async () => {
    client?.destroy();
    client = null;
    if (server) await closeServer(server);
    server = null;
  });

  it('sends OML^O21 and waits for ACK', async () => {
    const received: string[] = [];

    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          const frame = readMllpFrame(buffer);
          if (!frame) return;
          buffer = buffer.subarray(frame.bytesConsumed);
          received.push(frame.message);
          const inbound = parseHl7Message(frame.message);
          socket.write(wrapMllp(buildHl7Ack(inbound, { code: 'AA' })));
        }
      });
    });
    const port = await listen(server);

    const instrument = makeInstrument({ protocol: 'HL7', mode: 'client', code: 'ALINITY-HL7' });
    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');
    const session = new Hl7Session(client, instrument);

    const result = await session.sendOrder({
      orderCode: 'ORD-HL7',
      sampleId: 'S-HL7-ORDER',
      patient: { id: 'P-1', name: 'DOE JANE' },
      tests: [{ code: 'GLU', name: 'Glucose' }],
    });

    expect(result.controlId).toBeTruthy();
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('OML^O21');
    expect(received[0]).toContain('ORD-HL7');
    expect(received[0]).toContain('S-HL7-ORDER');
    expect(received[0]).toContain('GLU^Glucose');
  }, 15000);

  it('rejects when the analyzer returns AE', async () => {
    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const frame = readMllpFrame(buffer);
        if (!frame) return;
        buffer = buffer.subarray(frame.bytesConsumed);
        const inbound = parseHl7Message(frame.message);
        socket.write(wrapMllp(buildHl7Ack(inbound, { code: 'AE', text: 'Unknown order' })));
      });
    });
    const port = await listen(server);

    const instrument = makeInstrument({ protocol: 'HL7', mode: 'client', code: 'ALINITY-HL7' });
    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');
    const session = new Hl7Session(client, instrument);

    await expect(
      session.sendOrder({ orderCode: 'ORD-X', sampleId: 'S-X', tests: [{ code: 'GLU' }] }),
    ).rejects.toThrow(/MSA-1=AE/);
  }, 15000);
});
