// WhatsApp Cloud API (Meta): sending, and the set-up steps the admin panel runs for the owner.
// Business-started messages must use an approved template; the texts are in shared/lib/messages.ts.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { WA_TEMPLATES, type WaTemplate } from '../shared/lib/messages';
import { env, missingKeys } from '../config/env';
import { logger } from './core';

interface GraphError { code?: number; error_subcode?: number; message?: string; error_user_msg?: string; error_data?: { details?: string }; title?: string }

/** Meta's error numbers in words the owner can act on. */
const REASONS: Record<number, string> = {
  10: 'The WhatsApp token may not use this account. On Meta, give the system user the app and the WhatsApp account, then make a new token.',
  190: 'The WhatsApp token is wrong or has expired. Make a new one on Meta and put it in WHATSAPP_TOKEN.',
  200: 'The WhatsApp token may not use this account. On Meta, give the system user the app and the WhatsApp account, then make a new token.',
  368: 'Meta has paused this account for a policy problem. Check WhatsApp Manager.',
  130429: 'Too many messages at once. Try again in a few minutes.',
  131026: 'This number is not on WhatsApp, or cannot get business messages.',
  131030: 'This is Meta’s test number: add the receiving number to its allowed list, or use your own number.',
  131031: 'Meta has locked this WhatsApp account. Check WhatsApp Manager.',
  131042: 'Meta has no working payment method for this account. Add one in WhatsApp Manager.',
  131047: 'WhatsApp only allows free text within 24 hours of the customer’s last message.',
  131049: 'WhatsApp held this message back because the person gets many business messages. Try again tomorrow.',
  131056: 'Too many messages to this number. Try again in a few minutes.',
  132000: 'The message on Meta has different blanks from ours. Delete it in WhatsApp Manager and send it for approval again.',
  132001: 'Meta has not approved this message yet.',
  132015: 'Meta has paused this message because people reported it. Check WhatsApp Manager.',
  132016: 'Meta has switched this message off. Check WhatsApp Manager.',
  133005: 'That is not the PIN set on this number. Use the one from last time, or reset it in WhatsApp Manager.',
  133010: 'The number is not registered yet. Do that in Admin → Settings → Email and WhatsApp.',
  133016: 'Too many tries. Meta allows this again in 72 hours.',
};

export function explainWhatsApp(e?: GraphError): string {
  if (e?.code && REASONS[e.code]) return REASONS[e.code];
  if (e?.code === 100 && e.error_subcode === 33) return 'WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCOUNT_ID is wrong, or the token may not use it.';
  return e?.error_user_msg || e?.error_data?.details || e?.message || e?.title || 'WhatsApp did not accept it. Try again in a few minutes.';
}

export class WhatsAppError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

async function graph<T>(path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new WhatsAppError('WhatsApp could not be reached. Try again in a few minutes.');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: GraphError };
  if (!res.ok || data.error) {
    logger.error({ status: res.status, error: data.error, path: path.split('?')[0] }, 'WhatsApp request failed');
    throw new WhatsAppError(explainWhatsApp(data.error), data.error?.code);
  }
  return data;
}

/** WhatsApp wants the number with the country code and no plus sign. */
export function waNumber(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 10 ? `91${digits}` : digits;
}

