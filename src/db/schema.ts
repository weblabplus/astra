/**
 * DDL για το αποκλειστικό schema του astra μέσα στο υπάρχον Neon database.
 * Όλα είναι idempotent ώστε να μπορεί να τρέξει σε κάθε startup.
 */
export function schemaSql(schema: string): string {
  return `
CREATE SCHEMA IF NOT EXISTS ${schema};

CREATE TABLE IF NOT EXISTS ${schema}.instruments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  model       text,
  protocol    text NOT NULL CHECK (protocol IN ('ASTM', 'HL7')),
  mode        text NOT NULL CHECK (mode IN ('server', 'client')),
  host        text,
  port        integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  profile     text NOT NULL DEFAULT 'generic',
  enabled     boolean NOT NULL DEFAULT true,
  allowed_ips jsonb NOT NULL DEFAULT '[]'::jsonb,
  public_endpoint text,
  options     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Υπάρχοντα deployments: προσθήκη στηλών χωρίς απώλεια δεδομένων.
ALTER TABLE ${schema}.instruments
  ADD COLUMN IF NOT EXISTS allowed_ips jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE ${schema}.instruments
  ADD COLUMN IF NOT EXISTS public_endpoint text;

CREATE TABLE IF NOT EXISTS ${schema}.orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrument_id uuid REFERENCES ${schema}.instruments(id) ON DELETE SET NULL,
  order_code    text NOT NULL,
  sample_id     text NOT NULL,
  priority      text NOT NULL DEFAULT 'R' CHECK (priority IN ('R', 'S')),
  patient       jsonb NOT NULL DEFAULT '{}'::jsonb,
  tests         jsonb NOT NULL DEFAULT '[]'::jsonb,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'sent', 'failed', 'completed')),
  control_id    text,
  error         text,
  sent_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_instrument_sample_idx
  ON ${schema}.orders (instrument_id, sample_id);
CREATE INDEX IF NOT EXISTS orders_status_idx ON ${schema}.orders (status);

CREATE TABLE IF NOT EXISTS ${schema}.messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrument_id uuid REFERENCES ${schema}.instruments(id) ON DELETE SET NULL,
  direction     text NOT NULL CHECK (direction IN ('in', 'out')),
  protocol      text NOT NULL,
  mode          text,
  message_type  text,
  control_id    text,
  status        text,
  error         text,
  payload       text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_instrument_idx
  ON ${schema}.messages (instrument_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ${schema}.results (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instrument_id uuid REFERENCES ${schema}.instruments(id) ON DELETE SET NULL,
  order_id      uuid REFERENCES ${schema}.orders(id) ON DELETE SET NULL,
  message_id    uuid REFERENCES ${schema}.messages(id) ON DELETE SET NULL,
  sample_id     text,
  patient       jsonb NOT NULL DEFAULT '{}'::jsonb,
  test_code     text NOT NULL,
  test_name     text,
  value         text,
  numeric_value numeric,
  unit          text,
  ref_low       numeric,
  ref_high      numeric,
  abnormal_flag text,
  status        text,
  observed_at   timestamptz,
  received_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS results_instrument_idx
  ON ${schema}.results (instrument_id, received_at DESC);
CREATE INDEX IF NOT EXISTS results_sample_idx ON ${schema}.results (sample_id);
CREATE INDEX IF NOT EXISTS results_order_idx ON ${schema}.results (order_id);

-- ─────────────────────────────────────────────────────────────
-- Μονάδες υγείας / ιατρεία (αντιστοιχία με neon_auth."user")
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ${schema}.health_units (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid UNIQUE,              -- legacy: κύριος χρήστης (βλ. unit_users)
  code           text NOT NULL UNIQUE,     -- σύντομος κωδικός μονάδας
  name           text NOT NULL,
  vat_number     text,                     -- ΑΦΜ φορέα (ΗΔΥΚΑ)
  hdyka_unit_id  text,                     -- healthCareUnitId / userUnitId (ΗΔΥΚΑ)
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ${schema}.health_units ADD COLUMN IF NOT EXISTS vat_number text;
ALTER TABLE ${schema}.health_units ADD COLUMN IF NOT EXISTS hdyka_unit_id text;
CREATE INDEX IF NOT EXISTS health_units_hdyka_idx ON ${schema}.health_units (hdyka_unit_id);

-- Μονάδα ← πολλοί χρήστες (ένας χρήστης ανήκει σε μία μονάδα)
CREATE TABLE IF NOT EXISTS ${schema}.unit_users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id      uuid NOT NULL REFERENCES ${schema}.health_units(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL UNIQUE,
  user_name    text,
  user_email   text,
  source       text NOT NULL DEFAULT 'manual',   -- 'hdyka' | 'manual'
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS unit_users_unit_idx ON ${schema}.unit_users (unit_id);

-- ─────────────────────────────────────────────────────────────
-- Πίνακας σύνδεσης εξετάσεων: exam ↔ LOINC ↔ κωδικός αναλυτή
-- Είναι το «master» mapping που οδηγεί τόσο το worklist προς τον
-- αναλυτή όσο και την επιστροφή αποτελεσμάτων στις παραμέτρους.
-- ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ${schema}.exam_mappings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_code       text NOT NULL,           -- εσωτερικός κωδικός εξέτασης (π.χ. ΗΔΙΚΑ)
  exam_name       text NOT NULL,
  loinc_code      text NOT NULL,           -- κλειδί σύνδεσης
  analyzer_code   text,                    -- κωδικός όπως τον στέλνει ο αναλυτής
  analyzer_name   text,
  unit            text,                    -- μονάδα μέτρησης
  ref_low         numeric,
  ref_high        numeric,
  specimen        text,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (exam_code, loinc_code)
);

CREATE INDEX IF NOT EXISTS exam_mappings_loinc_idx ON ${schema}.exam_mappings (loinc_code);
CREATE INDEX IF NOT EXISTS exam_mappings_analyzer_idx ON ${schema}.exam_mappings (analyzer_code);

-- Εξετάσεις που είναι διαθέσιμες ανά μονάδα (τι μπορεί να εκτελέσει/ζητήσει)
CREATE TABLE IF NOT EXISTS ${schema}.unit_exams (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id         uuid NOT NULL REFERENCES ${schema}.health_units(id) ON DELETE CASCADE,
  exam_mapping_id uuid NOT NULL REFERENCES ${schema}.exam_mappings(id) ON DELETE CASCADE,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (unit_id, exam_mapping_id)
);

CREATE INDEX IF NOT EXISTS unit_exams_unit_idx ON ${schema}.unit_exams (unit_id);

-- Σύνδεση αναλυτή → μονάδα υγείας
ALTER TABLE ${schema}.instruments
  ADD COLUMN IF NOT EXISTS health_unit_id uuid REFERENCES ${schema}.health_units(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS instruments_unit_idx ON ${schema}.instruments (health_unit_id);

-- Αποτελέσματα: προορισμός στην μονάδα/παράμετρο (μέσω LOINC)
ALTER TABLE ${schema}.results ADD COLUMN IF NOT EXISTS unit_id uuid;
ALTER TABLE ${schema}.results ADD COLUMN IF NOT EXISTS exam_code text;
ALTER TABLE ${schema}.results ADD COLUMN IF NOT EXISTS exam_name text;
ALTER TABLE ${schema}.results ADD COLUMN IF NOT EXISTS loinc_code text;
ALTER TABLE ${schema}.results ADD COLUMN IF NOT EXISTS parameter_name text;
CREATE INDEX IF NOT EXISTS results_unit_loinc_idx ON ${schema}.results (unit_id, loinc_code);
`;
}

export function assertSafeSchemaName(schema: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`Μη έγκυρο όνομα schema: "${schema}"`);
  }
  return schema;
}
