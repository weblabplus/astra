import { env } from '../config/env';
import { closePool, getPool, table } from './pool';
import { logger } from '../logger';

/**
 * Καθαρίζει ΜΟΝΟ τα δεδομένα του astra schema (χρήσιμο για επαναλαμβανόμενες δοκιμές).
 * Δεν αγγίζει κανέναν άλλο πίνακα/schema του Neon.
 */
export async function resetAstraData(): Promise<void> {
  const pool = getPool();
  await pool.query(
    `TRUNCATE ${table('results')}, ${table('messages')}, ${table('orders')}, ${table('instruments')} CASCADE`,
  );
  logger.info(`[db] astra data reset OK (schema: ${env.schema})`);
}

async function main(): Promise<void> {
  try {
    await resetAstraData();
  } finally {
    await closePool().catch(() => undefined);
  }
}

if (require.main === module) {
  void main().catch((err) => {
    logger.error('reset failed', err);
    process.exitCode = 1;
  });
}
