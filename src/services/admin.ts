// The admin panel's data. The panel runs the business actions itself (the same code as the preview)
// and sends what changed in one batch; new messages in that batch are sent out from here.
import type { Notice, Settings } from '../shared/types';
import type { DBData } from '../shared/store-types';
import { summaryNumbers } from '../shared/lib/insights';
import { dailySummaryText } from '../shared/lib/messages';
import { uid } from '../shared/lib/utils';
import { env, features } from '../config/env';
import { HttpError, nowIso, prisma } from '../lib/core';
import { COLLECTIONS, DOCS, store, type Collection, type DocKey } from '../lib/store';
import { deliverAll } from '../lib/notify';
import { deletePhotos } from '../lib/uploads';

export interface SyncBody {
  docs?: Partial<Record<DocKey, unknown>>;
  counters?: Record<string, number>;
  upsert?: Partial<Record<Collection, object[]>>;
  remove?: Partial<Record<Collection, string[]>>;
}

export async function state() {
  return { data: await store.all(), at: nowIso(), features };
}

/** What changed since the panel last looked, e.g. enquiries that came in from the website. */
export async function changes(since: Date) {
  const at = nowIso();
  const [docs, rows, counters] = await Promise.all([store.docs(since), prisma.item.findMany({ where: { updatedAt: { gt: since } } }), store.counters()]);
  const items: Partial<Record<Collection, unknown[]>> = {};
  for (const r of rows) (items[r.collection as Collection] ??= []).push(r.data);
  return { at, docs, items, counters };
}

/** The owner caused these himself (for example, he booked the visit), so they are not sent to him. */
const ownNotice = (n: Notice) => n.audience === 'owner' && n.read;

export async function sync(body: SyncBody) {
  for (const c of [...Object.keys(body.upsert ?? {}), ...Object.keys(body.remove ?? {})]) {
    if (!(COLLECTIONS as readonly string[]).includes(c)) throw new HttpError(400, `Unknown kind of record: ${c}`);
  }
  for (const k of Object.keys(body.docs ?? {})) if (!(DOCS as readonly string[]).includes(k)) throw new HttpError(400, `Unknown setting: ${k}`);

  const incoming = (body.upsert?.notices ?? []) as Notice[];
  const known = await store.ids('notices', incoming.map((n) => n.id));
  const fresh = incoming.filter((n) => !known.has(n.id) && !ownNotice(n));

  await prisma.$transaction(async (tx) => {
    for (const [key, value] of Object.entries(body.docs ?? {})) await store.putDoc(key as DocKey, value, tx);
    if (body.counters) await store.raiseCounters(body.counters, tx);
    for (const [c, items] of Object.entries(body.upsert ?? {})) for (const item of items ?? []) await store.put(c as Collection, item, tx);
    for (const [c, ids] of Object.entries(body.remove ?? {})) await store.remove(c as Collection, ids ?? [], tx);
  }, { timeout: 30_000 });

  // Photos removed from the library are deleted from Cloudinary too.
  await deletePhotos((body.remove?.media ?? []).filter((id) => id.startsWith(`${env.CLOUDINARY_FOLDER}/`)));

  const sent = await deliverAll(fresh);
  await Promise.all(sent.map((n) => store.put('notices', n)));
  return { at: nowIso(), notices: sent };
}

/** First sign-in on an empty database: the panel sends the starting content (and, if wanted, the sample records). */
export async function seed(data: Partial<DBData>) {
  if ((await store.count()) > 0 || (await store.doc('settings'))) throw new HttpError(409, 'The database already has data, so it was not set up again.');
  if (!data.settings || !data.site || !data.estimator) throw new HttpError(400, 'The starting content is incomplete.');
  await prisma.$transaction(async (tx) => {
    for (const key of DOCS) if (data[key] !== undefined) await store.putDoc(key, data[key], tx);
    if (data.counters) await store.raiseCounters(data.counters, tx);
    for (const c of COLLECTIONS) await store.putMany(c, (data[c] as object[] | undefined) ?? [], tx);
  }, { timeout: 60_000 });
  return { ok: true };
}

/** The morning WhatsApp to the owner: new enquiries, visits and jobs today, follow-ups, money due. */
export async function dailySummary() {
  const data = (await store.all()) as DBData;
  const s: Settings | undefined = data.settings;
  if (!s) return { sent: false };
  const notice: Notice = {
    id: uid('nt_'), at: nowIso(), channel: 'whatsapp', audience: 'owner', to: s.ownerWhatsapp, title: 'Daily summary', status: 'sent', read: true,
    body: dailySummaryText(summaryNumbers(data), { ...s, siteUrl: s.siteUrl || env.SITE_URL }),
  };
  const [sent] = await deliverAll([notice]);
  await store.put('notices', sent);
  return { sent: sent.status === 'sent' };
}
