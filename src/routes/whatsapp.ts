// WhatsApp calls this address with delivery reports and customers' replies (Meta's "webhook").
import express, { Router } from 'express';
import { env } from '../config/env';
import { logger } from '../lib/core';
import { signedByMeta, webhookToken } from '../lib/whatsapp';
import { onWhatsApp } from '../services/alerts';

export const whatsappRoutes = Router();

/** Meta checks the address once, when it is saved there. */
whatsappRoutes.get('/webhook', (req, res) => {
  const ok = env.WHATSAPP_APP_SECRET && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === webhookToken;
  if (!ok) return res.sendStatus(403);
  return res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
});

// The signature covers the exact bytes, so the body is read raw here.
whatsappRoutes.post('/webhook', express.raw({ type: () => true, limit: '3mb' }), (req, res) => {
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !signedByMeta(raw, req.header('x-hub-signature-256'))) return res.sendStatus(403);
  // Answer at once: Meta repeats a report it thinks was not received.
  res.sendStatus(200);
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return undefined;
  }
  onWhatsApp(body).catch((err) => logger.error({ err }, 'A WhatsApp report could not be handled'));
  return undefined;
});
