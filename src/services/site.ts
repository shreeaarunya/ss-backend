// What visitors and customers do on the website, run on the server. Each function follows the same
// steps as the matching preview action in ss-frontend/src/store/db.ts, using the shared pricing,
// referral and message code. The messages go out in the background (alerts.ts).
import type {
  Activity, AmcContract, Coupon, EstimateInput, Invoice, Job, Lead, LeadKind, LeadSource, PriceItem, Quote, Referral, ServiceId, Settings, Ticket,
} from '../shared/types';
import { estimate, type PricingContext } from '../shared/lib/pricing/engine';
import * as msg from '../shared/lib/messages';
import type { NewNotice } from '../shared/lib/messages';
import { normaliseKit } from '../shared/lib/pricing/kit';
import { nextPayment, optionName, totalsOf } from '../shared/lib/quote';
import {
  checkReferral, firstName, offerText, phoneKey, REFERRAL_COUPON, REFERRAL_REASONS, referralCode, referralEarnedNotices, referralJoinedNotices, rewardFor,
  withWelcomeOffer, type ReferralCheck,
} from '../shared/lib/referrals';
import { formatDay, pad, token, uid } from '../shared/lib/utils';
import { HttpError, nowIso, prisma } from '../lib/core';
import { features } from '../lib/features';
import { settings, store, type Collection } from '../lib/store';
import { storeCustomerPhoto } from '../lib/uploads';
import { notify } from './alerts';

const act = (text: string, by?: string): Activity => ({ id: uid('ac_'), at: nowIso(), text, by });

/** Today in Goa (UTC+5:30), as YYYY-MM-DD. */
export const goaToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

async function pricing(): Promise<PricingContext> {
  const [items, config, areas, coupons] = await Promise.all([store.list<PriceItem>('priceItems'), store.doc('estimator'), store.doc('areas'), store.list<Coupon>('coupons')]);
  if (!config) throw new HttpError(503, 'The estimator is still being set up. Please call or WhatsApp us for a price.');
  return { items, config, areas: areas ?? [], coupons };
}

// ---- what a customer may see: nothing about costs, margins or the owner's notes ----------------

const noCost = <T extends { cost: number }>(l: T): T => ({ ...l, cost: 0 });
export const publicLead = (l: Lead): Lead => ({ ...l, notes: [], activity: [], lostReason: undefined, estimate: l.estimate && { ...l.estimate, lines: l.estimate.lines.map(noCost) } });
const publicQuote = (q: Quote): Quote => ({ ...q, lines: q.lines.map(noCost) });
const publicJob = (j: Job): Job => ({ ...j, materialsCost: 0, notes: '' });
const publicInvoice = (i: Invoice): Invoice => ({ ...i, lines: i.lines.map(noCost) });
const publicReferral = (r: Referral): Referral => ({ ...r, friend: { ...r.friend, phone: '' }, note: undefined });

function publicSettings(s: Settings): Settings {
  return { ...s, ownerWhatsapp: '', alertEmail: '', dailySummaryTime: '', team: s.team.map((t) => ({ ...t, phone: '', email: undefined })) };
}

/** Everything the public website shows. */
export async function publicSite() {
  const [docs, priceItems, coupons, packages, projects, testimonials, faqs, promotions, media] = await Promise.all([
    store.docs(), store.list<PriceItem>('priceItems'), store.list<Coupon>('coupons'), store.list<{ active: boolean }>('packages'),
    store.list<{ published: boolean }>('projects'), store.list<{ published: boolean }>('testimonials'), store.list('faqs'), store.list<{ active: boolean }>('promotions'),
    store.list('media'),
  ]);
  return {
    ready: !!docs.settings,
    settings: docs.settings && publicSettings(docs.settings),
    site: docs.site,
    estimator: docs.estimator,
    areas: docs.areas,
    priceItems: priceItems.map(({ check: _unconfirmed, ...i }) => ({ ...i, cost: 0, stock: 0, minStock: 0 })),
    coupons: coupons.filter((c) => c.active),
    packages: packages.filter((p) => p.active),
    projects: projects.filter((p) => p.published),
    testimonials: testimonials.filter((t) => t.published),
    faqs,
    promotions: promotions.filter((p) => p.active),
    // The photo library, so photos picked in Admin → Website show for visitors.
    media,
    features: features(),
  };
}

