import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { env } from '../config/env';
import { createApiRouter, errorHandler, ApiDependencies } from './routes';

export function createApp(deps: ApiDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));

  if (env.apiKey) {
    app.use('/api', (req: Request, res: Response, next: NextFunction) => {
      if (req.path === '/health') return next();
      const provided = req.header('x-api-key');
      if (provided !== env.apiKey) {
        res.status(401).json({ error: 'Μη έγκυρο ή απόν x-api-key' });
        return;
      }
      next();
    });
  }

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'astra', time: new Date().toISOString() });
  });
  app.use('/api', createApiRouter(deps));
  app.use(errorHandler);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  return app;
}
