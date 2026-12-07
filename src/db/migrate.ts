import { closePool, getPool } from './pool';
import { assertSafeSchemaName, schemaSql } from './schema';
import { env } from '../config/env';
import { logger } from '../logger';

export async function migrate(schema = env.schema): Promise<void> {
  const safe = assertSafeSchemaName(schema);
  const pool = getPool();
  const sql = schemaSql(safe);
  await pool.query(sql);
  logger.info(`[db] migration OK (schema: ${safe})`);
}

async function main(): Promise<void> {
  try {
    await migrate();
    await closePool();
  } catch (err) {
    logger.error('[db] migration failed', err);
    await closePool().catch(() => undefined);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void main();
}
