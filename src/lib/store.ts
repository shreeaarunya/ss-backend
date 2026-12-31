// Reading and writing the business data. Every record is stored whole, as JSON, exactly as the
// frontend's types describe it; a few fields are copied into indexed columns for quick lookups.
import { Prisma } from '@prisma/client';
import type { Settings } from '../shared/types';
import type { CounterKey, DBData } from '../shared/store-types';
import { phoneKey } from '../shared/lib/referrals';
import { env } from '../config/env';
import { HttpError, prisma } from './core';

export const COLLECTIONS = [
  'priceItems', 'coupons', 'packages', 'projects', 'testimonials', 'faqs', 'promotions', 'media',
  'leads', 'quotes', 'jobs', 'amc', 'tickets', 'invoices', 'notices', 'testReports', 'referrals',
] as const;
export type Collection = (typeof COLLECTIONS)[number];

export const DOCS = ['settings', 'estimator', 'areas', 'site'] as const;
export type DocKey = (typeof DOCS)[number];

export const COUNTERS: CounterKey[] = ['lead', 'quote', 'job', 'amc', 'ticket', 'invoice', 'report'];

type Tx = Prisma.TransactionClient;
type AnyRecord = Record<string, unknown>;

/** Coupons are keyed by their code; everything else has an id. */
export const idOf = (collection: Collection, item: AnyRecord): string => String(collection === 'coupons' ? item.code : item.id);

const phoneOf = (p: unknown) => (typeof p === 'string' && p ? phoneKey(p) : null);