// ---- enquiries -------------------------------------------------------------------------------

interface ContactInput { name: string; phone: string; email?: string; address?: string; message?: string }

type LeadFields = Omit<Lead, 'id' | 'ref' | 'token' | 'createdAt' | 'updatedAt' | 'referralCode' | 'notes' | 'activity' | 'status'> & { activityText: string };

async function newLead(fields: LeadFields): Promise<Lead> {
  const { activityText, ...rest } = fields;
  const before = await store.list<Lead>('leads', { phone: fields.phone });
  // Nobody needs more than this; it stops the form being used to flood someone's phone.
  if (before.filter((l) => Date.now() - new Date(l.createdAt).getTime() < 24 * 3600_000).length >= 8) {
    throw new HttpError(429, 'We already have several requests from this number today. Please call or WhatsApp us and we will help you straight away.');
  }
  const n = await store.next('lead');
  // A returning customer keeps the referral code they already shared.
  let code = before[0]?.referralCode;
  for (let k = 0; !code; k++) {
    const candidate = referralCode(fields.name, n + 101 + k);
    if (!(await store.list('leads', { code: candidate })).length) code = candidate;
  }
  const now = nowIso();
  return { ...rest, id: uid('ld_'), ref: `SS-${new Date().getFullYear()}-${pad(n)}`, token: token(), createdAt: now, updatedAt: now, referralCode: code, notes: [], activity: [act(activityText)], status: 'new' };
}

const dedupe = <T extends { id: string }>(list: T[]) => [...new Map(list.map((x) => [x.id, x])).values()];

async function referralCheck(code: string | undefined, phone: string, s: Settings): Promise<ReferralCheck | undefined> {
  const c = code?.trim().toUpperCase();
  if (!c) return undefined;
  const [byCode, byPhone, friendRefs] = await Promise.all([store.list<Lead>('leads', { code: c }), store.list<Lead>('leads', { phone }), store.list<Referral>('referrals', { code: phoneKey(phone) })]);
  return checkReferral({ leads: dedupe([...byCode, ...byPhone]), referrals: friendRefs, program: s.referral, code: c, phone });
}

export async function submitEstimate(a: { input: EstimateInput; contact: ContactInput; source: LeadSource; referral?: string; kind?: 'estimate' | 'package'; packageName?: string }) {
  const [s, ctx] = await Promise.all([settings(), pricing()]);
  const check = await referralCheck(a.referral, a.contact.phone, s);
  // A package from the CCTV builder is priced again here, from the saved price list; the page's own total is never used.
  const kit = a.input.service === 'cctv' && a.input.kit ? normaliseKit(a.input.kit) : undefined;
  const offer = withWelcomeOffer({ ...a.input, kit, coupon: a.input.coupon?.toUpperCase() || undefined }, ctx, s.referral, !!check?.ok);
  const est = estimate(offer.input, offer.ctx);
  const kind = a.kind ?? 'estimate';
  const lead = await newLead({
    kind, service: a.input.service, name: a.contact.name.trim(), phone: a.contact.phone, email: a.contact.email || undefined, area: a.input.property.area,
    address: a.contact.address || undefined, message: [a.packageName ? `Package: ${a.packageName}` : '', a.contact.message ?? ''].filter(Boolean).join(' · ') || undefined,
    source: a.source, input: offer.input, estimate: est, urgent: false,
    activityText: kit ? `CCTV package built on the website: ${est.summary}` : kind === 'package' ? `Package enquiry: ${a.packageName ?? est.summary}` : 'Estimate submitted on the website',
  });
  const extra: NewNotice[] = [];
  if (check?.ok) {
    const now = nowIso();
    const referrer = check.referrer;
    const r: Referral = {
      id: uid('rf_'), createdAt: now, updatedAt: now, code: referrer.referralCode, referrer: { leadId: referrer.id, name: referrer.name, phone: referrer.phone },
      friend: { leadId: lead.id, name: lead.name, phone: lead.phone, area: lead.area }, friendDiscount: offer.input.coupon === REFERRAL_COUPON ? est.discount : 0, status: 'pending', reward: 0,
    };
    lead.source = 'referral';
    lead.referredBy = referrer.referralCode;
    lead.activity.push(act(`Referred by ${referrer.name} (code ${referrer.referralCode})`));
    await store.put('referrals', r);
    extra.push(...referralJoinedNotices(r, s));
  } else if (check) {
    lead.activity.push(act(`Referral code ${a.referral!.trim().toUpperCase()} not used: ${REFERRAL_REASONS[check.reason]}`));
  }
  await store.put('leads', lead);
  await notify([...msg.enquiryNotices(lead, s, optionName(est, ctx.config.tiers)), ...extra]);
  return { lead: publicLead(lead) };
}

