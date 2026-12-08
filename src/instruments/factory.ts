import type { Socket } from 'net';
import type { InstrumentConfig } from '../domain/types';
import { AstmSession } from '../protocol/tcp/astm-session';
import { Hl7Session } from '../protocol/tcp/hl7-session';
import type { AnalyzerSession } from '../protocol/tcp/session';
import type { SessionHooks } from '../protocol/tcp/astm-session';

export function createSession(
  socket: Socket,
  instrument: InstrumentConfig,
  hooks: SessionHooks = {},
): AnalyzerSession {
  return instrument.protocol === 'HL7'
    ? new Hl7Session(socket, instrument)
    : new AstmSession(socket, instrument, hooks);
}
