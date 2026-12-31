// The API server: security headers, CORS for the website, JSON bodies, routes and error handling.
import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { corsOrigins } from './config/env';
import { HttpError, logger, prisma } from './lib/core';
import { publicRoutes } from './routes/public';
import { adminRoutes, authRoutes } from './routes/admin';
import { whatsappRoutes } from './routes/whatsapp';

const errors: ErrorRequestHandler = (err, req, res, _next) => {
  void _next;
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? 'Please check the form.', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'That is too large to send. Try a smaller photo.' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read.' });
  logger.error({ err, url: req.originalUrl }, 'Unexpected error');
  return res.status(500).json({ error: 'Something went wrong on our side. Please try again, or call us.' });
};

/** The database is only asked when there is no recent answer, so the host's checks do not keep it awake. */
let reachableUntil = 0;

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: (origin, cb) => cb(null, !origin || corsOrigins.includes(origin)), maxAge: 600 }));
  app.use('/api/whatsapp', whatsappRoutes);
  // The admin panel sends whole records (and, once, all the starting content); visitors send forms.
  app.use('/api/admin', express.json({ limit: '10mb' }));
  app.use(express.json({ limit: '3mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      if (Date.now() > reachableUntil) {
        await prisma.$queryRaw`SELECT 1`;
        reachableUntil = Date.now() + 3600_000;
      }
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false, error: 'The database is not reachable.' });
    }
  });
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use(errors);
  return app;
}