async function send(to: string, message: object): Promise<string | undefined> {
  const r = await graph<{ messages?: { id: string }[] }>(`${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: waNumber(to), ...message });
  return r.messages?.[0]?.id;
}

/** Sends an approved template. Returns WhatsApp's id for the message. */
export const sendTemplate = (to: string, t: { name: string; params: string[] }) =>
  send(to, { type: 'template', template: { name: t.name, language: { code: env.WHATSAPP_TEMPLATE_LANG }, components: [{ type: 'body', parameters: t.params.map((text) => ({ type: 'text', text })) }] } });

/** Free text: only reaches people who wrote to us in the last 24 hours. */
export const sendReply = (to: string, body: string) => send(to, { type: 'text', text: { body } });

// ---- set-up ------------------------------------------------------------------------------------

export type TemplateState = 'approved' | 'waiting' | 'rejected' | 'paused' | 'missing';

export interface WhatsAppStatus {
  /** `test`: the number Meta lends every app. It only reaches people on its own short list. */
  number?: { display: string; name: string; registered: boolean; test: boolean };
  templates: { name: string; use: string; state: TemplateState; reason?: string }[];
  problem?: string;
}

const STATES: Record<string, TemplateState> = { APPROVED: 'approved', PENDING: 'waiting', IN_APPEAL: 'waiting', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'paused' };
const TEMPLATES: WaTemplate[] = Object.values(WA_TEMPLATES);

let live = false;
/** Customers can really be reached: the number works and Meta has approved the messages to them. */
export const whatsappLive = () => live;

export async function whatsappStatus(): Promise<WhatsAppStatus> {
  const none = TEMPLATES.map((t) => ({ name: t.name, use: t.use, state: 'missing' as TemplateState }));
  if (missingKeys.whatsapp.length) return { templates: none };
  try {
    const [n, own, t] = await Promise.all([
      graph<{ display_phone_number: string; verified_name?: string; status?: string }>(`${env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,status`),
      graph<{ data: { id: string }[] }>(`${env.WHATSAPP_ACCOUNT_ID}/phone_numbers?fields=id&limit=100`),
      graph<{ data: { name: string; status: string; language: string; rejected_reason?: string }[] }>(`${env.WHATSAPP_ACCOUNT_ID}/message_templates?fields=name,status,language,rejected_reason&limit=250`),
    ]);
    // Meta makes a test account beside the real one. Messages approved in one do not work for a number in the other.
    if (!own.data.some((x) => x.id === env.WHATSAPP_PHONE_NUMBER_ID)) {
      throw new WhatsAppError(`${n.display_phone_number} is not in the account of WHATSAPP_ACCOUNT_ID. In WhatsApp Manager, open the account that has this number and copy that account’s ID.`, 100);
    }
    const registered = n.status === 'CONNECTED';
    const test = /^test number$/i.test(n.verified_name ?? '');
    const templates = none.map((x) => {
      const found = t.data.find((y) => y.name === x.name && y.language === env.WHATSAPP_TEMPLATE_LANG);
      const reason = found?.rejected_reason && found.rejected_reason !== 'NONE' ? found.rejected_reason.toLowerCase().replaceAll('_', ' ') : undefined;
      return found ? { ...x, state: STATES[found.status] ?? 'waiting', reason } : x;
    });
    live = registered && !test && [WA_TEMPLATES.enquiry, WA_TEMPLATES.visit, WA_TEMPLATES.quotation, WA_TEMPLATES.service].every((w) => templates.find((x) => x.name === w.name)?.state === 'approved');
    return { number: { display: n.display_phone_number, name: n.verified_name ?? '', registered, test }, templates };
  } catch (e) {
    // A wrong key stops everything; a passing network problem changes nothing.
    if (e instanceof WhatsAppError && e.code) live = false;
    return { templates: none, problem: (e as Error).message };
  }
}

/** Without this, Meta sends no delivery reports or replies for the account. Repeating it does no harm. */
const subscribe = () => graph(`${env.WHATSAPP_ACCOUNT_ID}/subscribed_apps`, {}).catch(() => undefined);

/** Connects the number to the API. The PIN becomes the number's two-step verification PIN. */
export async function registerNumber(pin: string): Promise<void> {
  await graph(`${env.WHATSAPP_PHONE_NUMBER_ID}/register`, { messaging_product: 'whatsapp', pin });
  await subscribe();
}

/** Sends the messages that Meta does not have yet for approval. Returns what went wrong, by name. */
export async function submitTemplates(): Promise<{ sent: number; problems: string[] }> {
  const { templates, problem } = await whatsappStatus();
  if (problem) throw new WhatsAppError(problem);
  const todo = TEMPLATES.filter((t) => templates.find((x) => x.name === t.name)?.state === 'missing');
  const problems: string[] = [];
  // The number may have been connected on Meta's own pages.
  await subscribe();
  for (const t of todo) {
    try {
      await graph(`${env.WHATSAPP_ACCOUNT_ID}/message_templates`, {
        name: t.name, language: env.WHATSAPP_TEMPLATE_LANG, category: 'UTILITY', components: [{ type: 'BODY', text: t.body, example: { body_text: [t.example] } }],
      });
    } catch (e) {
      problems.push(`${t.use}: ${(e as Error).message}`);
    }
  }
  return { sent: todo.length - problems.length, problems };
}

// ---- delivery reports and replies (the webhook) --------------------------------------------------

/** Pasted into Meta next to the web address, so only this server can answer for it. */
export const webhookToken = createHash('sha256').update(`whatsapp-webhook:${env.JWT_SECRET}`).digest('hex').slice(0, 32);

export function signedByMeta(raw: Buffer, signature?: string): boolean {
  if (!env.WHATSAPP_APP_SECRET || !signature?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', env.WHATSAPP_APP_SECRET).update(raw).digest();
  const given = Buffer.from(signature.slice(7), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
