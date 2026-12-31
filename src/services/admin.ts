// The admin panel's data. The panel runs the business actions itself (the same code as the preview)
// and sends what changed in one batch; new messages in that batch are sent out from here.
import type { Notice } from '../shared/types';
import type { DBData } from '../shared/store-types';
import { env } from '../config/env';
import { HttpError, nowIso, prisma } from '../lib/core';
import { features } from '../lib/features';
import { COLLECTIONS, DOCS, store, type Collection, type DocKey } from '../lib/store';
import { deletePhotos } from '../lib/uploads';
import { planDailySummary, sendNow } from './alerts';

export interface SyncBody {
  docs?: Partial<Record<DocKey, unknown>>;
  counters?: Record<string, number>;
  upsert?: Partial<Record<Collection, object[]>>;
  remove?: Partial<Record<Collection, string[]>>;
}

export async function state() {
  return { data: await store.all(), at: nowIso(), features: features() };
}

/** What changed since the panel last looked, e.g. enquiries that came in from the website. */
export async function changes(since: Date) {
  const at = nowIso();
  const [docs, rows, counters] = await Promise.all([store.docs(since), prisma.item.findMany({ where: { updatedAt: { gt: since } } }), store.counters()]);
  const items: Partial<Record<Collection, unknown[]>> = {};
  for (const r of rows) (items[r.collection as Collection] ??= []).push(r.data);
  return { at, docs, items, counters };
}

export async function sync(body: SyncBody) {
  for (const c of [...Object.keys(body.upsert ?? {}), ...Object.keys(body.remove ?? {})]) {
    if (!(COLLECTIONS as readonly string[]).includes(c)) throw new HttpError(400, `Unknown kind of record: ${c}`);
  }
  for (const k of Object.keys(body.docs ?? {})) if (!(DOCS as readonly string[]).includes(k)) throw new HttpError(400, `Unknown setting: ${k}`);

  const incoming = (body.upsert?.notices ?? []) as Notice[];
  const known = await store.ids('notices', incoming.map((n) => n.id));
  const fresh = incoming.filter((n) => !known.has(n.id) && n.status === 'sending');

  await prisma.$transaction(async (tx) => {
    for (const [key, value] of Object.entries(body.docs ?? {})) await store.putDoc(key as DocKey, value, tx);
    if (body.counters) await store.raiseCounters(body.counters, tx);
    for (const [c, items] of Object.entries(body.upsert ?? {})) for (const item of items ?? []) await store.put(c as Collection, item, tx);
    for (const [c, ids] of Object.entries(body.remove ?? {})) await store.remove(c as Collection, ids ?? [], tx);
  }, { timeout: 30_000 });

  // Photos removed from the library are deleted from Cloudinary too.
  await deletePhotos((body.remove?.media ?? []).filter((id) => id.startsWith(`${env.CLOUDINARY_FOLDER}/`)));

  if (body.docs?.settings) await planDailySummary();
  return { at: nowIso(), notices: fresh.length ? await sendNow(fresh) : [] };
}

/** First sign-in on an empty database: the panel sends the starting content. */
export async function seed(data: Partial<DBData>) {
  if ((await store.count()) > 0 || (await store.doc('settings'))) throw new HttpError(409, 'The database already has data, so it was not set up again.');
  if (!data.settings || !data.site || !data.estimator) throw new HttpError(400, 'The starting content is incomplete.');
  await prisma.$transaction(async (tx) => {
    for (const key of DOCS) if (data[key] !== undefined) await store.putDoc(key, data[key], tx);
    if (data.counters) await store.raiseCounters(data.counters, tx);
    for (const c of COLLECTIONS) await store.putMany(c, (data[c] as object[] | undefined) ?? [], tx);
  }, { timeout: 60_000 });
  await planDailySummary();
  return { ok: true };
}
