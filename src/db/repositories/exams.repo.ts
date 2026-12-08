import type {
  ExamCatalogRepository,
  ExamMapping,
  ExamMappingInput,
  HealthUnit,
  HealthUnitInput,
  HealthUnitRepository,
  Priority,
  UnitExam,
} from '../../domain/types';
import { query, table } from '../pool';

interface ExamRow {
  id: string;
  exam_code: string;
  exam_name: string;
  loinc_code: string;
  analyzer_code: string | null;
  analyzer_name: string | null;
  unit: string | null;
  ref_low: string | null;
  ref_high: string | null;
  specimen: string | null;
  active: boolean;
}

interface UnitRow {
  id: string;
  user_id: string | null;
  code: string;
  name: string;
  active: boolean;
}

interface UnitExamRow extends ExamRow {
  unit_exam_id: string;
  unit_id: string;
  unit_exam_active: boolean;
}

function num(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function toMapping(row: ExamRow): ExamMapping {
  return {
    id: row.id,
    examCode: row.exam_code,
    examName: row.exam_name,
    loincCode: row.loinc_code,
    analyzerCode: row.analyzer_code,
    analyzerName: row.analyzer_name,
    unit: row.unit,
    refLow: num(row.ref_low),
    refHigh: num(row.ref_high),
    specimen: row.specimen,
    active: row.active,
  };
}

function toUnit(row: UnitRow): HealthUnit {
  return {
    id: row.id,
    userId: row.user_id,
    code: row.code,
    name: row.name,
    active: row.active,
  };
}

export class PgExamCatalogRepository implements ExamCatalogRepository {
  async list(filter: { query?: string; limit?: number; offset?: number } = {}): Promise<ExamMapping[]> {
    const params: unknown[] = [];
    let where = '';
    if (filter.query?.trim()) {
      params.push(`%${filter.query.trim()}%`);
      where = `WHERE exam_code ILIKE $1 OR exam_name ILIKE $1 OR loinc_code ILIKE $1 OR analyzer_code ILIKE $1`;
    }
    params.push(Math.min(filter.limit ?? 200, 1000));
    const limitIdx = params.length;
    params.push(filter.offset ?? 0);
    const rows = await query<ExamRow>(
      `SELECT * FROM ${table('exam_mappings')} ${where}
       ORDER BY exam_code ASC, loinc_code ASC
       LIMIT $${limitIdx} OFFSET $${params.length}`,
      params,
    );
    return rows.map(toMapping);
  }

  async get(id: string): Promise<ExamMapping | null> {
    const rows = await query<ExamRow>(`SELECT * FROM ${table('exam_mappings')} WHERE id = $1`, [id]);
    return rows[0] ? toMapping(rows[0]) : null;
  }

  async upsert(input: ExamMappingInput): Promise<ExamMapping> {
    const rows = await query<ExamRow>(
      `INSERT INTO ${table('exam_mappings')}
         (exam_code, exam_name, loinc_code, analyzer_code, analyzer_name, unit, ref_low, ref_high, specimen, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (exam_code, loinc_code) DO UPDATE SET
         exam_name = EXCLUDED.exam_name,
         analyzer_code = EXCLUDED.analyzer_code,
         analyzer_name = EXCLUDED.analyzer_name,
         unit = EXCLUDED.unit,
         ref_low = EXCLUDED.ref_low,
         ref_high = EXCLUDED.ref_high,
         specimen = EXCLUDED.specimen,
         active = EXCLUDED.active,
         updated_at = now()
       RETURNING *`,
      [
        input.examCode,
        input.examName,
        input.loincCode,
        input.analyzerCode ?? null,
        input.analyzerName ?? null,
        input.unit ?? null,
        input.refLow ?? null,
        input.refHigh ?? null,
        input.specimen ?? null,
        input.active ?? true,
      ],
    );
    return toMapping(rows[0]);
  }

  async remove(id: string): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `DELETE FROM ${table('exam_mappings')} WHERE id = $1 RETURNING id`,
      [id],
    );
    return rows.length > 0;
  }

  async findByLoinc(loincCode: string): Promise<ExamMapping[]> {
    const rows = await query<ExamRow>(
      `SELECT * FROM ${table('exam_mappings')} WHERE loinc_code = $1 AND active ORDER BY exam_code`,
      [loincCode],
    );
    return rows.map(toMapping);
  }

  async findByAnalyzerCode(code: string): Promise<ExamMapping[]> {
    const rows = await query<ExamRow>(
      `SELECT * FROM ${table('exam_mappings')}
        WHERE active AND (analyzer_code = $1 OR exam_code = $1)
        ORDER BY exam_code`,
      [code],
    );
    return rows.map(toMapping);
  }
}

export class PgHealthUnitRepository implements HealthUnitRepository {
  async list(): Promise<HealthUnit[]> {
    const rows = await query<UnitRow>(`SELECT * FROM ${table('health_units')} ORDER BY name ASC`);
    return rows.map(toUnit);
  }

  async get(id: string): Promise<HealthUnit | null> {
    const rows = await query<UnitRow>(`SELECT * FROM ${table('health_units')} WHERE id = $1`, [id]);
    return rows[0] ? toUnit(rows[0]) : null;
  }

