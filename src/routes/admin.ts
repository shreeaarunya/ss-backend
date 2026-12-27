// Sign-in and the admin panel's API.
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env, features } from '../config/env';
import { handle, HttpError } from '../lib/core';
import { checkPassword, issueToken, requireAdmin, verifyGoogle, withAdmin } from '../lib/auth';
import { signUpload } from '../lib/uploads';
import * as admin from '../services/admin';

export const authRoutes = Router();
const signInLimit = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-in attempts. Please wait 15 minutes.' } });

authRoutes.get('/config', (_req, res) => res.json({ google: features.google, googleClientId: env.GOOGLE_CLIENT_ID ?? null, password: features.password }));

authRoutes.post('/google', signInLimit, handle(async (req, res) => {
  const { credential } = z.object({ credential: z.string().min(20).max(4000) }).parse(req.body);
  const who = await verifyGoogle(credential);
  res.json({ token: issueToken(who.email, who.name), email: who.email, name: who.name });
}));

authRoutes.post('/password', signInLimit, handle(async (req, res) => {
  if (!features.password) throw new HttpError(400, 'Password sign-in is not set up.');
  const { password } = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
  if (!checkPassword(password)) throw new HttpError(401, 'That password is not right.');
  res.json({ token: issueToken('admin'), email: 'admin' });
}));

authRoutes.get('/me', requireAdmin, (req, res) => res.json({ email: withAdmin(req).admin?.sub, name: withAdmin(req).admin?.name }));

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
adminRoutes.post('/daily-summary', handle(async (_req, res) => res.json(await admin.dailySummary())));

/** Called by the host's scheduler every morning (vercel.json), with CRON_SECRET as a Bearer token. */
export const cronRoutes = Router();
cronRoutes.get('/daily', handle(async (req, res) => {
  if (!env.CRON_SECRET || req.header('authorization') !== `Bearer ${env.CRON_SECRET}`) throw new HttpError(401, 'Not allowed.');
  res.json(await admin.dailySummary());
}));
