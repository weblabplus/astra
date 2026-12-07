import type { OrderRecord, OrderRepository, OrderRequest, PatientRef, Priority, TestRequest } from '../../domain/types';
import { query, table } from '../pool';

interface OrderRow {
  id: string;
  instrument_id: string | null;
  order_code: string;
  sample_id: string;
  priority: Priority;
  patient: PatientRef;
  tests: TestRequest[];
  status: OrderRecord['status'];
  control_id: string | null;
  error: string | null;
  sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toRecord(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    instrumentId: row.instrument_id,
    orderCode: row.order_code,
    sampleId: row.sample_id,
    priority: row.priority,
    patient: row.patient ?? {},
    tests: row.tests ?? [],
    status: row.status,
    controlId: row.control_id,
    error: row.error,
    sentAt: row.sent_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PgOrderRepository implements OrderRepository {
  async create(input: OrderRequest & { instrumentId: string; controlId?: string | null }): Promise<OrderRecord> {
    const rows = await query<OrderRow>(
      `INSERT INTO ${table('orders')}
         (instrument_id, order_code, sample_id, priority, patient, tests, control_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       RETURNING *`,
      [
        input.instrumentId,
        input.orderCode,
        input.sampleId,
        input.priority ?? 'R',
        JSON.stringify(input.patient ?? {}),
        JSON.stringify(input.tests ?? []),
        input.controlId ?? null,
      ],
    );
    return toRecord(rows[0]);
  }

  async get(id: string): Promise<OrderRecord | null> {
    const rows = await query<OrderRow>(`SELECT * FROM ${table('orders')} WHERE id = $1`, [id]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async list(filter: {
    instrumentId?: string;
    status?: string;
    limit: number;
    offset?: number;
  }): Promise<OrderRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.instrumentId) {
      params.push(filter.instrumentId);
      conditions.push(`instrument_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }
    params.push(Math.min(filter.limit, 500));
    const limitIdx = params.length;
    params.push(filter.offset ?? 0);
    const offsetIdx = params.length;

    const rows = await query<OrderRow>(
      `SELECT * FROM ${table('orders')}
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY created_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
    );
    return rows.map(toRecord);
  }

  async markSent(id: string, controlId: string | null): Promise<void> {
    await query(
      `UPDATE ${table('orders')}
          SET status = 'sent', control_id = $2, error = NULL, sent_at = now(), updated_at = now()
        WHERE id = $1`,
      [id, controlId],
    );
  }

  async markFailed(id: string, error: string): Promise<void> {
    await query(
      `UPDATE ${table('orders')}
          SET status = 'failed', error = $2, updated_at = now()
        WHERE id = $1`,
      [id, error],
    );
  }

  async markCompleted(orderId: string): Promise<void> {
    await query(
      `UPDATE ${table('orders')}
          SET status = 'completed', updated_at = now()
        WHERE id = $1`,
      [orderId],
    );
  }

  async findOpenBySample(instrumentId: string, sampleId: string): Promise<OrderRecord | null> {
    const rows = await query<OrderRow>(
      `SELECT * FROM ${table('orders')}
        WHERE instrument_id = $1 AND sample_id = $2 AND status IN ('pending', 'sent')
        ORDER BY created_at DESC
        LIMIT 1`,
      [instrumentId, sampleId],
    );
    return rows[0] ? toRecord(rows[0]) : null;
  }
}
