# ASTRA — Analyzer Connectivity Gateway

Ανεξάρτητο backend για τη **διασύνδεση του LIS με αναλυτές βιοχημικών/αιματολογικών
εξετάσεων** (π.χ. Abbott Alinity) μέσω **TCP**, με υποστήριξη **ASTM E1394** και
**HL7 v2.x (MLLP)**.

- Στέλνει **παραγγελίες/εξετάσεις** προς τον αναλυτή (order messages).
- Παραλαμβάνει **αποτελέσματα** και τα αποθηκεύει στο Neon (schema `astra`).
- Λειτουργεί και ως **SERVER** (αναμονή σύνδεσης από τον αναλυτή) και ως **CLIENT**
  (σύνδεση προς τον αναλυτή), ανά όργανο.
- Περιλαμβάνει **προσομοιωτή αναλυτή** για δοκιμές χωρίς φυσικό μηχάνημα.

> Το project είναι **πλήρως ανεξάρτητο**: δικό του `package.json`, `node_modules`,
> build και tests. Χρησιμοποιεί το ίδιο Neon database με το `medilab/backend`, αλλά
> σε **ξεχωριστό schema** (`astra`) ώστε να μην υπάρχει καμία σύγκρουση.

---

## 1. Αρχιτεκτονική

```mermaid
flowchart LR
    ANA["Αναλυτής\n(Alinity / άλλος)"] -- TCP: ASTM ή HL7/MLLP --> RT["InstrumentRuntime\n(server ή client mode)"]
    RT --> SES["AstmSession / Hl7Session\nframing, ACK/NAK, timeouts"]
    SES --> ING["IngestService\nmessage log, order matching"]
    ING --> DB[("Neon PostgreSQL\nschema: astra")]
    ORD["OrderService\n(REST API)"] --> RT
    API["Express REST API"] --> ORD
    SIM["Analyzer Simulator\n(astra-sim app)"] -. δοκιμές .-> RT
```

| Στοιχείο | Ρόλος |
| --- | --- |
| `src/protocol/astm` | ASTM E1394 codec: records, delimiters, checksum, low-level frames |
| `src/protocol/hl7` | HL7 v2 codec: segments, ORU/OML/ACK, MLLP framing |
| `src/protocol/tcp` | Sessions ανά πρωτόκολλο, αποστολή με ACK/retry, command sender |
| `src/runtime` | Ένα runtime ανά όργανο· listeners (server) ή reconnect loop (client) |
| `src/services` | Ingest αποτελεσμάτων, παραγγελίες, CRUD οργάνων |
| `src/db` | Pool, migration, repositories (PostgreSQL + in-memory) |
| `src/api` | REST API |

