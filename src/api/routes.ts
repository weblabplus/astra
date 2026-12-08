import { NextFunction, Request, Response, Router } from 'express';
import type {
  ExamCatalogRepository,
  ExamMappingInput,
  HealthUnitInput,
  HealthUnitRepository,
  InstrumentConfig,
  InstrumentInput,
  OrderRequest,
} from '../domain/types';
import type { ExamRoutingService } from '../services/exam-routing.service';
import type { BarcodeQueryService } from '../services/barcode-query.service';import type { InstrumentService } from '../services/instrument.service';
import { InstrumentError } from '../services/instrument.service';
import { OrderError, OrderService } from '../services/order.service';
import type { RuntimeManager } from '../runtime/runtime-manager';
import type { MessageLogRepository, OrderRepository, ResultRepository } from '../domain/types';
import { listTunnels, tunnelForPort } from '../services/tunnel.service';
import { logger } from '../logger';

export interface ApiDependencies {
  instruments: InstrumentService;
  orders: OrderService;
  orderRepo: OrderRepository;
  results: ResultRepository;
  messages: MessageLogRepository;
  runtime: RuntimeManager;
  units: HealthUnitRepository;
  exams: ExamCatalogRepository;
  routing: ExamRoutingService;
  /** Χρήστες neon_auth (προαιρετικό — μόνο με DB). */
  listUsers?: (query?: string) => Promise<Array<{ id: string; name: string | null; email: string | null }>>;
  barcodeQuery: BarcodeQueryService;
}

function asyncHandler(
  fn: (req: Request, res: Response) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

function limitOf(value: unknown, fallback = 50): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 500) : fallback;
}