export async function submitEnquiry(a: { kind: Exclude<LeadKind, 'estimate' | 'package'>; service: ServiceId; contact: ContactInput; area: string; company?: string; attachments?: string[]; source: LeadSource }) {
  const s = await settings();
  const lead = await newLead({
    kind: a.kind, service: a.service, name: a.contact.name.trim(), phone: a.contact.phone, email: a.contact.email || undefined, area: a.area, address: a.contact.address || undefined,
    company: a.company || undefined, message: a.contact.message || undefined, attachments: a.attachments, source: a.source, urgent: a.kind === 'urgent',
    activityText: a.kind === 'urgent' ? `Urgent request: ${a.contact.message ?? ''}` : a.kind === 'business' ? 'Business enquiry received from the website' : 'Enquiry received from the contact form',
  });
  await store.put('leads', lead);
  await notify(msg.enquiryNotices(lead, s));
  return { lead: publicLead(lead) };
}

export async function raiseTicket(a: { name: string; phone: string; email?: string; area: string; service: ServiceId; category: string; description: string; photo?: string; reference?: string }) {
  const s = await settings();
  const photo = await storeCustomerPhoto(a.photo);
  const n = await store.next('ticket');
  const t: Ticket = {
    id: uid('tk_'), number: `SR-${pad(n)}`, token: token(), createdAt: nowIso(), customer: { name: a.name.trim(), phone: a.phone, email: a.email || undefined, area: a.area }, service: a.service,
    category: a.category, description: a.description, photo, reference: a.reference, status: 'open', updates: [],
  };
  await store.put('tickets', t);
  await notify(msg.ticketNotices(t, s));
  return { ticket: t };
}

/** A customer tracking their request: the number and the phone it was raised with must both match. */
export async function findTicket(number: string, phone: string) {
  const n = number.trim().toUpperCase();
  const t = (await store.list<Ticket>('tickets', { phone })).find((x) => x.number.toUpperCase() === n);
  if (!t) throw new HttpError(404, 'We could not find a request with that number and phone.');
  return { ticket: { ...t, customer: { ...t.customer, email: undefined } } };
}

export async function lookupReferral(code: string) {
  const s = await store.doc('settings');
  const referrer = (await store.list<Lead>('leads', { code: code.trim().toUpperCase() }))[0];
  if (!s?.referral.enabled || !referrer) return { valid: false };
  return { valid: true, name: firstName(referrer.name), offer: offerText(s.referral.friendOffer) };
}

// ---- the customer's private page --------------------------------------------------------------

/** The enquiry and its quotation. A draft stays with the owner until it is sent. */
async function byToken(tok: string): Promise<{ lead?: Lead; quote?: Quote }> {
  const lead: Lead | undefined = (await store.list<Lead>('leads', { token: tok }))[0];
  const quotes = await store.list<Quote>('quotes', { token: tok });
  if (!quotes.length && lead?.quoteId) quotes.push(...(await store.list<Quote>('quotes', { ids: [lead.quoteId] })));
  const quote = quotes.find((q) => q.status !== 'draft');
  if (!lead && !quote) throw new HttpError(404, 'This link is not valid any more. Please message us and we will send you a new one.');
  return { lead, quote };
}