  async getByUserId(userId: string): Promise<HealthUnit | null> {
    const rows = await query<UnitRow>(
      `SELECT * FROM ${table('health_units')} WHERE user_id = $1`,
      [userId],
    );
    return rows[0] ? toUnit(rows[0]) : null;
  }

  async create(input: HealthUnitInput): Promise<HealthUnit> {
    const rows = await query<UnitRow>(
      `INSERT INTO ${table('health_units')} (user_id, code, name, active)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.userId ?? null, input.code, input.name, input.active ?? true],
    );
    return toUnit(rows[0]);
  }

  async update(id: string, input: Partial<HealthUnitInput>): Promise<HealthUnit | null> {
    const rows = await query<UnitRow>(
      `UPDATE ${table('health_units')}
          SET code = COALESCE($2, code),
              name = COALESCE($3, name),
              active = COALESCE($4, active),
              user_id = COALESCE($5, user_id),
              updated_at = now()
        WHERE id = $1
        RETURNING *`,
      [id, input.code ?? null, input.name ?? null, input.active ?? null, input.userId ?? null],
    );
    return rows[0] ? toUnit(rows[0]) : null;
  }

  async remove(id: string): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `DELETE FROM ${table('health_units')} WHERE id = $1 RETURNING id`,
      [id],
    );
    return rows.length > 0;
  }

  async listExams(unitId: string): Promise<UnitExam[]> {
    const rows = await query<UnitExamRow>(
      `SELECT e.*, ue.id AS unit_exam_id, ue.unit_id, ue.active AS unit_exam_active
         FROM ${table('unit_exams')} ue
         JOIN ${table('exam_mappings')} e ON e.id = ue.exam_mapping_id
        WHERE ue.unit_id = $1
        ORDER BY e.exam_code`,
      [unitId],
    );
    return rows.map((row) => ({
      id: row.unit_exam_id,
      unitId: row.unit_id,
      active: row.unit_exam_active,
      exam: toMapping(row),
    }));
  }

  async addExam(unitId: string, examMappingId: string): Promise<UnitExam> {
    const rows = await query<UnitExamRow>(
      `WITH inserted AS (
         INSERT INTO ${table('unit_exams')} (unit_id, exam_mapping_id, active)
         VALUES ($1, $2, true)
         ON CONFLICT (unit_id, exam_mapping_id) DO UPDATE SET active = true
         RETURNING id, unit_id, exam_mapping_id, active
       )
       SELECT e.*, i.id AS unit_exam_id, i.unit_id, i.active AS unit_exam_active
         FROM inserted i
         JOIN ${table('exam_mappings')} e ON e.id = i.exam_mapping_id`,
      [unitId, examMappingId],
    );
    const row = rows[0];
    return { id: row.unit_exam_id, unitId: row.unit_id, active: row.unit_exam_active, exam: toMapping(row) };
  }

  async removeExam(unitId: string, examMappingId: string): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `DELETE FROM ${table('unit_exams')}
        WHERE unit_id = $1 AND exam_mapping_id = $2
        RETURNING id`,
      [unitId, examMappingId],
    );
    return rows.length > 0;
  }
}

export interface WorklistRow {
  order_code: string;
  sample_id: string;
  priority: Priority;
  patient: Record<string, unknown>;
  unit_id: string;
  unit_code: string;
  unit_name: string;
  exam_code: string;
  exam_name: string;
  loinc_code: string;
  analyzer_code: string | null;
  unit_of_measure: string | null;
  ref_low: string | null;
  ref_high: string | null;
}

/** Φορτώνει τις εκκρεμείς εξετάσεις της μονάδας που μπορεί να εκτελέσει ο αναλυτής. */
export class PgWorklistRepository {
  async pendingForUnit(unitId: string, instrumentId: string, limit = 200): Promise<WorklistRow[]> {
    return query<WorklistRow>(
      `SELECT o.order_code,
              o.sample_id,
              o.priority,
              o.patient,
              u.id           AS unit_id,
              u.code         AS unit_code,
              u.name         AS unit_name,
              e.exam_code,
              e.exam_name,
              e.loinc_code,
              e.analyzer_code,
              e.unit         AS unit_of_measure,
              e.ref_low,
              e.ref_high
         FROM ${table('orders')} o
         JOIN ${table('health_units')} u ON u.id = $1
         JOIN ${table('unit_exams')} ue ON ue.unit_id = u.id AND ue.active
         JOIN ${table('exam_mappings')} e ON e.id = ue.exam_mapping_id AND e.active
         CROSS JOIN LATERAL jsonb_array_elements(o.tests) AS t
        WHERE o.instrument_id = $2
          AND o.status IN ('pending', 'sent')
          AND (
            upper(coalesce(t->>'code', '')) = upper(e.exam_code)
            OR upper(coalesce(t->>'loinc', '')) = upper(e.loinc_code)
            OR upper(coalesce(t->>'code', '')) = upper(coalesce(e.analyzer_code, ''))
          )
        ORDER BY o.created_at ASC
        LIMIT $3`,
      [unitId, instrumentId, Math.min(limit, 500)],
    );
  }
}