function indexed(collection: Collection, d: AnyRecord): { token: string | null; phone: string | null; code: string | null } {
  const customer = d.customer as { phone?: string } | undefined;
  switch (collection) {
    case 'leads':
      return { token: (d.token as string) ?? null, phone: phoneOf(d.phone), code: typeof d.referralCode === 'string' ? d.referralCode.toUpperCase() : null };
    case 'quotes':
    case 'tickets':
      return { token: (d.token as string) ?? null, phone: phoneOf(customer?.phone), code: null };
    case 'jobs':
    case 'invoices':
    case 'amc':
      return { token: null, phone: phoneOf(customer?.phone), code: null };
    case 'referrals':
      return { token: null, phone: phoneOf((d.referrer as { phone?: string })?.phone), code: phoneOf((d.friend as { phone?: string })?.phone) };
    case 'notices':
      // WhatsApp's delivery reports name the message by its id.
      return { token: null, phone: null, code: typeof d.messageId === 'string' ? d.messageId : null };
    default:
      return { token: null, phone: null, code: null };
  }
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export interface Where {
  token?: string;
  phone?: string;
  code?: string;
  ids?: string[];
  since?: Date;
}

/** The business settings, with the website's address filled in for links inside messages. */
export async function settings(): Promise<Settings> {
  const s = await store.doc('settings');
  if (!s) throw new HttpError(503, 'The website is still being set up. Please call or WhatsApp us for now.');
  return { ...s, siteUrl: s.siteUrl || env.SITE_URL };
}

export const store = {
  async doc<K extends DocKey>(key: K, tx: Tx = prisma): Promise<DBData[K] | undefined> {
    const row = await tx.doc.findUnique({ where: { key } });
    return row?.data as DBData[K] | undefined;
  },

  async putDoc(key: DocKey, data: unknown, tx: Tx = prisma): Promise<void> {
    await tx.doc.upsert({ where: { key }, create: { key, data: json(data) }, update: { data: json(data) } });
  },

  async docs(since?: Date): Promise<Partial<Pick<DBData, DocKey>>> {
    const rows = await prisma.doc.findMany({ where: since ? { updatedAt: { gt: since } } : undefined });
    return Object.fromEntries(rows.map((r) => [r.key, r.data])) as Partial<Pick<DBData, DocKey>>;
  },

  async list<T>(collection: Collection, where: Where = {}, tx: Tx = prisma): Promise<T[]> {
    const rows = await tx.item.findMany({
      where: {
        collection,
        token: where.token,
        phone: where.phone ? phoneKey(where.phone) : undefined,
        code: where.code,
        id: where.ids ? { in: where.ids } : undefined,
        updatedAt: where.since ? { gt: where.since } : undefined,
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => r.data as T);
  },

  async get<T>(collection: Collection, id: string, tx: Tx = prisma): Promise<T | undefined> {
    const row = await tx.item.findUnique({ where: { collection_id: { collection, id } } });
    return row?.data as T | undefined;
  },

  async put(collection: Collection, item: object, tx: Tx = prisma): Promise<void> {
    const data = item as AnyRecord;
    const id = idOf(collection, data);
    const keys = indexed(collection, data);
    await tx.item.upsert({
      where: { collection_id: { collection, id } },
      create: { collection, id, data: json(data), ...keys },
      update: { data: json(data), ...keys },
    });
  },

  async putMany(collection: Collection, items: object[], tx: Tx = prisma): Promise<void> {
    if (!items.length) return;
    await tx.item.createMany({
      data: items.map((item) => ({ collection, id: idOf(collection, item as AnyRecord), data: json(item), ...indexed(collection, item as AnyRecord) })),
      skipDuplicates: true,
    });
  },

  async ids(collection: Collection, ids: string[], tx: Tx = prisma): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await tx.item.findMany({ where: { collection, id: { in: ids } }, select: { id: true } });
    return new Set(rows.map((r) => r.id));
  },

  async remove(collection: Collection, ids: string[], tx: Tx = prisma): Promise<void> {
    if (ids.length) await tx.item.deleteMany({ where: { collection, id: { in: ids } } });
  },

  async count(): Promise<number> {
    return prisma.item.count();
  },

  /** The next running number, safe when two enquiries arrive at the same moment. */
  async next(key: CounterKey, tx: Tx = prisma): Promise<number> {
    const rows = await tx.$queryRaw<{ value: number }[]>`
      INSERT INTO "Counter" ("key", "value") VALUES (${key}, 1)
      ON CONFLICT ("key") DO UPDATE SET "value" = "Counter"."value" + 1
      RETURNING "value"`;
    return Number(rows[0].value);
  },

  async counters(): Promise<Record<CounterKey, number>> {
    const rows = await prisma.counter.findMany();
    const out = Object.fromEntries(COUNTERS.map((k) => [k, 0])) as Record<CounterKey, number>;
    for (const r of rows) if ((COUNTERS as string[]).includes(r.key)) out[r.key as CounterKey] = r.value;
    return out;
  },

  /** Counters only ever move forward, so an out-of-date browser cannot reuse a number. */
  async raiseCounters(values: Partial<Record<string, number>>, tx: Tx = prisma): Promise<void> {
    for (const key of COUNTERS) {
      const v = values[key];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      await tx.$executeRaw`
        INSERT INTO "Counter" ("key", "value") VALUES (${key}, ${Math.floor(v)})
        ON CONFLICT ("key") DO UPDATE SET "value" = GREATEST("Counter"."value", EXCLUDED."value")`;
    }
  },

  /** Everything, for the admin panel. */
  async all(): Promise<Partial<DBData>> {
    const [docs, rows, counters] = await Promise.all([this.docs(), prisma.item.findMany({ orderBy: { createdAt: 'desc' } }), this.counters()]);
    const out: AnyRecord = { ...docs, counters };
    for (const c of COLLECTIONS) out[c] = [];
    for (const r of rows) (out[r.collection] as unknown[] | undefined)?.push(r.data);
    // Newest first, by the record's own date: rows imported together share one database time.
    const when = (x: AnyRecord) => String(x.createdAt ?? x.at ?? x.date ?? '');
    for (const c of ['leads', 'quotes', 'tickets', 'notices', 'referrals', 'invoices', 'testReports'] as Collection[]) {
      (out[c] as AnyRecord[]).sort((a, b) => when(b).localeCompare(when(a)));
    }
    return out as Partial<DBData>;
  },
};
