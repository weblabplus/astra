import type {
  AnalyzerWorklistItem,
  ExamCatalogRepository,
  ExamMapping,
  HealthUnit,
  HealthUnitRepository,
  InstrumentConfig,
  NormalizedResult,
  OrderRepository,
} from '../domain/types';
import { logger } from '../logger';

export interface ResolvedResult extends NormalizedResult {
  unitId: string | null;
  examCode: string | null;
  examName: string | null;
  parameterName: string | null;
}

export interface WorklistRepository {
  pendingForUnit(unitId: string, instrumentId: string, limit?: number): Promise<
    Array<{
      order_code: string;
      sample_id: string;
      priority: 'R' | 'S';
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
    }>
  >;
}

/**
 * Ροή εργασίας ανά μονάδα υγείας:
 *
 * 1. `worklist(instrument)` — φορτώνει τις εκκρεμείς εξετάσεις της μονάδας που
 *    υπάρχουν στο `unit_exams` και αντιστοιχίζονται (μέσω LOINC) στον αναλυτή.
 * 2. `resolveResults(instrument, results)` — γυρίζει κάθε αποτέλεσμα πίσω στην
 *    παράμετρο της εξέτασης της μονάδας, με κλειδί το LOINC (fallback: κωδικός αναλυτή).
 *
 * Αν ο αναλυτής δεν ανήκει σε μονάδα, δεν γίνεται φιλτράρισμα (legacy συμπεριφορά).
 */
export class ExamRoutingService {
  constructor(
    private readonly units: HealthUnitRepository,
    private readonly exams: ExamCatalogRepository,
    private readonly worklistRepo: WorklistRepository,
    private readonly orders: OrderRepository,
  ) {}

  async unitOf(instrument: InstrumentConfig): Promise<HealthUnit | null> {
    if (!instrument.healthUnitId) return null;
    return this.units.get(instrument.healthUnitId);
  }

  /** Εξετάσεις που πρέπει να φορτωθούν στον αναλυτή για την μονάδα του. */
  async worklist(instrument: InstrumentConfig): Promise<AnalyzerWorklistItem[]> {
    const unit = await this.unitOf(instrument);
    if (!unit) return [];

    const rows = await this.worklistRepo.pendingForUnit(unit.id, instrument.id);
    const seen = new Set<string>();
    const items: AnalyzerWorklistItem[] = [];

    for (const row of rows) {
      const key = `${row.order_code}:${row.exam_code}:${row.loinc_code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        unitId: row.unit_id,
        unitCode: row.unit_code,
        unitName: row.unit_name,
        orderCode: row.order_code,
        sampleId: row.sample_id,
        priority: row.priority,
        patient: (row.patient ?? {}) as AnalyzerWorklistItem['patient'],
        examCode: row.exam_code,
        examName: row.exam_name,
        loincCode: row.loinc_code,
        analyzerCode: row.analyzer_code,
        unitOfMeasure: row.unit_of_measure,
        refLow: row.ref_low === null ? null : Number(row.ref_low),
        refHigh: row.ref_high === null ? null : Number(row.ref_high),
      });
    }

    // Οι εξετάσεις της μονάδας που δεν έχουν ακόμη παραγγελία, για «άνοιγμα» στον αναλυτή.
    if (items.length === 0) {
      const unitExams = await this.units.listExams(unit.id);
      for (const entry of unitExams.filter((item) => item.active)) {
        items.push({
          unitId: unit.id,
          unitCode: unit.code,
          unitName: unit.name,
          orderCode: '',
          sampleId: '',
          priority: 'R',
          patient: {},
          examCode: entry.exam.examCode,
          examName: entry.exam.examName,
          loincCode: entry.exam.loincCode,
          analyzerCode: entry.exam.analyzerCode,
          unitOfMeasure: entry.exam.unit,
          refLow: entry.exam.refLow,
          refHigh: entry.exam.refHigh,
        });
      }
    }

    if (items.length > 0) {
      logger.info(`[routing] ${instrument.code}: ${items.length} εξετάσεις προς φόρτωση (${unit.code})`);
    }
    return items;
  }

  /**
   * Αντιστοιχίζει αποτελέσματα → εξέταση/παράμετρο της μονάδας.
   * Προτεραιότητα: LOINC του μηνύματος → analyzer_code → exam_code.
   */
  async resolveResults(
    instrument: InstrumentConfig,
    results: NormalizedResult[],
  ): Promise<ResolvedResult[]> {
    if (results.length === 0) return [];
    const unit = await this.unitOf(instrument);
    if (!unit) {
      return results.map((result) => ({
        ...result,
        unitId: null,
        examCode: null,
        examName: null,
        loincCode: result.loincCode,
        parameterName: null,
      }));
    }

    const unitExams = await this.units.listExams(unit.id);
    const byLoinc = new Map<string, ExamMapping[]>();
    const byAnalyzer = new Map<string, ExamMapping[]>();
    for (const entry of unitExams) {
      if (!entry.active) continue;
      const exam = entry.exam;
      const loincKey = exam.loincCode.toUpperCase();
      byLoinc.set(loincKey, [...(byLoinc.get(loincKey) ?? []), exam]);
      if (exam.analyzerCode) {
        const key = exam.analyzerCode.toUpperCase();
        byAnalyzer.set(key, [...(byAnalyzer.get(key) ?? []), exam]);
      }
      const codeKey = exam.examCode.toUpperCase();
      byAnalyzer.set(codeKey, [...(byAnalyzer.get(codeKey) ?? []), exam]);
    }

    const resolved: ResolvedResult[] = [];
    for (const result of results) {
      let exam: ExamMapping | null = null;
      let loinc = result.loincCode ?? null;

      if (loinc) {
        exam = byLoinc.get(loinc.toUpperCase())?.[0] ?? null;
      }
      if (!exam) {
        const key = result.testCode.toUpperCase();
        exam = byAnalyzer.get(key)?.[0] ?? null;
        if (exam && !loinc) loinc = exam.loincCode;
      }

      if (exam) {
        resolved.push({
          ...result,
          unitId: unit.id,
          examCode: exam.examCode,
          examName: exam.examName,
          loincCode: exam.loincCode,
          parameterName: exam.analyzerName ?? exam.examName,
          unit: result.unit || exam.unit || undefined,
          refLow: result.refLow ?? exam.refLow ?? undefined,
          refHigh: result.refHigh ?? exam.refHigh ?? undefined,
        });
      } else {
        resolved.push({
          ...result,
          unitId: unit.id,
          examCode: null,
          examName: null,
          loincCode: loinc ?? undefined,
          parameterName: null,
        });
      }
    }

    const matched = resolved.filter((item) => item.examCode).length;
    logger.info(
      `[routing] ${instrument.code}: ${matched}/${resolved.length} αποτελέσματα αντιστοιχίστηκαν σε εξετάσεις (${unit.code})`,
    );
    return resolved;
  }
}
