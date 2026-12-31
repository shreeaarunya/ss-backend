// The public website's API: no sign-in. Anything about a customer needs their private link (token).
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { normalizePhone } from '../shared/lib/utils';
import { handle } from '../lib/core';
import * as site from '../services/site';

export const publicRoutes = Router();

// Enquiries and requests: generous for real people, a wall for scripts.
const formLimit = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests from this connection. Please wait a few minutes, or call us.' } });
const hubLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please wait a minute.' } });

const phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a 10-digit mobile number, like 98765 43210.' });
    return z.NEVER;
  }
  return p;
});
const text = (max: number) => z.string().trim().max(max);
const name = z.string().trim().min(1, 'Please enter your name.').max(80);
const service = z.enum(['cctv', 'electrical', 'security']);
const source = z.enum(['website', 'google', 'instagram', 'facebook', 'whatsapp', 'referral', 'phone', 'walk-in']).catch('website');
const email = z.union([z.literal(''), z.string().trim().email('Check the email address.').max(120)]).optional();
const contact = z.object({
  name,
  phone,
  email,
  address: text(300).optional(),
  message: text(2000).optional(),
});
const count = z.number().int().min(0).max(500);

// The CCTV package builder's choices. The parts and prices that follow from them are worked out on the server.
const changes = z.record(z.string().max(40), z.number().int().min(-500).max(500)).refine((o) => Object.keys(o).length <= 40, 'Too many changes.');
const cctvKit = z.object({
  system: z.enum(['analog', 'ip']),
  cameras: z.number().int().min(1).max(32),
  channels: z.number().int().min(4).max(32),
  resolution: z.number().int().min(2).max(8),
  look: z.enum(['bullet', 'dome', 'both']),
  bullets: z.number().int().min(0).max(32),
  cableRun: z.number().min(5).max(100),
  hdd: z.number().int().min(0).max(16),
  adjust: changes,
  extras: changes,
});

const estimateBody = z.object({
  input: z.object({
    service,
    tier: z.enum(['good', 'better', 'best']),
    property: z.object({ type: z.enum(['flat', 'house', 'shop', 'office', 'school', 'commercial']), size: z.enum(['s', 'm', 'l', 'xl']), floors: z.number().int().min(1).max(20), area: z.string().trim().min(1).max(80) }),
    cctv: z.object({ indoor: count, outdoor: count, days: count }).passthrough(),
    electrical: z.object({ points: z.record(count), appliances: z.record(count) }).passthrough(),
    security: z.object({ systems: z.array(z.string()).max(10) }).passthrough(),
    coupon: text(40).optional(),
    kit: cctvKit.optional(),
  }),
  contact,
  source,
  referral: text(40).optional(),
  kind: z.enum(['estimate', 'package']).optional(),
  packageName: text(120).optional(),
});

const enquiryBody = z.object({
  kind: z.enum(['contact', 'urgent', 'business']),
  service,
  contact,
  area: z.string().trim().min(1, 'Please choose your area.').max(80),
  company: text(120).optional(),
  attachments: z.array(text(200)).max(10).optional(),
  source,
});

const ticketBody = z.object({
  name,
  phone,
  email,
  area: z.string().trim().min(1).max(80),
  service,
  category: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1, 'Please describe the problem.').max(3000),
  photo: z.string().max(2_900_000).optional(),
  reference: text(40).optional(),
});

const tokenParam = (v: string) => z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'This link is not valid.').parse(v);

publicRoutes.get('/site', handle(async (_req, res) => res.json(await site.publicSite())));
publicRoutes.get('/busy', hubLimit, handle(async (req, res) => res.json(await site.busySlots(typeof req.query.token === 'string' ? req.query.token : undefined))));
publicRoutes.get('/referral/:code', hubLimit, handle(async (req, res) => res.json(await site.lookupReferral(text(40).parse(req.params.code)))));

publicRoutes.post('/estimate', formLimit, handle(async (req, res) => res.status(201).json(await site.submitEstimate(estimateBody.parse(req.body) as unknown as Parameters<typeof site.submitEstimate>[0]))));
publicRoutes.post('/enquiry', formLimit, handle(async (req, res) => res.status(201).json(await site.submitEnquiry(enquiryBody.parse(req.body)))));
publicRoutes.post('/tickets', formLimit, handle(async (req, res) => res.status(201).json(await site.raiseTicket(ticketBody.parse(req.body)))));
publicRoutes.get('/tickets/:number', hubLimit, handle(async (req, res) => {
  const q = z.object({ number: z.string().trim().min(1).max(20), phone }).parse({ number: req.params.number, phone: req.query.phone });
  res.json(await site.findTicket(q.number, q.phone));
}));

publicRoutes.get('/hub/:token', hubLimit, handle(async (req, res) => res.json(await site.hub(tokenParam(req.params.token)))));
publicRoutes.post('/hub/:token/visit', formLimit, handle(async (req, res) => {
  const b = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: z.string().max(20) }).parse(req.body);
  res.json(await site.bookVisit(tokenParam(req.params.token), b.date, b.slot));
}));
publicRoutes.delete('/hub/:token/visit', formLimit, handle(async (req, res) => res.json(await site.cancelVisit(tokenParam(req.params.token)))));
publicRoutes.post('/hub/:token/accept', formLimit, handle(async (req, res) => {
  const b = z.object({ quoteId: z.string().max(40) }).parse(req.body);
  res.json(await site.acceptQuote(tokenParam(req.params.token), b.quoteId));
}));
publicRoutes.post('/hub/:token/payment', formLimit, handle(async (req, res) => {
  const b = z.object({ quoteId: z.string().max(40), amount: z.number().min(0).max(100_000_000) }).parse(req.body);
  res.json(await site.claimPayment(tokenParam(req.params.token), b.quoteId, b.amount));
}));
