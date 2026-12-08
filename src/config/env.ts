// Πρέπει να φορτωθεί πριν από οποιοδήποτε module διαβάζει process.env.
import { config } from 'dotenv';
import { resolve } from 'path';

const projectRoot = resolve(__dirname, '..', '..');

// 1) Τοπικό .env.local του astra (προαιρετικό)
config({ path: resolve(projectRoot, '.env.local'), quiet: true });
// 2) Fallback στο .env.local του υπάρχοντος backend (ίδιο Neon project)
config({ path: resolve(projectRoot, '..', 'backend', '.env.local'), quiet: true });
// 3) Τέλος, κοινό .env
config({ path: resolve(projectRoot, '.env'), quiet: true });

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return !['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase());
}

const databaseUrl = (process.env.ASTRA_DATABASE_URL || process.env.DATABASE_URL || '').trim();

/**
 * Θύρα HTTP.
 * - `ASTRA_PORT`: ρητή ρύθμιση (τοπική ανάπτυξη).
 * - Στο Render η πλατφόρμα δίνει `PORT` και απαιτεί να δεσμευτεί αυτή.
 */
function resolvePort(): number {
  const explicit = process.env.ASTRA_PORT;
  if (explicit) {
    const parsed = Number.parseInt(explicit, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  const isHosted = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID);
  if (isHosted && process.env.PORT) {
    const parsed = Number.parseInt(process.env.PORT, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 3310;
}

export const env = {
  databaseUrl,
  schema: (process.env.ASTRA_SCHEMA || 'astra').trim(),
  port: resolvePort(),
  apiKey: (process.env.ASTRA_API_KEY || '').trim(),
  autoMigrate: bool('ASTRA_AUTO_MIGRATE', true),
  logLevel: (process.env.ASTRA_LOG_LEVEL || 'info').trim().toLowerCase(),
  ackTimeoutMs: int('ASTRA_ACK_TIMEOUT_MS', 10_000),
  reconnectMs: int('ASTRA_RECONNECT_MS', 5_000),
  frameSize: int('ASTRA_FRAME_SIZE', 240),
  checksum: bool('ASTRA_CHECKSUM', true),
  defaultProfile: (process.env.ASTRA_DEFAULT_PROFILE || 'generic').trim(),
  /** Server mode: λίστα επιτρεπόμενων IP/CIDR για εισερχόμενες συνδέσεις. */
  allowedIps: (process.env.ASTRA_ALLOWED_IPS || '').trim(),
  /** Τοπικό API του ngrok για ανίχνευση δημόσιων endpoints (κενό = απενεργοποιημένο). */
  tunnelApiUrl: (process.env.ASTRA_TUNNEL_API_URL ?? 'http://127.0.0.1:4040').trim(),
} as const;

export function requireDatabaseUrl(): string {
  if (!env.databaseUrl) {
    throw new Error(
      'DATABASE_URL δεν έχει οριστεί. Ορίστε ASTRA_DATABASE_URL ή DATABASE_URL ' +
        'στο astra/.env.local (ή στο ../backend/.env.local).',
    );
  }
  return env.databaseUrl;
}