/** The job, invoice and maintenance plan of an enquiry. The owner may have corrected the phone on the quotation, so both numbers are searched. */
async function workOf(lead: Lead | undefined, quote: Quote | undefined) {
  const phones = [...new Set([quote?.customer.phone, lead?.phone].filter((p): p is string => !!p))];
  const all = async <T>(c: Collection) => (await Promise.all(phones.map((phone) => store.list<T>(c, { phone })))).flat();
  const [jobs, invoices, amcs] = await Promise.all([all<Job>('jobs'), all<Invoice>('invoices'), all<AmcContract>('amc')]);
  const job = quote ? jobs.find((j) => j.quoteId === quote.id) : jobs.find((j) => j.leadId === lead?.id);
  return { job, invoice: quote && invoices.find((i) => i.quoteId === quote.id), amc: job && amcs.find((a) => a.jobId === job.id) };
}

/** Everything a customer's link shows, as lists ready to merge into the website's data. */
export async function hub(tok: string) {
  const { lead, quote } = await byToken(tok);
  const phone = lead?.phone ?? quote!.customer.phone;
  const [{ job, invoice, amc }, tickets, referrals] = await Promise.all([
    workOf(lead, quote), store.list<Ticket>('tickets', { phone }), store.list<Referral>('referrals', { phone }),
  ]);
  return {
    leads: lead ? [publicLead(lead)] : [],
    quotes: quote ? [publicQuote(quote)] : [],
    jobs: job ? [publicJob(job)] : [],
    invoices: invoice ? [publicInvoice(invoice)] : [],
    amc: amc ? [amc] : [],
    tickets: lead ? tickets : [],
    referrals: referrals.map(publicReferral),
  };
}

/** Booked visits and open jobs from today on, by date and time. */
export async function busySlots(exceptToken?: string): Promise<{ date: string; slot: string }[]> {
  const today = goaToday();
  const rows = await prisma.$queryRaw<{ date: string; slot: string; token: string | null }[]>`
    SELECT data->'visit'->>'date' AS date, data->'visit'->>'slot' AS slot, data->>'token' AS token
      FROM "Item" WHERE collection = 'leads' AND data->'visit'->>'status' = 'booked' AND data->'visit'->>'date' >= ${today}
    UNION ALL
    SELECT data->>'date', data->>'slot', NULL
      FROM "Item" WHERE collection = 'jobs' AND data->>'status' IN ('scheduled', 'in-progress') AND data->>'date' >= ${today}`;
  return rows.filter((r) => !exceptToken || r.token !== exceptToken).map(({ date, slot }) => ({ date, slot }));
}

async function leadFor(tok: string): Promise<Lead> {
  const { lead } = await byToken(tok);
  if (!lead) throw new HttpError(404, 'There is no enquiry on this link.');
  return lead;
}

export async function bookVisit(tok: string, date: string, slot: string) {
  const [s, lead] = await Promise.all([settings(), leadFor(tok)]);
  const day = new Date(`${date}T00:00:00Z`);
  if (!s.slots.includes(slot) || Number.isNaN(day.getTime())) throw new HttpError(400, 'Please pick one of the times shown.');
  if (date < goaToday() || date > new Date(Date.now() + 45 * 86400_000).toISOString().slice(0, 10)) throw new HttpError(400, 'Please pick a date in the next few weeks.');
  if (s.closedDays.includes(day.getUTCDay())) throw new HttpError(400, 'We are closed that day. Please pick another.');
  const capacity = Math.max(1, s.team.filter((t) => t.role !== 'Owner').length);
  const taken = (await busySlots(tok)).filter((b) => b.date === date && b.slot === slot).length;
  if (taken >= capacity) throw new HttpError(409, 'That time was just taken. Please pick another.');

  const moved = !!lead.visit && lead.visit.status === 'booked';
  const next: Lead = {
    ...lead, visit: { date, slot, status: 'booked' }, status: lead.status === 'new' || lead.status === 'contacted' ? 'visit' : lead.status, updatedAt: nowIso(),
    activity: [...lead.activity, act(`Site visit ${moved ? 'moved to' : 'booked for'} ${formatDay(date)} at ${slot}`)],
  };
  await store.put('leads', next);
  await notify(msg.visitNotices(next, next.visit!, s));
  return hub(tok);
}

