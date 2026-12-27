// Sends alerts and customer messages: WhatsApp through the Cloud API and email through Brevo.
// Every message is also kept as a Notice, shown in Admin → Alerts with whether it went out.
import type { Notice } from '../shared/types';
import { env, features } from '../config/env';
import { logger } from './core';

/** WhatsApp wants the number with the country code and no plus sign. */
export function waNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 10 ? `91${digits}` : digits;
}

export async function sendWhatsApp(to: string, body: string): Promise<boolean> {
  if (!features.whatsapp) {
    logger.warn({ to }, 'WhatsApp is not set up (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID); message not sent');
    return false;
  }
  // Business-started messages need an approved template. The template takes the whole text as its
  // one variable; WhatsApp does not allow new lines inside variables.
  const message = env.WHATSAPP_TEMPLATE
    ? {
        type: 'template',
        template: {
          name: env.WHATSAPP_TEMPLATE,
          language: { code: env.WHATSAPP_TEMPLATE_LANG },
          components: [{ type: 'body', parameters: [{ type: 'text', text: body.replace(/\s*\n+\s*/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 1000) }] }],
        },
      }
    : { type: 'text', text: { body: body.slice(0, 4096), preview_url: true } };
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber(to), ...message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) logger.error({ status: res.status, body: await res.text().catch(() => '') }, 'WhatsApp message failed');
    return res.ok;
  } catch (err) {
    logger.error({ err }, 'WhatsApp message failed');
    return false;
  }
}

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  if (!features.email) {
    logger.warn({ to }, 'Email is not set up (BREVO_API_KEY, EMAIL_FROM); message not sent');
    return false;
  }
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY!, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sender: { email: env.EMAIL_FROM, name: env.EMAIL_FROM_NAME }, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) logger.error({ status: res.status, body: await res.text().catch(() => '') }, 'Email failed');
    return res.ok;
  } catch (err) {
    logger.error({ err }, 'Email failed');
    return false;
  }
}

/** Sends one notice and returns it with the result. Push notices are the in-app alerts: nothing to send. */
export async function deliver(n: Notice): Promise<Notice> {
  if (n.channel === 'push') return { ...n, status: 'sent' };
  if (!n.to) return { ...n, status: 'failed' };
  const ok = n.channel === 'email' ? await sendEmail(n.to, n.title, n.body) : await sendWhatsApp(n.to, n.body);
  return { ...n, status: ok ? 'sent' : 'failed' };
}

export const deliverAll = (list: Notice[]) => Promise.all(list.map(deliver));
