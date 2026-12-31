// Messages to the owner and to customers: queued, sent in the background, and followed up when
// WhatsApp reports how they got on. Also the owner's plan for the day, sent every morning.
import type { AmcContract, Lead, Notice, Quote } from '../shared/types';
import type { DBData } from '../shared/store-types';
import { summaryNumbers } from '../shared/lib/insights';
import { dailySummaryNotice, ownerEmail, route, type NewNotice } from '../shared/lib/messages';
import { phoneKey } from '../shared/lib/referrals';
import { dayKey, formatPhone, waLink } from '../shared/lib/utils';
import { missingKeys } from '../config/env';
import { logger, prisma } from '../lib/core';
import { features } from '../lib/features';
import { asNotice, deliverAll, emailInstead } from '../lib/notify';
import { settings, store } from '../lib/store';
import { explainWhatsApp, sendReply } from '../lib/whatsapp';

const save = (list: Notice[]) => Promise.all(list.map((n) => store.put('notices', n)));

/** Sends the messages now and saves how they got on. */
export async function sendNow(list: Notice[]): Promise<Notice[]> {
  if (!list.length) return [];
  const sent = await deliverAll(list, await settings());
  await save(sent);
  return sent;
}

/** The email address this customer gave another time, on an enquiry, a quotation or an AMC contract. */
async function addressOf(phone: string): Promise<string | undefined> {
  const [leads, quotes, amc] = await Promise.all([store.list<Lead>('leads', { phone }), store.list<Quote>('quotes', { phone }), store.list<AmcContract>('amc', { phone })]);
  return [...leads, ...quotes.map((q) => q.customer), ...amc.map((a) => a.customer)].find((c) => c.email)?.email;
}

/** Decides for each message whether it goes on WhatsApp or by email. */
async function plan(list: NewNotice[]): Promise<Notice[]> {
  const unknown = list.filter((n) => n.audience === 'customer' && n.channel === 'whatsapp' && n.email && !n.email.to && n.to).map((n) => n.to);
  const known = new Map(await Promise.all([...new Set(unknown)].map(async (phone) => [phone, await addressOf(phone)] as const)));
  return route(list, features(), (phone) => known.get(phone)).map(asNotice);
}

/** Saves the messages first, then sends them in the background, so the visitor never waits for WhatsApp or email. */
export async function notify(list: NewNotice[]): Promise<void> {
  const notices = await plan(list);
  await save(notices);
  sendNow(notices.filter((n) => n.status === 'sending')).catch((err) => logger.error({ err }, 'Messages could not be sent'));
}

/** After a restart: sends what was saved but had not gone out yet. */
export async function sendUnfinished(): Promise<void> {
  const rows = await prisma.item.findMany({ where: { collection: 'notices', createdAt: { gt: new Date(Date.now() - 6 * 3600_000) }, data: { path: ['status'], equals: 'sending' } } });
  if (rows.length) await sendNow(rows.map((r) => r.data as unknown as Notice));
}

// ---- WhatsApp's delivery reports and customers' replies ------------------------------------------

interface Report { id: string; status: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }
interface Incoming { from?: string; id: string; type: string; text?: { body?: string }; button?: { text?: string }; reaction?: unknown }
interface Change { statuses?: Report[]; messages?: Incoming[]; contacts?: { wa_id?: string; profile?: { name?: string } }[] }

const RANK: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3 };

async function onReport(r: Report): Promise<void> {
  const n = (await store.list<Notice>('notices', { code: r.id }))[0];
  if (!n) return;
  if (r.status === 'failed') {
    if (n.status === 'failed') return;
    const failed: Notice = { ...n, status: 'failed', error: explainWhatsApp(r.errors?.[0]) };
    await store.put('notices', failed);
    await sendNow(emailInstead([failed]));
  } else if ((RANK[r.status] ?? 0) > (RANK[n.status] ?? 0)) {
    await store.put('notices', { ...n, status: r.status as Notice['status'], error: undefined });
  }
}

