import { randomUUID } from 'crypto';
import type { InstrumentConfig, InstrumentOptions } from '../domain/types';
import { defaultOptions } from '../instruments/profiles';

export function makeInstrument(
  overrides: Partial<Omit<InstrumentConfig, 'options'>> & { options?: Partial<InstrumentOptions> } = {},
): InstrumentConfig {
  const protocol = overrides.protocol ?? 'ASTM';
  const profile = overrides.profile ?? 'generic';
  return {
    id: overrides.id ?? randomUUID(),
    code: overrides.code ?? 'TEST-1',
    name: overrides.name ?? 'Test Analyzer',
    model: overrides.model ?? null,
    protocol,
    mode: overrides.mode ?? 'server',
    host: overrides.host ?? '127.0.0.1',
    port: overrides.port ?? 0,
    profile,
    enabled: overrides.enabled ?? true,
    allowedIps: overrides.allowedIps ?? [],
    publicEndpoint: overrides.publicEndpoint ?? null,
    healthUnitId: overrides.healthUnitId ?? null,
    options: { ...defaultOptions(protocol, profile), ...(overrides.options ?? {}) },
  };
}
