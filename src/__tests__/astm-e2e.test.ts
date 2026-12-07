import { AddressInfo, createServer, connect, Server, Socket } from 'net';
import { once } from 'events';
import { AstmSession } from '../protocol/tcp/astm-session';
import { sendAstmText } from '../protocol/tcp/sender';
import { buildAstmResultText, readAstmFrame, ASTM, ackByte, eotByte } from '../protocol/astm/astm-codec';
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

describe('ASTM over TCP (server mode, inbound results)', () => {
  let server: Server | null = null;
  let client: Socket | null = null;

  afterEach(async () => {
    client?.destroy();
    client = null;
    if (server) await closeServer(server);
    server = null;
  });

  it('receives and parses results from an analyzer', async () => {
    const instrument = makeInstrument({ protocol: 'ASTM', options: { checksum: true, frameSize: 60 } });
    let resolveResults!: (msg: InboundResultMessage) => void;
    const resultsPromise = new Promise<InboundResultMessage>((resolve) => {
      resolveResults = resolve;
    });
    const signals: string[] = [];

    server = createServer((socket) => {
      const session = new AstmSession(socket, instrument);
      session.on('results', resolveResults);
      session.on('log', (entry) => {
        if (entry.messageType === 'CONTROL') signals.push(`${entry.direction}:${entry.payload}`);
      });
    });
    const port = await listen(server);

    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');

    await sendAstmText(
      client,
      buildAstmResultText({
        sampleId: 'S-E2E',
        patient: { id: 'P-E2E', name: 'DOE JOHN' },
        results: [
          { testCode: 'GLU', testName: 'Glucose', value: '95', unit: 'mg/dL', refLow: 70, refHigh: 110 },
        ],
      }),
      { checksum: true, frameSize: 60, ackTimeoutMs: 5000 },
    );

    const message = await resultsPromise;
    expect(message.sampleId).toBe('S-E2E');
    expect(message.results[0]).toMatchObject({ testCode: 'GLU', numericValue: 95 });
    expect(signals.some((signal) => signal.startsWith('in:ENQ'))).toBe(true);
    expect(signals.some((signal) => signal.startsWith('in:FRAME'))).toBe(true);
    expect(signals.some((signal) => signal.startsWith('out:ACK'))).toBe(true);
    expect(signals.some((signal) => signal.startsWith('in:EOT'))).toBe(true);
  }, 15000);
});

describe('ASTM over TCP (client mode, outbound order)', () => {
  let server: Server | null = null;
  let client: Socket | null = null;

  afterEach(async () => {
    client?.destroy();
    client = null;
    if (server) await closeServer(server);
    server = null;
  });

  it('sends an order and receives ACKs for every frame', async () => {
    const receivedText: string[] = [];

    // Fake analyzer: απαντά ACK σε ENQ, σε κάθε frame και στο EOT.
    server = createServer((socket) => {
      let buffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          if (buffer.length === 0) return;
          const byte = buffer[0];
          if (byte === ASTM.ENQ || byte === ASTM.EOT) {
            buffer = buffer.subarray(1);
            socket.write(ackByte(0));
            continue;
          }
          if (byte === ASTM.STX) {
            const frame = readAstmFrame(buffer, true);
            if (!frame) return;
            receivedText.push(frame.frame.text);
            buffer = buffer.subarray(frame.bytesConsumed);
            socket.write(ackByte(frame.frame.frameNumber));
            continue;
          }
          buffer = buffer.subarray(1);
        }
      });
    });
    const port = await listen(server);

    const instrument = makeInstrument({ protocol: 'ASTM', mode: 'client', options: { checksum: true, frameSize: 80 } });
    client = connect({ host: '127.0.0.1', port });
    await once(client, 'connect');

    const session = new AstmSession(client, instrument);
    const result = await session.sendOrder({
      orderCode: 'ORD-E2E',
      sampleId: 'S-ORDER',
      patient: { id: 'P-1', name: 'DOE JANE' },
      tests: [{ code: 'GLU', name: 'Glucose' }, { code: 'HGB', name: 'Hemoglobin' }],
    });

    expect(result.controlId).toBeTruthy();
    const joined = receivedText.join('');
    expect(joined).toContain('S-ORDER');
    expect(joined).toContain('^^^GLU^Glucose');
    expect(joined.startsWith('H|')).toBe(true);
  }, 15000);
});