/** Numbers that already got the automatic answer, so nobody gets it twice in a day. */
const answered = new Map<string, number>();

/** Nobody reads the sending number, so the owner gets the reply and the customer is told where to write. */
async function onReply(m: Incoming, name?: string): Promise<void> {
  const text = m.text?.body ?? m.button?.text;
  if (!text && m.type === 'reaction') return;
  const s = await settings();
  if (m.from && phoneKey(m.from) === phoneKey(s.ownerWhatsapp)) return;
  const lead = m.from ? (await store.list<Lead>('leads', { phone: m.from }))[0] : undefined;
  const who = lead?.name ?? name ?? (m.from ? formatPhone(m.from) : 'a customer');
  const body = `${text ?? `(sent a ${m.type})`}${m.from ? `\n${formatPhone(m.from)}` : ''}`;
  const alert = { audience: 'owner' as const, title: `WhatsApp reply from ${who}`, body, link: lead ? `/admin/enquiries/${lead.id}` : '/admin/alerts' };
  await save([asNotice({ ...alert, channel: 'push', to: 'Admin app' })]);
  if (!missingKeys.email.length) await sendNow([asNotice({ ...alert, channel: 'email', to: ownerEmail(s) })]);
  if (m.from && Date.now() - (answered.get(m.from) ?? 0) > 24 * 3600_000) {
    answered.set(m.from, Date.now());
    await sendReply(m.from, `Thank you for your message. This number only sends updates, but ${s.ownerName} has been told. To talk to us, call ${formatPhone(s.phone)} or write here: ${waLink(s.whatsapp)}`).catch(() => undefined);
  }
}

export async function onWhatsApp(body: unknown): Promise<void> {
  const entries = (body as { entry?: { changes?: { value?: Change }[] }[] }).entry ?? [];
  for (const value of entries.flatMap((e) => e.changes ?? []).map((c) => c.value ?? {})) {
    for (const r of value.statuses ?? []) await onReport(r);
    for (const m of value.messages ?? []) await onReply(m, value.contacts?.[0]?.profile?.name);
  }
}

// ---- the owner's plan for the day ------------------------------------------------------------------

/** Marks today as done. False when it already was, so two servers or a restart never send it twice. */
async function claimToday(): Promise<boolean> {
  const today = Number(dayKey().replaceAll('-', ''));
  const rows = await prisma.$queryRaw<unknown[]>`
    INSERT INTO "Counter" ("key", "value") VALUES ('dailySummary', ${today})
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value" WHERE "Counter"."value" < EXCLUDED."value"
    RETURNING "value"`;
  return rows.length > 0;
}

let timer: NodeJS.Timeout | undefined;
const HOUR = 3600_000;

/** When the next summary is due: today if the time has not passed (or only just), else tomorrow. */
export function nextSummary(time: string, now: Date): Date {
  const [h, m] = time.split(':').map(Number);
  const due = new Date(now);
  due.setHours(h || 0, m || 0, 0, 0);
  if (now.getTime() - due.getTime() > 2 * HOUR) due.setDate(due.getDate() + 1);
  return due;
}

/** Sets the timer for the next summary. Runs at the start, after each summary and when the time is changed. */
export async function planDailySummary(after = new Date()): Promise<void> {
  clearTimeout(timer);
  const s = await store.doc('settings');
  const due = s ? nextSummary(s.dailySummaryTime, after) : new Date(Date.now() + 6 * HOUR);
  timer = setTimeout(async () => {
    try {
      if (s && (await claimToday())) await sendNow(await plan([dailySummaryNotice(summaryNumbers((await store.all()) as DBData), await settings())]));
    } catch (err) {
      logger.error({ err }, 'The daily summary could not be sent');
    }
    // Three hours on, today's time has passed for sure.
    planDailySummary(new Date(due.getTime() + 3 * HOUR)).catch((err) => logger.error({ err }, 'The daily summary could not be planned'));
  }, Math.max(1000, due.getTime() - Date.now()));
}
