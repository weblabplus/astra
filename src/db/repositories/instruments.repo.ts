import type {
  InstrumentConfig,
  InstrumentInput,
  InstrumentOptions,
  InstrumentRepository,
  Protocol,
  ConnectionMode,
} from '../../domain/types';
import { getPool, query, table } from '../pool';
import { defaultOptions } from '../../instruments/profiles';

interface InstrumentRow {
  id: string;
  code: string;
  name: string;
  model: string | null;
  protocol: Protocol;
  mode: ConnectionMode;
  host: string | null;
  port: number;
  profile: string;
  enabled: boolean;
  allowed_ips: string[] | null;
  public_endpoint: string | null;
  health_unit_id: string | null;
  options: Partial<InstrumentOptions> | null;
}

function toConfig(row: InstrumentRow): InstrumentConfig {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    model: row.model,
    protocol: row.protocol,
    mode: row.mode,
    host: row.host,
    port: row.port,
    profile: row.profile,
    enabled: row.enabled,
    allowedIps: Array.isArray(row.allowed_ips) ? row.allowed_ips : [],
    publicEndpoint: row.public_endpoint ?? null,
    healthUnitId: row.health_unit_id ?? null,
    options: { ...defaultOptions(row.protocol, row.profile), ...(row.options ?? {}) },
  };
}

export class PgInstrumentRepository implements InstrumentRepository {
  async list(): Promise<InstrumentConfig[]> {
    const rows = await query<InstrumentRow>(
      `SELECT * FROM ${table('instruments')} ORDER BY code ASC`,
    );
    return rows.map(toConfig);
  }

  async get(id: string): Promise<InstrumentConfig | null> {
    const rows = await query<InstrumentRow>(
      `SELECT * FROM ${table('instruments')} WHERE id = $1`,
      [id],
    );
    return rows[0] ? toConfig(rows[0]) : null;
  }

  async getByCode(code: string): Promise<InstrumentConfig | null> {
    const rows = await query<InstrumentRow>(
      `SELECT * FROM ${table('instruments')} WHERE code = $1`,
      [code],
    );
    return rows[0] ? toConfig(rows[0]) : null;
  }

  async create(input: InstrumentInput): Promise<InstrumentConfig> {
    const profile = input.profile ?? 'generic';
    const options = { ...defaultOptions(input.protocol, profile), ...(input.options ?? {}) };
    const rows = await query<InstrumentRow>(
      `INSERT INTO ${table('instruments')}
         (code, name, model, protocol, mode, host, port, profile, enabled, allowed_ips, public_endpoint, health_unit_id, options)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::jsonb)
       RETURNING *`,
      [
        input.code,
        input.name,
        input.model ?? null,
        input.protocol,
        input.mode,
        input.host ?? null,
        input.port,
        profile,
        input.enabled ?? true,
        JSON.stringify(input.allowedIps ?? []),
        input.publicEndpoint ?? null,
        input.healthUnitId ?? null,
        JSON.stringify(options),
      ],
    );
    return toConfig(rows[0]);
  }

  async update(id: string, input: Partial<InstrumentInput>): Promise<InstrumentConfig | null> {
    const existing = await this.get(id);
    if (!existing) return null;

    const protocol = input.protocol ?? existing.protocol;
    const profile = input.profile ?? existing.profile;
    const options: InstrumentOptions = {
      ...defaultOptions(protocol, profile),
      ...existing.options,
      ...(input.options ?? {}),
    };

    const rows = await query<InstrumentRow>(
      `UPDATE ${table('instruments')}
          SET name = $2,
              model = $3,
              protocol = $4,
              mode = $5,
              host = $6,
              port = $7,
              profile = $8,
              enabled = $9,
              allowed_ips = $10::jsonb,
              public_endpoint = $11,
              health_unit_id = $12,
              options = $13::jsonb,
              updated_at = now()
        WHERE id = $1
        RETURNING *`,
      [
        id,
        input.name ?? existing.name,
        input.model ?? existing.model,
        protocol,
        input.mode ?? existing.mode,
        input.host ?? existing.host,
        input.port ?? existing.port,
        profile,
        input.enabled ?? existing.enabled,
        JSON.stringify(input.allowedIps ?? existing.allowedIps),
        input.publicEndpoint !== undefined ? input.publicEndpoint : existing.publicEndpoint,
        input.healthUnitId !== undefined ? input.healthUnitId : existing.healthUnitId,
        JSON.stringify(options),
      ],
    );
    return rows[0] ? toConfig(rows[0]) : null;
  }

  async remove(id: string): Promise<boolean> {
    const result = await getPool().query(`DELETE FROM ${table('instruments')} WHERE id = $1`, [id]);
    return (result.rowCount ?? 0) > 0;
  }
}