> Ο **Analyzer Simulator** είναι πλέον ξεχωριστή εφαρμογή στο `../astra-sim`
> ([weblabplus/astra-sim](https://github.com/weblabplus/astra-sim)) και δεν αποτελεί
> μέρος του astra. Βλ. ενότητα 7.

---

## 2. Εγκατάσταση

Απαιτείται **Node.js >= 20**.

```powershell
cd C:\Users\cosniko\Documents\vscode\weblab\medilab\astra
npm install
Copy-Item .env.example .env.local   # προαιρετικό — υπάρχει ήδη έτοιμο .env.local
npm run migrate                     # CREATE SCHEMA/TABLE IF NOT EXISTS στο Neon
npm run build
npm start                           # REST API + TCP runtimes
```

### Ρυθμίσεις (`.env.local`)

| Μεταβλητή | Default | Περιγραφή |
| --- | --- | --- |
| `ASTRA_DATABASE_URL` | — | Προαιρετικό. Αν λείπει, χρησιμοποιείται το `DATABASE_URL` από `../backend/.env.local`. |
| `ASTRA_SCHEMA` | `astra` | Schema απομόνωσης στο ίδιο Neon database. |
| `ASTRA_PORT` | `3310` | Θύρα REST API (δεν συγκρούεται με το `PORT` του medilab API). |
| `ASTRA_API_KEY` | κενό | Αν οριστεί, απαιτείται header `x-api-key` σε όλα τα `/api/*` (εκτός `/api/health`). |
| `ASTRA_AUTO_MIGRATE` | `true` | Migration στην εκκίνηση. |
| `ASTRA_LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error`. |
| `ASTRA_ACK_TIMEOUT_MS` | `10000` | Timeout αναμονής ACK. |
| `ASTRA_RECONNECT_MS` | `5000` | Επανασύνδεση σε client mode. |
| `ASTRA_FRAME_SIZE` | `240` | Μέγιστο ASTM frame payload. |
| `ASTRA_CHECKSUM` | `true` | ASTM checksum από προεπιλογή. |
| `ASTRA_DEFAULT_PROFILE` | `generic` | `generic` ή `abbott-alinity`. |

Αν δεν υπάρχει καθόλου database URL, το astra ξεκινά με **in-memory repositories**
(demo/tests) και εκτυπώνει σχετική προειδοποίηση.

---

## 3. Μοντέλο δεδομένων (`astra` schema)

| Πίνακας | Περιεχόμενο |
| --- | --- |
| `instruments` | Ρυθμίσεις αναλυτή: protocol, mode, host/port, profile, options (JSONB) |
| `orders` | Παραγγελίες προς αναλυτή: sample id, tests (JSONB), status, control id |
| `results` | Αποτελέσματα ανά εξέταση: value, unit, reference range, flags + `unit_id`/`exam_code`/`loinc_code` |
| `messages` | Πλήρες log εισερχόμενων/εξερχόμενων μηνυμάτων (audit) |
| **`health_units`** | Μονάδες υγείας / ιατρεία (`code`, `name`, `vat_number`, `hdyka_unit_id`) |
| **`unit_users`** | Μέλη: μονάδα ← πολλοί χρήστες (`user_id` μοναδικό, `source` = `hdyka`/`manual`) |
| **`exam_mappings`** | **Πίνακας σύνδεσης εξετάσεων**: `exam_code ↔ loinc_code ↔ analyzer_code` (+ μονάδα, όρια) |
| **`unit_exams`** | Ποιες εξετάσεις (`exam_mappings`) είναι διαθέσιμες σε κάθε μονάδα |

### Ροή εξετάσεων ανά μονάδα

```mermaid
flowchart LR
  ANA["Αναλυτής"] -->|"σύνδεση / αίτημα"| RT["InstrumentRuntime"]
  RT --> WL["ExamRoutingService.worklist()"]
  WL --> UE["unit_exams (μονάδα)"]
  UE --> EM["exam_mappings (LOINC)"]
  EM -->|"φορτώνονται"| ANA
  ANA -->|"ORU / R records"| ING["IngestService"]
  ING --> RS["ExamRoutingService.resolveResults()"]
  RS -->|"LOINC → exam/παράμετρος"| RES[("results + unit_id/exam_code/loinc_code")]
```

1. **Φόρτωση**: `GET /api/instruments/:id/worklist` επιστρέφει τις εκκρεμείς εξετάσεις
   **της μονάδας του αναλυτή** (μέσω `unit_exams` → `exam_mappings`), με `loinc_code`
   και `analyzer_code`. Αν δεν υπάρχουν παραγγελίες, επιστρέφεται ο κατάλογος της μονάδας.
2. **Αποτελέσματα**: κάθε αποτέλεσμα αντιστοιχίζεται με σειρά προτεραιότητας
   **LOINC του μηνύματος** (HL7 `OBX-3.3 = LN`, ASTM `R-3` 5ο component `LN`) →
   `analyzer_code` → `exam_code`, **μόνο** σε εξετάσεις που ανήκουν στη μονάδα.
   Τα μη αντιστοιχισμένα αποθηκεύονται με `loinc_code` αλλά χωρίς `exam_code`.
3. Ο αναλυτής χωρίς `health_unit_id` λειτουργεί όπως πριν (χωρίς φιλτράρισμα).

Βασικές εξετάσεις (26) γεμίζουν αυτόματα στο `exam_mappings` κατά το migration·
οι υπόλοιπες προστίθενται με `POST /api/exam-mappings` ή από το admin
(**Μονάδες υγείας** → προσθήκη από τον κατάλογο).

### Μονάδες από ΗΔΥΚΑ

Η μονάδα κάθε χρήστη διαβάζεται από τα στοιχεία φορέα του ΗΔΥΚΑ
(`public.user_efulfillment.data`) και συνδέεται απευθείας με τον χρήστη:

| Πεδίο ΗΔΥΚΑ | Χρήση |
| --- | --- |
| `organizationName` (ή `healthcareServices[0]`) | `health_units.name` |
| `afm` | `health_units.vat_number` |
| `healthCareUnitId` / `userUnitId` | `health_units.hdyka_unit_id` (+ κωδικός `HDYKA-<id>`) |

- `POST /api/units/sync` → δημιουργεί/ενημερώνει μονάδες και `unit_users`
  (`source = 'hdyka'`). Idempotent: μία μονάδα ανά `hdyka_unit_id`/ΑΦΜ.
- Μία μονάδα έχει **πολλούς χρήστες**· κάθε χρήστης ανήκει σε **μία** μονάδα
  (`unit_users.user_id` UNIQUE).
- Χειροκίνητη σύνδεση: `POST /api/units/:id/users` με `{ userId, userName, userEmail }`,
  αποσύνδεση: `DELETE /api/units/:id/users/:userId`.
- Χρήστες για ανάθεση: `GET /api/users?query=<όνομα/email>` (από `neon_auth."user"`).
- Ο συγχρονισμός τρέχει και από το admin (**Μονάδες υγείας → Συγχρονισμός από ΗΔΥΚΑ**).

Ροή κατάστασης παραγγελίας: `pending → sent → completed` (ή `failed` με `error`).
Όταν φτάσουν αποτελέσματα με `sampleId` που ταιριάζει σε ανοιχτή παραγγελία, η
παραγγελία ολοκληρώνεται αυτόματα και τα αποτελέσματα συνδέονται με `order_id`.

---

## 4. Πρωτόκολλα

### ASTM E1394

- Low-level: `ENQ` → `ACK`, frames `STX FN … ETX [C1 C2] FN CR`, `EOT` → `ACK`,
  frame numbers 1–7, checksum modulo 256, `NAK` για απόρριψη.
- Records: `H` (header/delimiters), `P` (patient), `O` (order), `R` (result),
  `C` (comment), `L` (terminator).
- Διαχωριστικά: `|` field, `\` repeat, `^` component, `&` escape (από το `H` record).
- Encoding: UTF-8 (υποστηρίζονται ελληνικοί χαρακτήρες στα ονόματα).
- Αποστολή παραγγελίας: `H/P/O…/L` σε ένα ή περισσότερα frames, με ACK ανά frame.
- Λήψη αποτελεσμάτων: συναρμολόγηση frames από `ENQ` έως `EOT`, parsing `P/O/R/C`.

### HL7 v2.x over MLLP

- Framing: `VT` + μήνυμα + `FS` + `CR`. Κάθε εισερχόμενο μήνυμα επιβεβαιώνεται
  με `ACK` (`MSA|AA|<control id>`).
- Αποτελέσματα: `ORU^R01` — `PID`, `OBR`, `OBX`, `NTE`.
- Παραγγελίες: `OML^O21` (ρυθμίζεται με `options.orderMessageType`, π.χ. `ORM^O01`).
- Απόρριψη από αναλυτή (`MSA|AE` ή `MSA|AR`) μετατρέπεται σε σφάλμα αποστολής.

### Abbott Alinity profile

Το profile `abbott-alinity` ενεργοποιεί τις γνωστές προεπιλογές της σειράς Alinity:

- ASTM E1394 με **checksum ενεργό**, frame size 240, frame numbers 1–7.
- HL7 **v2.5** με MLLP και προεπιλεγμένο order message `OML^O21`.
- Ανεξάρτητα από το profile, κάθε όργανο μπορεί να παρακάμψει οποιαδήποτε ρύθμιση
  μέσω `options` (π.χ. `checksum: false`, `orderMessageType: "ORM^O01"`).

> Για πλήρη κάλυψη συγκεκριμένου firmware/model χρειάζεται το αντίστοιχο
> **interface manual του κατασκευαστή** (sample id rules, χρήση πεδίων, optional
> segments). Το codec είναι σχεδιασμένο ώστε αυτές οι διαφορές να προστίθενται ως
> νέο profile χωρίς αλλαγή στον πυρήνα.

---

## 5. Server / Client mode

```mermaid
sequenceDiagram
    participant LIS as astra (server mode)
    participant A as Αναλυτής
    A->>LIS: TCP connect
    A->>LIS: ENQ
    LIS-->>A: ACK
    A->>LIS: STX frames (H/P/O/R/L)
    LIS-->>A: ACK per frame
    A->>LIS: EOT
    LIS-->>A: ACK
```

- **server mode**: το astra ανοίγει TCP listener (`0.0.0.0:<port>` ή το `host` του
  οργάνου) και δέχεται τη σύνδεση του αναλυτή. Ένας ενεργός αναλυτής ανά όργανο.
- **client mode**: το astra συνδέεται στο `host:port` του αναλυτή και επανασυνδέεται
  αυτόματα κάθε `reconnectMs`. Η ίδια session υποστηρίζει και αποστολή παραγγελίας
  και λήψη αποτελεσμάτων (full-duplex στο ίδιο socket).

---

## 6. REST API

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/profiles` | Διαθέσιμα profiles |
| `GET` | `/api/instruments` | Όργανα + runtime status |
| `POST` | `/api/instruments` | Δημιουργία οργάνου |
| `GET` | `/api/instruments/:id` | Ένα όργανο |
| `PATCH` | `/api/instruments/:id` | Ενημέρωση (restart runtime) |
| `DELETE` | `/api/instruments/:id` | Διαγραφή (stop runtime) |
| `POST` | `/api/instruments/:id/restart` | Επανεκκίνηση σύνδεσης |
| `GET` | `/api/orders` | Λίστα παραγγελιών (`instrumentId`, `status`, `limit`, `offset`) |
| `POST` | `/api/orders` | Δημιουργία παραγγελίας (`send: true` για άμεση αποστολή) |
| `GET` | `/api/orders/:id` | Μία παραγγελία |
| `POST` | `/api/orders/:id/send` | Αποστολή στον αναλυτή |
| `GET` | `/api/results` | Αποτελέσματα (`instrumentId`, `sampleId`) |
| `GET` | `/api/messages` | Log μηνυμάτων |
| `GET` | `/api/status` | Καταστάσεις TCP runtimes |
| `GET` | `/api/units` | Μονάδες υγείας (+ πλήθος εξετάσεων) |
| `POST` | `/api/units` | Δημιουργία μονάδας (`code`, `name`) |
| `PATCH/DELETE` | `/api/units/:id` | Ενημέρωση / διαγραφή μονάδας |
| `GET/POST` | `/api/units/:id/exams` | Εξετάσεις μονάδας / προσθήκη (`examMappingId`) |
| `DELETE` | `/api/units/:id/exams/:mappingId` | Αφαίρεση εξέτασης από μονάδα |
| `POST` | `/api/units/sync` | Συγχρονισμός μονάδων/μελών από ΗΔΥΚΑ |
| `GET/POST` | `/api/units/:id/users` | Μέλη μονάδας / σύνδεση χρήστη |
| `DELETE` | `/api/units/:id/users/:userId` | Αποσύνδεση χρήστη |
| `GET` | `/api/users?query=` | Χρήστες εφαρμογής για ανάθεση |
| `GET/POST` | `/api/exam-mappings` | Πίνακας σύνδεσης εξετάσεων (exam ↔ LOINC ↔ analyzer) |
| `GET` | `/api/instruments/:id/worklist` | Εξετάσεις προς φόρτωση στον αναλυτή |

### Παραδείγματα

```powershell
# Δημιουργία οργάνου (server mode, ASTM, Alinity profile)
Invoke-RestMethod -Uri http://localhost:3310/api/instruments -Method Post `
  -ContentType application/json -Body @'
{
  "code": "ALINITY-1",
  "name": "Abbott Alinity c1",
  "model": "Alinity c",
  "protocol": "ASTM",
  "mode": "server",
  "host": "0.0.0.0",
  "port": 5100,
  "profile": "abbott-alinity",
  "enabled": true
}
'@

# Παραγγελία + άμεση αποστολή
Invoke-RestMethod -Uri http://localhost:3310/api/orders -Method Post `
  -ContentType application/json -Body @'
{
  "instrumentId": "<instrument-id>",
  "orderCode": "ORD-1001",
  "sampleId": "S-1001",
  "priority": "R",
  "patient": { "id": "P-1", "name": "ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ" },
  "tests": [
    { "code": "GLU", "name": "Glucose" },
    { "code": "HGB", "name": "Hemoglobin" }
  ],
  "send": true
}
'@

# Αποτελέσματα ανά δείγμα
Invoke-RestMethod "http://localhost:3310/api/results?sampleId=S-1001"
```

---

## 7. Προσομοιωτής αναλυτή (ξεχωριστή εφαρμογή `astra-sim`)

Ο simulator **δεν** είναι μέρος του astra — ζει στο `../astra-sim` ως ανεξάρτητη
εφαρμογή (δικό του `package.json`, build, tests, repo).

```powershell
cd ..\astra-sim
npm install
npm run build
npm run gui:prod                 # http://localhost:3400
# development: npm run gui       # ts-node, χωρίς build
```

### Γραφικό περιβάλλον (web GUI)

Στο GUI μπορείτε να αλλάζετε protocol/mode/host/port, sample/patient, εξετάσεις,
checksum, repeat/interval και να πατάτε **Start / Send results / Stop**.
Υπάρχει live log και ένδειξη κατάστασης (idle / listening / connected / error).
Το log εμφανίζει **block-style** entries:

- **ΑΠΟΣΤΟΛΗ** — το πλήρες μήνυμα που στέλνει ο simulator (ASTM/HL7 payload)
- **ΣΗΜΑ** — `ENQ`, `ACK n`, `NAK n`, `EOT`, `FRAME n` (ASTM) ή `ACK AA` (HL7), με IN/OUT
- **ΠΑΡΑΓΓΕΛΙΑ** — εισερχόμενη παραγγελία από το LIS, με το πλήρες payload

Οι ρυθμίσεις εφαρμόζονται άμεσα· αν αλλάξει protocol/mode/host/port ενώ είναι
συνδεδεμένος, η σύνδεση σταματά και χρειάζεται νέο Start.

#### Χειροκίνητο payload & έτοιμα παραδείγματα

Ενεργοποιώντας **«Χειροκίνητο payload»** το πεδίο *Payload προς αποστολή* ανοίγει και
μπορείτε να γράψετε/επικολλήσετε ολόκληρο block:

- **ASTM**: `H`, `P`, `O`, `R`, `C`, `L` records (LF μετατρέπεται αυτόματα σε CR)
- **HL7**: πλήρες μήνυμα `MSH|...` (π.χ. `ORU^R01`)

Το payload στέλνεται **αυτούσιο**, ανεξάρτητα από τα πεδία sample/patient/εξετάσεων.

Έτοιμα παραδείγματα από το dropdown:

| Preset | Περιεχόμενο |
| --- | --- |
| ASTM — βασικά αποτελέσματα | H/P/O + GLU, HGB |
| ASTM — πολλά αποτελέσματα | 12 αποτελέσματα (πολλαπλά frames) |
| HL7 ORU^R01 — βασικό | PID/OBR + 2 OBX + NTE |
| HL7 ORU^R01 — κρίσιμη τιμή | OBX με flag `HH` και σχόλιο |

Το **handshake** (ENQ/ACK/FRAME/EOT) ελέγχεται χωριστά και αφορά ASTM· αν το
απενεργοποιήσετε, στέλνονται μόνο τα frames χωρίς ENQ/EOT.

> Το protocol του simulator πρέπει να ταιριάζει με το protocol του οργάνου στο astra
> (π.χ. HL7 payload σε όργανο ρυθμισμένο ως HL7).

 Το GUI εξυπηρετείται από το ίδιο process με endpoints:

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/` | Η σελίδα του simulator |
| `GET` | `/api/sim/status` | Κατάσταση + ρυθμίσεις |
| `POST` | `/api/sim/config` | Ενημέρωση ρυθμίσεων |
| `POST` | `/api/sim/start` | Έναρξη server/client σύνδεσης |
| `POST` | `/api/sim/stop` | Τερματισμός σύνδεσης |
| `POST` | `/api/sim/send` | Αποστολή αποτελεσμάτων |
| `GET` | `/api/sim/log?since=<id>` | Live log (`lines` για όλα, `entries` μόνο για blocks σημάτων/μηνυμάτων) |

### Headless (CLI)

```powershell
cd ..\astra-sim

# Αναλυτής που ακούει σε TCP και στέλνει αποτελέσματα όταν συνδεθεί το LIS
npm start -- --protocol astm --mode server --port 5100 `
  --sample S-1001 --patient P-1 --name "ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ" `
  --test "GLU=95:mg/dL:70,110" --test "HGB=17.2:g/dL:12,16:H"

# Αναλυτής που συνδέεται σε LIS (client mode) και στέλνει HL7 ORU
npm start -- --protocol hl7 --mode client --host 127.0.0.1 --port 5101 `
  --sample S-2001 --repeat 1
```

Ο simulator απαντά επίσης σε εισερχόμενες παραγγελίες (ACK), ώστε να δοκιμάζεται
πλήρως και η κατεύθυνση LIS → αναλυτής.

---

## 8. Δοκιμές

### Αυτόματη end-to-end δοκιμή (μία εντολή)

```powershell
npm run demo                 # build + API + ASTM/HL7 inbound + outbound order + έλεγχοι
npm run demo -- -ResetData   # καθαρίζει πρώτα τα δεδομένα του astra schema
npm run demo -- -NoBuild     # χωρίς rebuild
npm run demo -- -Cleanup     # καθαρισμός δεδομένων στο τέλος
```

Το script:

1. κάνει build και ξεκινά το API στο `:3310`,
2. καθαρίζει τυχόν παλιά `DEMO-*` όργανα και διαλέγει ελεύθερες TCP ports (5300+),
3. δημιουργεί όργανα ASTM/HL7 (server mode) και παραγγελίες,
4. στέλνει αποτελέσματα μέσω του simulator και από τα δύο πρωτόκολλα,
5. δοκιμάζει αποστολή παραγγελίας σε client mode,
6. ελέγχει ότι οι παραγγελίες έγιναν `completed`/`sent` και ότι υπάρχουν αποτελέσματα,
7. σταματά ό,τι ξεκίνησε (logs στο `astra/logs/`).

### Χειροκίνητη δοκιμή

```powershell
# Terminal 1 — API
npm start

# Terminal 2 — αναλυτής που στέλνει αποτελέσματα (client του LIS)
cd ..\astra-sim
npm start -- --protocol astm --mode client --host 127.0.0.1 --port 5100 `
  --sample S-1 --test "GLU=95:mg/dL:70,110"

# Terminal 3 — παραγγελία
Invoke-RestMethod http://localhost:3310/api/orders -Method Post -ContentType application/json -Body @'
{ "instrumentId": "<id>", "orderCode": "ORD-1", "sampleId": "S-1",
  "tests": [{ "code": "GLU" }] }
'@
```

Έλεγχος: `GET /api/status`, `GET /api/orders`, `GET /api/results`, `GET /api/messages`.

### Unit / integration tests

```powershell
npm test            # Jest: codecs, TCP end-to-end, ingest, REST API
npm run typecheck
npm run build
```

### Αντιμετώπιση προβλημάτων

| Σύμπτωμα | Αιτία / λύση |
| --- | --- |
| `HL7 ACK: timeout` ή `ASTM ENQ: timeout` | Σύνδεση σε listener **άλλου πρωτοκόλλου** (π.χ. HL7 σε port οργάνου ρυθμισμένου ASTM). Το astra καταγράφει `PROTOCOL / Protocol mismatch` στο live log. Άλλαξε protocol ή port. |
| Σύνδεση γίνεται αλλά δεν φτάνει τίποτα | Λάθος port (π.χ. port του GUI/simulator αντί του listener) ή firewall/tunnel. |
| `state: error` + `EADDRINUSE` | Άλλη διεργασία κρατά την port. |
| Μέσω ngrok βλέπεις peer `127.0.0.1` | Αναμενόμενο: το astra βλέπει τον ngrok agent. Ρύθμισε allow-list/tunnel, όχι IP αναλυτή. |

```powershell
npm run reset       # TRUNCATE μόνο των astra.results/messages/orders/instruments
```

Καλύπτονται:

- ASTM parsing/serialization, delimiters, reference ranges, frames + checksum.
- HL7 ORU/OML/ACK, MLLP framing, 5-part test ids.
- Πραγματικά TCP end-to-end και για τις δύο κατευθύνσεις και τα δύο πρωτόκολλα.
- Matching αποτελεσμάτων με παραγγελίες, REST API validation/errors.

---

## 9. Λειτουργικές σημειώσεις

- Κάθε όργανο έχει **μία ενεργή σύνδεση**. Νέα σύνδεση σε server mode τερματίζει την
  προηγούμενη.
- Όλα τα μηνύματα καταγράφονται στον πίνακα `messages` για audit/διάγνωση, μαζί με τα
  σήματα ελέγχου. Η εγγραφή γίνεται σειριακά ώστε τα CONTROL events να διατηρούν τη
  χρονική τους σειρά στο live log.
- Σε client mode γίνεται αυτόματο reconnect με backoff (σταθερό `reconnectMs`).
- Οι παραγγελίες δεν επαναλαμβάνονται αυτόματα· σε αποτυχία γίνονται `failed` με το
  σφάλμα και μπορούν να ξανασταλούν με `POST /api/orders/:id/send`.
- Το API είναι ανοιχτό μόνο αν δεν οριστεί `ASTRA_API_KEY`. Σε production ορίστε
  κλειδί και firewall στα TCP ports των αναλυτών.

## 10. Deployment (Render)

Το astra είναι έτοιμο για **Render web service** (Node) μέσω του [render.yaml](/C:/Users/cosniko/Documents/vscode/weblab/medilab/astra/render.yaml):

| Ρύθμιση | Τιμή |
| --- | --- |
| Repo | `https://github.com/weblabplus/astra` (branch `main`) |
| Build | `npm ci && npm run build` |
| Start | `npm start` |
| Health check | `/health` |
| Runtime | Node 20 |

Απαιτούμενες μεταβλητές στο Render (Secret):

- `ASTRA_DATABASE_URL` — Neon connection string (ίδιο project, schema `astra`)
- `ASTRA_API_KEY` — κλειδί για τα `/api/*` (το ίδιο πρέπει να έχει το admin app)

Προαιρετικά: `ASTRA_SCHEMA`, `ASTRA_LOG_LEVEL`, `ASTRA_DEFAULT_PROFILE`,
`ASTRA_AUTO_MIGRATE`. Η θύρα δεσμεύεται από το `PORT` που δίνει το Render.

> ⚠️ **TCP ingress:** Το Render εκθέτει μόνο HTTP(S). Οι TCP listeners των αναλυτών
> (server mode) **δεν** είναι προσβάσιμοι από το internet μέσω Render. Δείτε
> [Έκθεση TCP ports](#έκθεση-tcp-ports-αναλυτών) για τις επιλογές.

### Έκθεση TCP ports (αναλυτές)

Το Render **δεν** μπορεί να δεχθεί inbound raw TCP (μόνο HTTP/S· τα private services
είναι internal-only). Για server mode χρειάζεται host με **δημόσια IP**:

1. **VPS** (Hetzner/DO/Contabo) — το astra τρέχει εκεί· ανοίγεις τα ports στο
   firewall του provider + στο OS.
2. **On-prem** μηχάνημα στο εργαστήριο — port forwarding στο router.
3. **Tunnel** (ngrok TCP / Cloudflare Tunnel / WireGuard) — αν δεν υπάρχει δημόσια IP.

#### Βήματα (VPS, Ubuntu)

```bash
# 1) Άνοιγμα ports στο OS firewall
sudo ufw allow 5310/tcp comment 'ASTRA ASTM'
sudo ufw allow 5320/tcp comment 'ASTRA HL7'
sudo ufw status

# 2) Άνοιγμα των ίδιων ports στο firewall του cloud provider (Security Group)
#    και περιορισμός στα IP των αναλυτών, π.χ. 203.0.113.10/32
```

#### Βήματα (on-prem Windows)

```powershell
New-NetFirewallRule -DisplayName "ASTRA ASTM 5310" -Direction Inbound -Protocol TCP -LocalPort 5310 -Action Allow
New-NetFirewallRule -DisplayName "ASTRA HL7 5320"  -Direction Inbound -Protocol TCP -LocalPort 5320 -Action Allow
# Router: Port Forwarding external 5310 -> <LAN IP>:5310
```

Έλεγχος από έξω: `Test-NetConnection astra.example.com -Port 5310` (ή `nc -vz`).

#### Tunnel (ngrok) για δημόσιο TCP endpoint

Αν δεν υπάρχει δημόσια IP (π.χ. CGNAT), ο listener εκτίθεται μέσω ngrok TCP tunnel:

```powershell
cd medilab\astra
npm start                              # astra με ενεργό αναλυτή σε server mode (:5310)
npm run tunnel                         # ή: npm run tunnel -- -Port 5320
npm run tunnel -- -Status              # ενεργά tunnels
npm run tunnel -- -AllowCidr "203.0.113.10/32"   # περιορισμός πηγής στο ngrok
```

Το script:

1. ελέγχει ότι η θύρα ακούει τοπικά,
2. ξεκινά `ngrok tcp <port>` και διαβάζει το public endpoint από το local API (`:4040`),
3. τυπώνει `host:port` και τις ρυθμίσεις που χρειάζεται ο αναλυτής.

> ⚠️ Το ngrok απαιτεί **κάρτα** (χωρίς χρέωση) για TCP endpoints:
> https://dashboard.ngrok.com/settings#id-verification
> Χωρίς κάρτα επιστρέφει `ERR_NGROK_8013` (το script το εξηγεί).

**Σημαντικό για το allow-list:** μέσω tunnel το astra βλέπει ως peer τον **ngrok agent**
(`127.0.0.1`), όχι την πραγματική IP του αναλυτή. Άρα:

- Άφησε `allowedIps` κενό για εκείνον τον αναλυτή (ή βάλε `127.0.0.1`), και
- περιόρισε την πρόσβαση στο επίπεδο του tunnel (`-AllowCidr`, ngrok dashboard).

Με HL7/MLLP ισχύει το ίδιο — το tunnel μεταφέρει αδιαφανώς bytes, οπότε τα
`MSH/OBX` και τα `ACK AA` περνούν κανονικά.

Εναλλακτικές με δημόσιο TCP: VPS με Security Group, on-prem port forwarding, ή
WireGuard/Tailscale (χωρίς δημόσιο port).

### Allow-list μέσα στο astra

Εκτός από firewall, το astra φιλτράρει τις συνδέσεις. Υπάρχουν δύο επίπεδα:

1. **Ανά αναλυτή** (προτεινόμενο) — πεδίο *Ασφάλεια σύνδεσης* στη φόρμα του αναλυτή
   στο admin (`allowedIps`), ή `PATCH /api/instruments/:id` με
   `{ "allowedIps": ["203.0.113.10", "192.168.10.0/24"] }`.
2. **Global default** — `ASTRA_ALLOWED_IPS`, ισχύει μόνο όταν ο αναλυτής **δεν** έχει
   δική του λίστα.

Συμπεριφορά:

- Υποστηρίζονται μεμονωμένα IP, CIDR (IPv4/IPv6) και `*` (όλα).
- Κενή λίστα σε **όλα** τα επίπεδα = επιτρέπονται όλοι.
- Μη έγκυρη καταχώρηση απορρίπτεται με `400` και σαφές μήνυμα.
- Κάθε απόρριψη καταγράφεται στο `messages` (`messageType = CONNECTION`,
  `error = IP not allowed`) και εμφανίζεται στο live log του admin.
- Η αλλαγή εφαρμόζεται **αμέσως** (restart του runtime του αναλυτή).

Χρήσιμα endpoints: `GET /api/security` (global policy), `GET /api/instruments`
(περιλαμβάνει `allowedIps` ανά όργανο).

> 🔒 Τα ASTM/HL7 **δεν έχουν authentication**. Μην αφήνεις ανοιχτά ports χωρίς
> IP allow-list ή VPN· οποιοσδήποτε θα μπορούσε να στείλει ψεύτικα αποτελέσματα.

## 11. Επόμενα βήματα

- Εξειδικευμένα profiles ανά κατασκευαστή/firmware (βάσει interface manuals).
- Υποστήριξη ASTM order queries / `Q` records και host query mode.
- Mapping κωδικών αναλυτή → exam catalog / LOINC του medilab.
- Προαιρετικό TLS / IP allow-list για τις TCP συνδέσεις.
- Web UI παρακολούθησης (μπορεί να καταναλώσει το υπάρχον REST API).