function offsetOf(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createApiRouter(deps: ApiDependencies): Router {
  const router = Router();

  /** Εμπλουτίζει ένα όργανο με runtime, tunnel και το endpoint που δηλώνει ο αναλυτής. */
  async function present(instrument: InstrumentConfig) {
    const tunnels = instrument.mode === 'server' ? await listTunnels() : [];
    const tunnel = instrument.mode === 'server' ? tunnelForPort(tunnels, instrument.port) : null;
    return {
      ...instrument,
      runtime: deps.runtime.status(instrument.id)[0] ?? null,
      tunnel,
      effectiveEndpoint:
        instrument.publicEndpoint?.trim() ||
        tunnel?.publicEndpoint ||
        (instrument.mode === 'client'
          ? `${instrument.host ?? ''}:${instrument.port}`
          : `0.0.0.0:${instrument.port}`),
    };
  }

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'astra', time: new Date().toISOString() });
  });

  router.get('/profiles', (_req, res) => {
    res.json(deps.instruments.listProfiles());
  });

  /** Global default allow-list (fallback όταν ο αναλυτής δεν έχει δική του). */
  router.get('/security', (_req, res) => {
    res.json(deps.instruments.globalPolicy());
  });

  // ── Instruments ────────────────────────────────────────────
  router.get(
    '/instruments',
    asyncHandler(async (_req, res) => {
      const list = await deps.instruments.list();
      const statuses = new Map(deps.runtime.status().map((s) => [s.instrumentId, s]));
      const tunnels = await listTunnels();
      res.json(
        list.map((instrument) => {
          const tunnel = instrument.mode === 'server' ? tunnelForPort(tunnels, instrument.port) : null;
          return {
            ...instrument,
            runtime: statuses.get(instrument.id) ?? null,
            tunnel,
            effectiveEndpoint:
              instrument.publicEndpoint?.trim() ||
              tunnel?.publicEndpoint ||
              (instrument.mode === 'client'
                ? `${instrument.host ?? ''}:${instrument.port}`
                : `0.0.0.0:${instrument.port}`),
          };
        }),
      );
    }),
  );

  /** Ενεργά tunnels (ngrok) — για εμφάνιση του δημόσιου endpoint. */
  router.get(
    '/tunnels',
    asyncHandler(async (_req, res) => {
      res.json(await listTunnels(true));
    }),
  );

  router.post(
    '/instruments',
    asyncHandler(async (req, res) => {
      const created = await deps.instruments.create(req.body as InstrumentInput);
      res.status(201).json(await present(created));
    }),
  );

  router.get(
    '/instruments/:id',
    asyncHandler(async (req, res) => {
      res.json(await present(await deps.instruments.get(req.params.id)));
    }),
  );

  router.patch(
    '/instruments/:id',
    asyncHandler(async (req, res) => {
      const updated = await deps.instruments.update(req.params.id, req.body as Partial<InstrumentInput>);
      res.json(await present(updated));
    }),
  );

  router.delete(
    '/instruments/:id',
    asyncHandler(async (req, res) => {
      await deps.instruments.remove(req.params.id);
      res.status(204).send();
    }),
  );

  router.post(
    '/instruments/:id/restart',
    asyncHandler(async (req, res) => {
      await deps.instruments.restart(req.params.id);
      res.json({ ok: true, runtime: deps.runtime.status(req.params.id)[0] ?? null });
    }),
  );

  // ── Μονάδες υγείας & πίνακας σύνδεσης εξετάσεων ───────────
  router.get(
    '/units',
    asyncHandler(async (_req, res) => {
      const units = await deps.units.list();
      res.json(
        await Promise.all(
          units.map(async (unit) => {
            const [exams, members] = await Promise.all([
              deps.units.listExams(unit.id),
              deps.units.listUsers(unit.id),
            ]);
            return {
              ...unit,
              examCount: exams.filter((exam) => exam.active).length,
              members,
              memberCount: members.length,
            };
          }),
        ),
      );
    }),
  );

  /** Συγχρονισμός μονάδων/μελών από τα στοιχεία φορέα του ΗΔΥΚΑ. */
  router.post(
    '/units/sync',
    asyncHandler(async (_req, res) => {
      res.json(await deps.units.syncFromHdyka());
    }),
  );

  /** Χρήστες της εφαρμογής (neon_auth) για ανάθεση σε μονάδα. */
  router.get(
    '/users',
    asyncHandler(async (req, res) => {
      if (!deps.listUsers) {
        res.json([]);
        return;
      }
      res.json(await deps.listUsers(typeof req.query.query === 'string' ? req.query.query : undefined));
    }),
  );

  /** Μέλη μονάδας. */
  router.get(
    '/units/:id/users',
    asyncHandler(async (req, res) => {
      res.json(await deps.units.listUsers(req.params.id));
    }),
  );

  router.post(
    '/units/:id/users',
    asyncHandler(async (req, res) => {
      const input = req.body as { userId?: string; userName?: string; userEmail?: string };
      if (!input?.userId) throw new OrderError(400, 'Απαιτείται userId');
      res.status(201).json(
        await deps.units.assignUser(req.params.id, {
          userId: input.userId,
          userName: input.userName ?? null,
          userEmail: input.userEmail ?? null,
          source: 'manual',
        }),
      );
    }),
  );

  router.delete(
    '/units/:id/users/:userId',
    asyncHandler(async (req, res) => {
      const removed = await deps.units.removeUser(req.params.id, req.params.userId);
      if (!removed) throw new OrderError(404, 'Ο χρήστης δεν ανήκει στη μονάδα');
      res.status(204).send();
    }),
  );

  router.post(
    '/units',
    asyncHandler(async (req, res) => {
      const input = req.body as HealthUnitInput;
      if (!input?.code?.trim() || !input?.name?.trim()) {
        throw new OrderError(400, 'Απαιτούνται code και name για τη μονάδα');
      }
      res.status(201).json(await deps.units.create(input));
    }),
  );

  router.patch(
    '/units/:id',
    asyncHandler(async (req, res) => {
      const updated = await deps.units.update(req.params.id, req.body as Partial<HealthUnitInput>);
      if (!updated) throw new OrderError(404, `Δεν βρέθηκε μονάδα με id ${req.params.id}`);
      res.json(updated);
    }),
  );

  router.delete(
    '/units/:id',
    asyncHandler(async (req, res) => {
      const removed = await deps.units.remove(req.params.id);
      if (!removed) throw new OrderError(404, `Δεν βρέθηκε μονάδα με id ${req.params.id}`);
      res.status(204).send();
    }),
  );

  /** Εξετάσεις που έχει διαθέσιμες η μονάδα (με LOINC + κωδικό αναλυτή). */
  router.get(
    '/units/:id/exams',
    asyncHandler(async (req, res) => {
      res.json(await deps.units.listExams(req.params.id));
    }),
  );

  router.post(
    '/units/:id/exams',
    asyncHandler(async (req, res) => {
      const { examMappingId } = req.body as { examMappingId?: string };
      if (!examMappingId) throw new OrderError(400, 'Απαιτείται examMappingId');
      res.status(201).json(await deps.units.addExam(req.params.id, examMappingId));
    }),
  );

  router.delete(
    '/units/:id/exams/:examMappingId',
    asyncHandler(async (req, res) => {
      const removed = await deps.units.removeExam(req.params.id, req.params.examMappingId);
      if (!removed) throw new OrderError(404, 'Η εξέταση δεν ανήκει στη μονάδα');
      res.status(204).send();
    }),
  );

  /** Πίνακας σύνδεσης εξετάσεων (exam ↔ LOINC ↔ κωδικός αναλυτή). */
  router.get(
    '/exam-mappings',
    asyncHandler(async (req, res) => {
      res.json(
        await deps.exams.list({
          query: typeof req.query.query === 'string' ? req.query.query : undefined,
          limit: limitOf(req.query.limit, 200),
          offset: offsetOf(req.query.offset),
        }),
      );
    }),
  );

  router.post(
    '/exam-mappings',
    asyncHandler(async (req, res) => {
      const input = req.body as ExamMappingInput;
      if (!input?.examCode?.trim() || !input?.examName?.trim() || !input?.loincCode?.trim()) {
        throw new OrderError(400, 'Απαιτούνται examCode, examName και loincCode');
      }
      res.status(201).json(await deps.exams.upsert(input));
    }),
  );

  router.delete(
    '/exam-mappings/:id',
    asyncHandler(async (req, res) => {
      const removed = await deps.exams.remove(req.params.id);
      if (!removed) throw new OrderError(404, `Δεν βρέθηκε εξέταση με id ${req.params.id}`);
      res.status(204).send();
    }),
  );

  /** Εξετάσεις που πρέπει να φορτωθούν στον αναλυτή, με βάση τη μονάδα του. */
  router.get(
    '/instruments/:id/worklist',
    asyncHandler(async (req, res) => {
      const instrument = await deps.instruments.get(req.params.id);
      const items = await deps.routing.worklist(instrument);
      res.json({ instrument: instrument.code, unitId: instrument.healthUnitId, items });
    }),
  );

  /** Host query: εξετάσεις παραπεμπτικού για barcode (όπως ρωτά ο αναλυτής). */
  router.get(
    '/instruments/:id/query',
    asyncHandler(async (req, res) => {
      const barcode = typeof req.query.barcode === 'string' ? req.query.barcode.trim() : '';
      if (!barcode) throw new OrderError(400, 'Απαιτείται barcode');
      const instrument = await deps.instruments.get(req.params.id);
      const result = await deps.barcodeQuery.resolve(instrument, barcode);
      if (!result) throw new OrderError(404, `Δεν βρέθηκε παραπεμπτικό για barcode ${barcode}`);
      res.json(result);
    }),
  );

  // ── Orders ─────────────────────────────────────────────────
  router.get(
    '/orders',
    asyncHandler(async (req, res) => {
      const rows = await deps.orderRepo.list({
        instrumentId: typeof req.query.instrumentId === 'string' ? req.query.instrumentId : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        limit: limitOf(req.query.limit),
        offset: offsetOf(req.query.offset),
      });
      res.json(rows);
    }),
  );

  router.post(
    '/orders',
    asyncHandler(async (req, res) => {
      const body = req.body as OrderRequest & { instrumentId?: string; send?: boolean };
      if (!body.instrumentId) throw new OrderError(400, 'Απαιτείται instrumentId');
      const order = await deps.orders.create(body.instrumentId, body, body.send === true);
      res.status(201).json(order);
    }),
  );

  router.get(
    '/orders/:id',
    asyncHandler(async (req, res) => {
      const order = await deps.orderRepo.get(req.params.id);
      if (!order) throw new OrderError(404, `Δεν βρέθηκε παραγγελία με id ${req.params.id}`);
      res.json(order);
    }),
  );

  router.post(
    '/orders/:id/send',
    asyncHandler(async (req, res) => {
      res.json(await deps.orders.send(req.params.id));
    }),
  );

  // ── Results / messages ─────────────────────────────────────
  router.get(
    '/results',
    asyncHandler(async (req, res) => {
      res.json(
        await deps.results.list({
          instrumentId: typeof req.query.instrumentId === 'string' ? req.query.instrumentId : undefined,
          sampleId: typeof req.query.sampleId === 'string' ? req.query.sampleId : undefined,
          limit: limitOf(req.query.limit),
          offset: offsetOf(req.query.offset),
        }),
      );
    }),
  );

  router.get(
    '/messages',
    asyncHandler(async (req, res) => {
      res.json(
        await deps.messages.list({
          instrumentId: typeof req.query.instrumentId === 'string' ? req.query.instrumentId : undefined,
          limit: limitOf(req.query.limit),
          offset: offsetOf(req.query.offset),
        }),
      );
    }),
  );

  router.get(
    '/status',
    asyncHandler(async (_req, res) => {
      res.json(deps.runtime.status());
    }),
  );

  return router;
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof InstrumentError || err instanceof OrderError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof SyntaxError && 'body' in (err as object)) {
    res.status(400).json({ error: 'Μη έγκυρο JSON body' });
    return;
  }
  const message = err instanceof Error ? err.message : 'Εσωτερικό σφάλμα';
  logger.error('[api] unhandled error', err);
  res.status(500).json({ error: message });
}
