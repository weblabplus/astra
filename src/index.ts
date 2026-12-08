import { createServer, Server } from 'http';
import { createApp } from './api/server';
import { env, requireDatabaseUrl } from './config/env';
import { closePool } from './db/pool';
import { migrate } from './db/migrate';
import { PgInstrumentRepository } from './db/repositories/instruments.repo';
import { PgMessageLogRepository } from './db/repositories/messages.repo';
import { PgOrderRepository } from './db/repositories/orders.repo';
import { PgResultRepository } from './db/repositories/results.repo';
import {
  PgExamCatalogRepository,
  PgHealthUnitRepository,
  PgWorklistRepository,
  listDirectoryUsers,
} from './db/repositories/exams.repo';
import {
  MemoryExamCatalogRepository,
  MemoryHealthUnitRepository,
  MemoryInstrumentRepository,
  MemoryMessageLogRepository,
  MemoryOrderRepository,
  MemoryResultRepository,
  MemoryWorklistRepository,
} from './db/memory';
import { RuntimeManager } from './runtime/runtime-manager';
import { IngestService } from './services/ingest.service';
import { InstrumentService } from './services/instrument.service';
import { OrderService } from './services/order.service';
import { ExamRoutingService } from './services/exam-routing.service';
import { BarcodeQueryService } from './services/barcode-query.service';
import { logger } from './logger';
import { ApiDependencies } from './api/routes';

export interface AstraApp {
  server: Server;
  runtime: RuntimeManager;
  deps: ApiDependencies;
  shutdown: () => Promise<void>;
}

function buildRepositories() {
  if (!env.databaseUrl) {
    logger.warn('DATABASE_URL δεν έχει οριστεί — χρήση in-memory repositories (μόνο για demo/tests).');
    const orders = new MemoryOrderRepository();
    const catalog = new MemoryExamCatalogRepository();
    const units = new MemoryHealthUnitRepository(catalog);
    return {
      instruments: new MemoryInstrumentRepository(),
      orders,
      results: new MemoryResultRepository(),
      messages: new MemoryMessageLogRepository(),
      exams: catalog,
      units,
      worklist: new MemoryWorklistRepository(units, orders, catalog),
      persistent: false,
    };
  }
  return {
    instruments: new PgInstrumentRepository(),
    orders: new PgOrderRepository(),
    results: new PgResultRepository(),
    messages: new PgMessageLogRepository(),
    exams: new PgExamCatalogRepository(),
    units: new PgHealthUnitRepository(),
    worklist: new PgWorklistRepository(),
    persistent: true,
  };
}

export async function startAstra(options: { port?: number; startRuntimes?: boolean } = {}): Promise<AstraApp> {
  if (env.autoMigrate && env.databaseUrl) {
    await migrate();
  }

  const repos = buildRepositories();
  const routing = new ExamRoutingService(repos.units, repos.exams, repos.worklist, repos.orders);
  const barcodeQuery = new BarcodeQueryService(repos.units, repos.exams);
  const ingest = new IngestService(repos.orders, repos.results, repos.messages, routing);
  const runtime = new RuntimeManager(repos.instruments, ingest, barcodeQuery);

  const instruments = new InstrumentService(repos.instruments, runtime);
  const orders = new OrderService(repos.orders, repos.instruments, runtime);

  const deps: ApiDependencies = {
    instruments,
    orders,
    orderRepo: repos.orders,
    results: repos.results,
    messages: repos.messages,
    runtime,
    units: repos.units,
    exams: repos.exams,
    routing,
    listUsers: repos.persistent ? listDirectoryUsers : undefined,
    barcodeQuery,
  };

  if (options.startRuntimes !== false) {
    await runtime.startAll();
  }

  const app = createApp(deps);
  const port = options.port ?? env.port;
  const server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });

  logger.info(`ASTRA API listening on http://localhost:${port} (db: ${repos.persistent ? env.schema : 'memory'})`);

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('ASTRA shutdown…');
    runtime.stopAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (repos.persistent) await closePool().catch(() => undefined);
  };

  return { server, runtime, deps, shutdown };
}

async function main(): Promise<void> {
  try {
    // Έλεγχος σύνταξης ρυθμίσεων πριν το startup.
    if (env.databaseUrl) requireDatabaseUrl();
    const app = await startAstra();
    const stop = (signal: string) => {
      logger.info(`Λήψη ${signal}`);
      void app.shutdown().then(() => process.exit(0));
    };
    process.on('SIGINT', () => stop('SIGINT'));
    process.on('SIGTERM', () => stop('SIGTERM'));
  } catch (err) {
    logger.error('Αποτυχία εκκίνησης ASTRA', err);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void main();
}

export { main };
