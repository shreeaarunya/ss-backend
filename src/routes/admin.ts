// Sign-in, and the admin panel's API.
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { handle, HttpError } from '../lib/core';
import { checkPassword, issueToken, requireAdmin } from '../lib/auth';
import { signUpload } from '../lib/uploads';
import * as admin from '../services/admin';
import * as links from '../services/connections';

export const authRoutes = Router();
const signInLimit = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-in attempts. Please wait 15 minutes.' } });

authRoutes.post('/password', signInLimit, handle(async (req, res) => {
  checkPassword(z.object({ password: z.string().min(1).max(200) }).parse(req.body).password);
  res.json({ token: issueToken() });
}));

export const adminRoutes = Router();
adminRoutes.use(requireAdmin);

const collectionLists = z.record(z.array(z.record(z.unknown())).max(5000));
const syncBody = z.object({
  docs: z.record(z.unknown()).optional(),
  counters: z.record(z.number()).optional(),
  upsert: collectionLists.optional(),
  remove: z.record(z.array(z.string().max(200)).max(5000)).optional(),
});

adminRoutes.get('/state', handle(async (_req, res) => res.json(await admin.state())));
adminRoutes.get('/changes', handle(async (req, res) => {
  const since = new Date(String(req.query.since ?? ''));
  if (Number.isNaN(since.getTime())) throw new HttpError(400, 'since must be a date and time.');
  res.json(await admin.changes(since));
}));
adminRoutes.post('/sync', handle(async (req, res) => res.json(await admin.sync(syncBody.parse(req.body) as admin.SyncBody))));
adminRoutes.post('/seed', handle(async (req, res) => res.status(201).json(await admin.seed(z.object({ data: z.record(z.unknown()) }).parse(req.body).data))));
adminRoutes.post('/uploads/sign', handle(async (_req, res) => res.json(signUpload('library'))));

// Email and WhatsApp: what is connected, real tests, and the set-up steps on Meta.
const apiUrl = (req: { protocol: string; get: (h: string) => string | undefined }) => `${req.protocol}://${req.get('host')}`;
adminRoutes.get('/connections', handle(async (req, res) => res.json(await links.connections(apiUrl(req)))));
adminRoutes.post('/connections/test', handle(async (req, res) => res.json(await links.sendTest(z.object({ channel: z.enum(['whatsapp', 'email']) }).parse(req.body).channel))));
adminRoutes.post('/connections/number', handle(async (req, res) => {
  await links.registerNumber(z.object({ pin: z.string().regex(/^\d{6}$/, 'Choose a PIN of 6 digits.') }).parse(req.body).pin);
  res.json(await links.connections(apiUrl(req)));
}));
adminRoutes.post('/connections/templates', handle(async (req, res) => {
  const result = await links.submitTemplates();
  res.json({ ...result, connections: await links.connections(apiUrl(req)) });
}));
