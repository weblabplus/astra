import type { PatientRef } from '../../domain/types';
import { query } from '../pool';

export interface BarcodeExam {
  examId: string;
  examName: string;
  loincCode: string | null;
  status: string | null;
  category: string | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
}

export interface BarcodeReferral {
  barcode: string;
  referralId: string | null;
  visitId: string | null;
  patient: PatientRef;
  doctorLegacyUid: string | null;
  referralDate: string | null;
  exams: BarcodeExam[];
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Αναζήτηση παραπεμπτικού/εξετάσεων με barcode (από το υπάρχον medilab schema).
 *
 * Το barcode μπορεί να είναι:
 * - id εξέτασης (`exam_...`)
 * - id παραπεμπτικού (`referral_...`)
 * - τιμή σε `referrals.data->>'barcode'` ή `exams.data->>'barcode'`
 */
export async function findReferralByBarcode(barcode: string): Promise<BarcodeReferral | null> {
  const code = barcode.trim();
  if (!code) return null;

  const rows = await query<{
    exam_id: string;
    exam_data: Record<string, unknown>;
    referral_id: string | null;
    referral_data: Record<string, unknown> | null;
    patient_data: Record<string, unknown> | null;
    exam_date: string | null;
    visit_id: string | null;
    visit_barcode: string | null;
  }>(
    `SELECT e.id                              AS exam_id,
            e.data                            AS exam_data,
            r.id                              AS referral_id,
            r.data                            AS referral_data,
            p.data                            AS patient_data,
            coalesce(e.data->>'examDate', r.data->>'referralDate') AS exam_date,
            v.id                              AS visit_id,
            v.data->>'sampleBarcode'          AS visit_barcode
       FROM public.exams e
       LEFT JOIN public.referrals r ON r.id = e.referral_id
       LEFT JOIN public.patients p ON p.id = e.patient_id
       LEFT JOIN public.visits v ON v.id = e.visit_id
      WHERE e.id = $1
         OR e.referral_id = $1
         OR e.visit_id = $1
         OR e.data->>'barcode' = $1
         OR r.data->>'barcode' = $1
         OR v.data->>'sampleBarcode' = $1
      ORDER BY e.created_at ASC NULLS LAST`,
    [code],
  );

  if (rows.length === 0) return null;

  const first = rows[0];
  const patientData = first.patient_data ?? {};
  const patient: PatientRef = {
    id:
      (first.exam_data?.patientId as string | undefined) ??
      (first.referral_data?.patientId as string | undefined) ??
      undefined,
    name:
      (first.referral_data?.patientName as string | undefined)?.trim() ||
      [patientData.firstName, patientData.lastName].filter(Boolean).join(' ').trim() ||
      (patientData.name as string | undefined)?.trim() ||
      undefined,
    birthDate: (patientData.birthDate as string | undefined) ?? undefined,
    sex: (patientData.sex as string | undefined) ?? undefined,
  };

  const exams: BarcodeExam[] = rows.map((row) => {
    const data = row.exam_data ?? {};
    const parameters = Array.isArray(data.parameters) ? (data.parameters as Array<Record<string, unknown>>) : [];
    const reference = parameters.find((p) => p.referenceRange || p.refLow || p.refHigh);
    return {
      examId: row.exam_id,
      examName: (data.name as string | undefined)?.trim() || row.exam_id,
      loincCode: ((data.loincCode as string | undefined) ?? '').trim() || null,
      status: (data.status as string | undefined) ?? null,
      category: (data.category as string | undefined) ?? null,
      unit: ((data.unit as string | undefined) ?? '').trim() || null,
      refLow: num(reference?.refLow),
      refHigh: num(reference?.refHigh),
    };
  });

  return {
    barcode: code,
    referralId: first.referral_id ?? null,
    visitId: first.visit_id ?? null,
    patient,
    doctorLegacyUid:
      (first.referral_data?.doctorId as string | undefined) ??
      (first.exam_data?.doctorId as string | undefined) ??
      null,
    referralDate:
      (first.referral_data?.referralDate as string | undefined) ?? first.exam_date ?? null,
    exams,
  };
}
