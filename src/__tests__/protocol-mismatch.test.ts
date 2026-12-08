import { AddressInfo, createServer, Server, Socket } from 'net';
import { once } from 'events';
import { AstmSession } from '../protocol/tcp/astm-session';
import { Hl7Session } from '../protocol/tcp/hl7-session';
import { wrapMllp, buildHl7ResultMessage } from '../protocol/hl7/hl7-codec';
import { enqByte } from '../protocol/astm/astm-codec';
import { makeInstrument } from './fixtures';
import type { MessageLogEntry } from '../domain/types';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function collect(session: { on: (event: string, cb: (entry: MessageLogEntry) => void) => unknown }) {
  const entries: MessageLogEntry[] = [];
  session.on('log', (entry) => entries.push(entry));
  return entries;
}

describe('protocol mismatch detection', () => {
  let server: Server | null = null;
  let client: Socket | null = null;

  afterEach(async () => {
    client?.destroy();
    client = null;
    if (server) await closeServer(server);
    server = null;
  });

  it('warns when HL7/MLLP arrives on an ASTM listener', async () => {
    const instrument = makeInstrument({ protocol: 'ASTM', code: 'ASTM-LISTENER' });
    let entries: MessageLogEntry[] = [];

    server = createServer((socket) => {
      const session = new AstmSession(socket, instrument);
      entries = collect(session);
    });
    const port = await listen(server);

    client = connectTo(port);
    await once(client, 'connect');
    client.write(wrapMllp(buildHl7ResultMessage({ sampleId: 'S', results: [{ testCode: 'GLU', value: '1' }] })));
    await new Promise((resolve) => setTimeout(resolve, 300));

    const mismatch = entries.find((entry) => entry.messageType === 'PROTOCOL');
    expect(mismatch).toBeDefined();
    expect(mismatch?.status).toBe('error');
    expect(mismatch?.error).toBe('Protocol mismatch');
    expect(mismatch?.payload).toMatch(/HL7\/MLLP traffic στον ASTM listener/i);
    // Δεν στάλθηκε ACK (δεν υπάρχει εξερχόμενο CONTROL).
    expect(entries.some((entry) => entry.direction === 'out')).toBe(false);
  }, 15000);

  it('warns when ASTM arrives on an HL7 listener', async () => {
    const instrument = makeInstrument({ protocol: 'HL7', code: 'HL7-LISTENER' });
    let entries: MessageLogEntry[] = [];

    server = createServer((socket) => {
      const session = new Hl7Session(socket, instrument);
      entries = collect(session);
    });
    const port = await listen(server);

    client = connectTo(port);
    await once(client, 'connect');
    client.write(enqByte());
    await new Promise((resolve) => setTimeout(resolve, 300));

    const mismatch = entries.find((entry) => entry.messageType === 'PROTOCOL');
    expect(mismatch).toBeDefined();
    expect(mismatch?.status).toBe('error');
    expect(mismatch?.payload).toMatch(/ASTM traffic στον HL7 listener/i);
  }, 15000);
});

function connectTo(port: number): Socket {
  const socket = new (require('net').Socket)() as Socket;
  socket.connect({ host: '127.0.0.1', port });
  return socket;
}
