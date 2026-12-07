import type { MessageLogEntry, MessageLogRepository } from '../../domain/types';
import { query, table } from '../pool';

interface MessageRow {
  id: string;
  instrument_id: string | null;
  direction: 'in' | 'out';
  protocol: string;
  mode: string | null;
  message_type: string | null;
  control_id: string | null;
  status: string | null;
  error: string | null;
  payload: string;
  created_at: Date;
}

export class PgMessageLogRepository implements MessageLogRepository {
  async add(entry: MessageLogEntry): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO ${table('messages')}
         (instrument_id, direction, protocol, mode, message_type, control_id, status, error, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        entry.instrumentId,
        entry.direction,
        entry.protocol,
        entry.mode,
        entry.messageType,
        entry.controlId,
        entry.status,
        entry.error ?? null,
        entry.payload,
      ],
    );
    return rows[0].id;
  }

  async list(filter: {
    instrumentId?: string;
    limit: number;
    offset?: number;
  }): Promise<Array<MessageLogEntry & { id: string; createdAt: string }>> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.instrumentId) {
      params.push(filter.instrumentId);
      conditions.push(`instrument_id = $${params.length}`);
    }
    params.push(Math.min(filter.limit, 500));
    const limitIdx = params.length;
    params.push(filter.offset ?? 0);
    const offsetIdx = params.length;

    const rows = await query<MessageRow>(
      `SELECT * FROM ${table('messages')}
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY created_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
    );

    return rows.map((row) => ({
      id: row.id,
      instrumentId: row.instrument_id,
      direction: row.direction,
      protocol: row.protocol as MessageLogEntry['protocol'],
      mode: row.mode as MessageLogEntry['mode'],
      messageType: row.message_type,
      controlId: row.control_id,
      status: (row.status ?? 'ok') as MessageLogEntry['status'],
      error: row.error,
      payload: row.payload,
      createdAt: row.created_at.toISOString(),
    }));
  }
}
