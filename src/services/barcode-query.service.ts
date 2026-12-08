import type {
  BarcodeQueryExam,
  BarcodeQueryResult,
  ExamCatalogRepository,
  HealthUnitRepository,
  InstrumentConfig,
} from '../domain/types';
import { findReferralByBarcode } from '../db/repositories/barcode.repo';
import { logger } from '../logger';

export interface BarcodeLookup {
  (barcode: string): ReturnType<typeof findReferralByBarcode>;
}

/**
 * Host query: ο αναλυτής ρωτά «τι εξετάσεις έχει το barcode X;» και το astra
 * απαντά με τις εξετάσεις του παραπεμπτικού, αντιστοιχισμένες με τον κωδικό
 * που περιμένει ο αναλυτής (μέσω `exam_mappings`, κλειδί το LOINC).
 */
export class BarcodeQueryService {
  constructor(
    private readonly units: HealthUnitRepository,
    private readonly exams: ExamCatalogRepository,
    private readonly lookup: BarcodeLookup = findReferralByBarcode,
  ) {}

  async resolve(instrument: InstrumentConfig, barcode: string): Promise<BarcodeQueryResult | null> {
    const referral = await this.lookup(barcode);
    if (!referral) {
      logger.info(`[query] ${instrument.code}: barcode ${barcode} δεν βρέθηκε`);
      return null;
    }

    const unit = instrument.healthUnitId ? await this.units.get(instrument.healthUnitId) : null;
    const unitExams = unit ? (await this.units.listExams(unit.id)).filter((entry) => entry.active) : [];
    const byLoinc = new Map<string, { examCode: string; examName: string; analyzerCode: string | null; unit: string | null; refLow: number | null; refHigh: number | null }>();
    for (const entry of unitExams) {
      const exam = entry.exam;
      byLoinc.set(exam.loincCode.toUpperCase(), {
        examCode: exam.examCode,
        examName: exam.examName,
        analyzerCode: exam.analyzerCode,
        unit: exam.unit,
        refLow: exam.refLow,
        refHigh: exam.refHigh,
      });
    }

    const exams: BarcodeQueryExam[] = [];
    for (const exam of referral.exams) {
      let mapping = exam.loincCode ? byLoinc.get(exam.loincCode.toUpperCase()) : undefined;

      // Fallback στο master mapping όταν η μονάδα δεν έχει τη συγκεκριμένη εξέταση.
      if (!mapping && exam.loincCode) {
        const master = await this.exams.findByLoinc(exam.loincCode);
        if (master[0]) {
          mapping = {
            examCode: master[0].examCode,
            examName: master[0].examName,
            analyzerCode: master[0].analyzerCode,
            unit: master[0].unit,
            refLow: master[0].refLow,
            refHigh: master[0].refHigh,
          };
        }
      }

      exams.push({
        examId: exam.examId,
        examName: exam.examName,
        loincCode: exam.loincCode,
        analyzerCode: mapping?.analyzerCode ?? null,
        examCode: mapping?.examCode ?? null,
        unit: exam.unit ?? mapping?.unit ?? null,
        refLow: exam.refLow ?? mapping?.refLow ?? null,
        refHigh: exam.refHigh ?? mapping?.refHigh ?? null,
        matched: Boolean(mapping),
      });
    }

    const matched = exams.filter((exam) => exam.matched).length;
    logger.info(
      `[query] ${instrument.code}: barcode ${barcode} → ${exams.length} εξετάσεις (${matched} με κωδικό αναλυτή)` +
        (unit ? ` · μονάδα ${unit.code}` : ''),
    );

    return {
      barcode: referral.barcode,
      referralId: referral.referralId,
      visitId: referral.visitId,
      unitId: unit?.id ?? null,
      unitCode: unit?.code ?? null,
      patient: referral.patient,
      exams,
    };
  }
}
