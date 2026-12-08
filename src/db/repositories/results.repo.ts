import type {
  InboundResultMessage,
  PatientRef,
  ResultRecord,
  ResultRepository,
} from '../../domain/types';
import { query, table, withTransaction } from '../pool';

interface ResultRow {
  id: string;
  instrument_id: string | null;
  order_id: string | null;
  message_id: string | null;
  sample_id: string | null;
  patient: PatientRef;
  test_code: string;
  test_name: string | null;
  value: string | null;
  numeric_value: string | null;
  unit: string | null;
  ref_low: string | null;
  ref_high: string | null;
  abnormal_flag: string | null;
  status: string | null;
  observed_at: Date | null;
  received_at: Date;
  unit_id?: string | null;
  exam_code?: string | null;
  exam_name?: string | null;
  loinc_code?: string | null;
  parameter_name?: string | null;
}

function toRecord(row: ResultRow): ResultRecord {
  const num = (value: string | null) => (value === null ? null : Number(value));
  return {
    id: row.id,
    instrumentId: row.instrument_id,
    orderId: row.order_id,
    messageId: row.message_id,
    sampleId: row.sample_id,
    patient: row.patient ?? {},
    testCode: row.test_code,
    testName: row.test_name,
    value: row.value,
    numericValue: num(row.numeric_value),
    unit: row.unit,
    refLow: num(row.ref_low),
    refHigh: num(row.ref_high),
    abnormalFlag: row.abnormal_flag,
    status: row.status,
    observedAt: row.observed_at?.toISOString() ?? null,
    receivedAt: row.received_at.toISOString(),
    unitId: row.unit_id ?? null,
    examCode: row.exam_code ?? null,
    examName: row.exam_name ?? null,
    loincCode: row.loinc_code ?? null,
    parameterName: row.parameter_name ?? null,
  };
}

export class PgResultRepository implements ResultRepository {
  async saveMany(
    instrumentId: string,
    message: InboundResultMessage,
    orderId: string | null,
    messageId?: string | null,
  ): Promise<ResultRecord[]> {
    if (message.results.length === 0) return [];

    return withTransaction(async (client) => {
      const saved: ResultRecord[] = [];
      for (const result of message.results) {
        const { rows } = await client.query<ResultRow>(
          `INSERT INTO ${table('results')}
             (instrument_id, order_id, message_id, sample_id, patient, test_code, test_name,
              value, numeric_value, unit, ref_low, ref_high, abnormal_flag, status, observed_at,
              unit_id, exam_code, exam_name, loinc_code, parameter_name)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                   $16, $17, $18, $19, $20)
           RETURNING *`,
          [
            instrumentId,
            orderId,
            messageId ?? null,
            message.sampleId ?? null,
            JSON.stringify(message.patient ?? {}),
            result.testCode,
            result.testName ?? null,
            result.value ?? null,
            result.numericValue ?? null,
            result.unit ?? null,
            result.refLow ?? null,
            result.refHigh ?? null,
            result.abnormalFlag ?? null,
            result.status ?? null,
            result.observedAt ?? message.receivedAt,
            (result as { unitId?: string | null }).unitId ?? null,
            (result as { examCode?: string | null }).examCode ?? null,
            (result as { examName?: string | null }).examName ?? null,
            (result as { loincCode?: string | null }).loincCode ?? null,
            (result as { parameterName?: string | null }).parameterName ?? null,
          ],
        );
        saved.push(toRecord(rows[0]));
      }
      return saved;
    });
  }

  async list(filter: {
    instrumentId?: string;
    sampleId?: string;
    limit: number;
    offset?: number;
  }): Promise<ResultRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.instrumentId) {
      params.push(filter.instrumentId);
      conditions.push(`instrument_id = $${params.length}`);
    }
    if (filter.sampleId) {
      params.push(filter.sampleId);
      conditions.push(`sample_id = $${params.length}`);
    }
    params.push(Math.min(filter.limit, 500));
    const limitIdx = params.length;
    params.push(filter.offset ?? 0);
    const offsetIdx = params.length;

    const rows = await query<ResultRow>(
      `SELECT * FROM ${table('results')}
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY received_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
    );
    return rows.map(toRecord);
  }
}
