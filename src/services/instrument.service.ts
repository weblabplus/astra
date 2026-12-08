import type {
  InstrumentConfig,
  InstrumentInput,
  InstrumentRepository,
  Protocol,
  ConnectionMode,
} from '../domain/types';
import type { RuntimeManager } from '../runtime/runtime-manager';
import { getProfile, PROFILES } from '../instruments/profiles';
import { parseIpRule } from '../protocol/tcp/ip-allow-list';
import { env } from '../config/env';

export class InstrumentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'InstrumentError';
  }
}

function validate(input: InstrumentInput): void {
  if (!input.code?.trim()) throw new InstrumentError(400, 'Απαιτείται code');
  if (!input.name?.trim()) throw new InstrumentError(400, 'Απαιτείται name');
  if (!['ASTM', 'HL7'].includes(input.protocol)) {
    throw new InstrumentError(400, 'Το protocol πρέπει να είναι ASTM ή HL7');
  }
  if (!['server', 'client'].includes(input.mode)) {
    throw new InstrumentError(400, 'Το mode πρέπει να είναι server ή client');
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    throw new InstrumentError(400, 'Μη έγκυρη TCP port');
  }
  if (input.mode === 'client' && !input.host?.trim()) {
    throw new InstrumentError(400, 'Σε client mode απαιτείται host');
  }
  if (input.profile && !PROFILES[input.profile.toLowerCase()]) {
    throw new InstrumentError(400, `Άγνωστο profile "${input.profile}"`);
  }
  if (input.allowedIps) {
    const invalid = input.allowedIps.filter((entry) => parseIpRule(entry) === null);
    if (invalid.length > 0) {
      throw new InstrumentError(400, `Μη έγκυρες IP/CIDR στο allow-list: ${invalid.join(', ')}`);
    }
  }
}

/** Καθαρίζει κενά/διπλότυπα και δέχεται και comma-separated string από clients. */
export function normalizeAllowedIps(value: string[] | string | undefined | null): string[] {
  if (!value) return [];
  const entries = Array.isArray(value) ? value : String(value).split(/[,\s]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    const trimmed = String(entry).trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export class InstrumentService {
  constructor(
    private readonly instruments: InstrumentRepository,
    private readonly runtime: RuntimeManager,
  ) {}

  listProfiles() {
    return Object.values(PROFILES).map((p) => ({
      name: p.name,
      label: p.label,
      protocols: p.protocols,
      defaults: getProfile(p.name).defaults,
    }));
  }

  /** Global default allow-list (όταν ο αναλυτής δεν έχει δική του). */
  globalPolicy() {
    return {
      allowedIps: normalizeAllowedIps(env.allowedIps),
    };
  }

  list(): Promise<InstrumentConfig[]> {
    return this.instruments.list();
  }

  async get(id: string): Promise<InstrumentConfig> {
    const instrument = await this.instruments.get(id);
    if (!instrument) throw new InstrumentError(404, `Δεν βρέθηκε όργανο με id ${id}`);
    return instrument;
  }

  async create(input: InstrumentInput): Promise<InstrumentConfig> {
    const normalized: InstrumentInput = {
      ...input,
      allowedIps: normalizeAllowedIps(input.allowedIps),
      publicEndpoint: input.publicEndpoint?.trim() || null,
      healthUnitId: input.healthUnitId ?? null,
    };
    validate(normalized);
    const created = await this.instruments.create(normalized);
    await this.runtime.reload(created.id);
    return created;
  }

  async update(id: string, input: Partial<InstrumentInput>): Promise<InstrumentConfig> {
    const existing = await this.get(id);
    const merged: InstrumentInput = {
      code: existing.code,
      name: input.name ?? existing.name,
      model: input.model ?? existing.model,
      protocol: (input.protocol ?? existing.protocol) as Protocol,
      mode: (input.mode ?? existing.mode) as ConnectionMode,
      host: input.host ?? existing.host,
      port: input.port ?? existing.port,
      profile: input.profile ?? existing.profile,
      enabled: input.enabled ?? existing.enabled,
      allowedIps: input.allowedIps !== undefined
        ? normalizeAllowedIps(input.allowedIps)
        : existing.allowedIps,
      publicEndpoint: input.publicEndpoint !== undefined ? input.publicEndpoint : existing.publicEndpoint,
      healthUnitId: input.healthUnitId !== undefined ? input.healthUnitId : existing.healthUnitId,
      options: { ...existing.options, ...(input.options ?? {}) },
    };
    validate(merged);
    const updated = await this.instruments.update(id, merged);
    if (!updated) throw new InstrumentError(404, `Δεν βρέθηκε όργανο με id ${id}`);
    await this.runtime.reload(id);
    return updated;
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    const removed = await this.instruments.remove(id);
    if (!removed) throw new InstrumentError(404, `Δεν βρέθηκε όργανο με id ${id}`);
    // Μετά τη διαγραφή, το reload βλέπει null και σταματά το runtime.
    await this.runtime.reload(id);
  }

  async restart(id: string): Promise<void> {
    await this.get(id);
    await this.runtime.reload(id);
  }
}
