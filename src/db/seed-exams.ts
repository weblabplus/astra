import { getPool, table } from './pool';

export interface BasicExam {
  examCode: string;
  examName: string;
  loincCode: string;
  analyzerCode: string;
  unit: string;
  refLow?: number;
  refHigh?: number;
  specimen?: string;
}

/**
 * Βασικές εξετάσεις για τον πίνακα σύνδεσης `astra.exam_mappings`.
 * Ο χρήστης προσθέτει τις υπόλοιπες (ίδιο exam_code/loinc_code = idempotent).
 */
export const BASIC_EXAMS: BasicExam[] = [
  { examCode: 'GLU', examName: 'Γλυκόζη (Glucose)', loincCode: '2345-7', analyzerCode: 'GLU', unit: 'mg/dL', refLow: 70, refHigh: 110, specimen: 'Ορός' },
  { examCode: 'HGB', examName: 'Αιμοσφαιρίνη (Hemoglobin)', loincCode: '718-7', analyzerCode: 'HGB', unit: 'g/dL', refLow: 12, refHigh: 16, specimen: 'Αίμα ολικό' },
  { examCode: 'HCT', examName: 'Αιματοκρίτης (Hematocrit)', loincCode: '4544-3', analyzerCode: 'HCT', unit: '%', refLow: 36, refHigh: 46, specimen: 'Αίμα ολικό' },
  { examCode: 'WBC', examName: 'Λευκά αιμοσφαίρια (WBC)', loincCode: '6690-2', analyzerCode: 'WBC', unit: '10^3/uL', refLow: 4, refHigh: 11, specimen: 'Αίμα ολικό' },
  { examCode: 'PLT', examName: 'Αιμοπετάλια (Platelets)', loincCode: '777-3', analyzerCode: 'PLT', unit: '10^3/uL', refLow: 150, refHigh: 400, specimen: 'Αίμα ολικό' },
  { examCode: 'NEUT', examName: 'Ουδετερόφιλα (Neutrophils)', loincCode: '751-8', analyzerCode: 'NEUT', unit: '%', refLow: 40, refHigh: 75, specimen: 'Αίμα ολικό' },
  { examCode: 'LYMPH', examName: 'Λεμφοκύτταρα (Lymphocytes)', loincCode: '731-0', analyzerCode: 'LYMPH', unit: '%', refLow: 20, refHigh: 45, specimen: 'Αίμα ολικό' },
  { examCode: 'K', examName: 'Κάλιο (Potassium)', loincCode: '2823-3', analyzerCode: 'K', unit: 'mmol/L', refLow: 3.5, refHigh: 5.1, specimen: 'Ορός' },
  { examCode: 'NA', examName: 'Νάτριο (Sodium)', loincCode: '2951-2', analyzerCode: 'NA', unit: 'mmol/L', refLow: 135, refHigh: 145, specimen: 'Ορός' },
  { examCode: 'CL', examName: 'Χλώριο (Chloride)', loincCode: '2075-0', analyzerCode: 'CL', unit: 'mmol/L', refLow: 98, refHigh: 107, specimen: 'Ορός' },
  { examCode: 'CA', examName: 'Ασβέστιο (Calcium)', loincCode: '17861-6', analyzerCode: 'CA', unit: 'mg/dL', refLow: 8.6, refHigh: 10.3, specimen: 'Ορός' },
  { examCode: 'PHOS', examName: 'Φώσφορος (Phosphorus)', loincCode: '2777-1', analyzerCode: 'PHOS', unit: 'mg/dL', refLow: 2.5, refHigh: 4.5, specimen: 'Ορός' },
  { examCode: 'CREA', examName: 'Κρεατινίνη (Creatinine)', loincCode: '2160-0', analyzerCode: 'CREA', unit: 'mg/dL', refLow: 0.6, refHigh: 1.2, specimen: 'Ορός' },
  { examCode: 'UREA', examName: 'Ουρία (Urea)', loincCode: '3094-0', analyzerCode: 'UREA', unit: 'mg/dL', refLow: 15, refHigh: 40, specimen: 'Ορός' },
  { examCode: 'ALT', examName: 'ALT (SGPT)', loincCode: '1742-6', analyzerCode: 'ALT', unit: 'U/L', refLow: 5, refHigh: 45, specimen: 'Ορός' },
  { examCode: 'AST', examName: 'AST (SGOT)', loincCode: '1920-8', analyzerCode: 'AST', unit: 'U/L', refLow: 5, refHigh: 40, specimen: 'Ορός' },
  { examCode: 'ALP', examName: 'Αλκαλική φωσφατάση (ALP)', loincCode: '6768-6', analyzerCode: 'ALP', unit: 'U/L', refLow: 40, refHigh: 130, specimen: 'Ορός' },
  { examCode: 'TBIL', examName: 'Ολική χολερυθρίνη (Total bilirubin)', loincCode: '1975-2', analyzerCode: 'TBIL', unit: 'mg/dL', refLow: 0.2, refHigh: 1.2, specimen: 'Ορός' },
  { examCode: 'ALB', examName: 'Αλβουμίνη (Albumin)', loincCode: '1751-7', analyzerCode: 'ALB', unit: 'g/dL', refLow: 3.5, refHigh: 5.2, specimen: 'Ορός' },
  { examCode: 'ALB', examName: 'Αλβουμίνη ορού (Albumin serum)', loincCode: '103577-3', analyzerCode: 'ALB', unit: 'g/dL', refLow: 3.5, refHigh: 5.2, specimen: 'Ορός' },
  { examCode: 'TP', examName: 'Ολική πρωτεΐνη (Total protein)', loincCode: '2885-2', analyzerCode: 'TP', unit: 'g/dL', refLow: 6, refHigh: 8.3, specimen: 'Ορός' },
  { examCode: 'CK', examName: 'Κρεατινική κινάση (CK)', loincCode: '2157-6', analyzerCode: 'CK', unit: 'U/L', refLow: 30, refHigh: 200, specimen: 'Ορός' },
  { examCode: 'LDH', examName: 'LDH', loincCode: '2532-0', analyzerCode: 'LDH', unit: 'U/L', refLow: 120, refHigh: 246, specimen: 'Ορός' },
  { examCode: 'CRP', examName: 'CRP (C-reactive protein)', loincCode: '1988-5', analyzerCode: 'CRP', unit: 'mg/L', refHigh: 5, specimen: 'Ορός' },
  { examCode: 'TSH', examName: 'TSH', loincCode: '3016-3', analyzerCode: 'TSH', unit: 'uIU/mL', refLow: 0.4, refHigh: 4, specimen: 'Ορός' },
  { examCode: 'FT4', examName: 'Ελεύθερη Τ4 (Free T4)', loincCode: '3024-7', analyzerCode: 'FT4', unit: 'ng/dL', refLow: 0.8, refHigh: 1.8, specimen: 'Ορός' },
  { examCode: 'INR', examName: 'INR (Prothrombin time)', loincCode: '6301-6', analyzerCode: 'INR', unit: 'ratio', refLow: 0.8, refHigh: 1.2, specimen: 'Πλάσμα' },
];

/** Idempotent seed: προσθέτει όσες λείπουν, δεν αλλάζει υπάρχουσες. */
export async function seedBasicExams(schemaIndependent = false): Promise<number> {
  const pool = getPool();
  let inserted = 0;
  for (const exam of BASIC_EXAMS) {
    const result = await pool.query(
      `INSERT INTO ${table('exam_mappings')}
         (exam_code, exam_name, loinc_code, analyzer_code, analyzer_name, unit, ref_low, ref_high, specimen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (exam_code, loinc_code) DO NOTHING`,
      [
        exam.examCode,
        exam.examName,
        exam.loincCode,
        exam.analyzerCode,
        exam.examName,
        exam.unit,
        exam.refLow ?? null,
        exam.refHigh ?? null,
        exam.specimen ?? null,
      ],
    );
    inserted += result.rowCount ?? 0;
  }
  if (schemaIndependent) return inserted;
  return inserted;
}
