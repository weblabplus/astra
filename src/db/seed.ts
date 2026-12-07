import { env } from '../config/env';
import { closePool } from './pool';
import { migrate } from './migrate';
import { PgInstrumentRepository } from './repositories/instruments.repo';
import { logger } from '../logger';

/**
 * Δημιουργεί ένα demo όργανο (Abbott Alinity, server mode) αν δεν υπάρχει.
 * Χρήση: npm run seed
 */
async function main(): Promise<void> {
  try {
    await migrate();
    const repo = new PgInstrumentRepository();
    const existing = await repo.getByCode('ALINITY-1');
    if (existing) {
      logger.info(`Υπάρχει ήδη όργανο ALINITY-1 (${existing.id})`);
    } else {
      const created = await repo.create({
        code: 'ALINITY-1',
        name: 'Abbott Alinity c1',
        model: 'Alinity c',
        protocol: 'ASTM',
        mode: 'server',
        host: '0.0.0.0',
        port: 5100,
        profile: 'abbott-alinity',
        enabled: false,
      });
      logger.info(`Δημιουργήθηκε όργανο ALINITY-1 (${created.id}). Ενεργοποιήστε το με PATCH /api/instruments/${created.id}`);
    }
    logger.info(`Schema: ${env.schema}`);
  } finally {
    await closePool().catch(() => undefined);
  }
}

if (require.main === module) {
  void main().catch((err) => {
    logger.error('seed failed', err);
    process.exitCode = 1;
  });
}