export async function cancelVisit(tok: string) {
  const [s, lead] = await Promise.all([settings(), leadFor(tok)]);
  if (lead.visit?.status === 'booked') {
    await store.put('leads', {
      ...lead, visit: { ...lead.visit, status: 'cancelled' }, status: lead.status === 'visit' ? 'contacted' : lead.status, updatedAt: nowIso(), activity: [...lead.activity, act('Site visit cancelled by the customer')],
    });
    await notify(msg.visitCancelledNotices(lead, lead.visit, s));
  }
  return hub(tok);
}

async function quoteFor(tok: string, quoteId: string): Promise<Quote> {
  const { quote } = await byToken(tok);
  if (!quote || quote.id !== quoteId) throw new HttpError(404, 'That quotation is not on this link.');
  return quote;
}

/** The friend reached the point the referral programme pays out on: the customer who referred earns credit. */
async function friendMilestone(friendLeadId: string | undefined, on: 'accepted' | 'completed', jobValue: number, s: Settings): Promise<NewNotice[]> {
  if (!friendLeadId || s.referral.earnOn !== on) return [];
  const rows = await prisma.item.findMany({ where: { collection: 'referrals', data: { path: ['friend', 'leadId'], equals: friendLeadId } } });
  const r = rows.map((x) => x.data as unknown as Referral).find((x) => x.status === 'pending');
  if (!r) return [];
  const reward = rewardFor(s.referral, jobValue);
  const now = nowIso();
  if (reward <= 0) {
    await store.put('referrals', { ...r, status: 'cancelled', reward: 0, updatedAt: now, note: `The job was below the ₹${s.referral.minJobValue} minimum` });
    return [];
  }
  const earned: Referral = { ...r, status: 'earned', reward, earnedAt: now, updatedAt: now };
  await store.put('referrals', earned);
  return referralEarnedNotices(earned, s);
}

export async function acceptQuote(tok: string, quoteId: string) {
  const [s, q] = await Promise.all([settings(), quoteFor(tok, quoteId)]);
  if (q.status === 'accepted') return hub(tok);
  if (q.status === 'declined' || q.status === 'draft') throw new HttpError(409, 'This quotation cannot be accepted any more. Please message us.');
  const now = nowIso();
  await store.put('quotes', { ...q, status: 'accepted', acceptedAt: now, updatedAt: now });
  if (q.leadId) {
    const lead = await store.get<Lead>('leads', q.leadId);
    if (lead) await store.put('leads', { ...lead, status: 'won', updatedAt: now, activity: [...lead.activity, act(`Quotation ${q.number} accepted by the customer`)] });
  }
  const referral = await friendMilestone(q.leadId, 'accepted', totalsOf(q).total, s);
  await notify([...msg.quoteAcceptedNotices(q, s), ...referral]);
  return hub(tok);
}

export async function claimPayment(tok: string, quoteId: string, amount: number) {
  const [s, q] = await Promise.all([settings(), quoteFor(tok, quoteId)]);
  const { job, invoice } = await workOf(undefined, q);
  const inv = nextPayment(q, invoice, job?.status === 'completed', s.advancePercent)?.kind === 'balance' ? invoice : undefined;
  if (inv) await store.put('invoices', { ...inv, paymentClaimedAt: nowIso() });
  else await store.put('quotes', { ...q, paymentClaimedAt: nowIso() });
  await notify(msg.paymentClaimedNotices(q, amount, s, inv));
  return hub(tok);
}
