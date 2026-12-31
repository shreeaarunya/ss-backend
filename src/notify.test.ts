// How messages are sent and what happens when WhatsApp does not take one. Meta and Brevo are
// played by a stand-in for fetch; nothing leaves this computer.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notice, Settings } from './shared/types';

const calls: { url: string; body: { to?: unknown; subject?: string; template?: { name: string } } }[] = [];
let whatsappFails = false;

vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
  calls.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
  const answer = (status: number, data: object) => ({ ok: status < 400, status, json: async () => data });
  if (url.includes('api.brevo.com')) return answer(201, { messageId: '<1@brevo>' });
  if (whatsappFails) return answer(400, { error: { code: 131026, message: 'Message undeliverable' } });
  return answer(200, { messages: [{ id: 'wamid.1' }] });
});

const settings = { businessName: 'Sutar Solutions', tagline: '', phone: '917030866653', email: 'owner@example.com', address: '', siteUrl: 'https://sutar.example' } as Settings;
const notice = (n: Partial<Notice>): Notice => ({
  id: 'nt_1', at: '2027-01-01T04:00:00.000Z', channel: 'whatsapp', audience: 'customer', to: '9876500001', title: 'Quotation to Asha', body: 'Hi Asha', status: 'sending', read: true,
  template: { name: 'sutar_quotation_ready_1', params: ['Asha'] }, ...n,
});

let deliverAll: (list: Notice[], s: Settings) => Promise<Notice[]>;

beforeAll(async () => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgresql://test:test@localhost:5999/none', JWT_SECRET: 'test-secret-that-is-long-enough-123',
    WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '111', WHATSAPP_ACCOUNT_ID: '222', BREVO_API_KEY: 'b', EMAIL_FROM: 'owner@example.com',
  });
  ({ deliverAll } = await import('./lib/notify'));
});

beforeEach(() => {
  calls.length = 0;
  whatsappFails = false;
});

describe('sending', () => {
  it('uses WhatsApp alone when it takes the message', async () => {
    const sent = await deliverAll([notice({ email: { to: 'asha@example.com', subject: 'Your quotation' } })], settings);
    expect(sent.map((n) => [n.channel, n.status])).toEqual([['whatsapp', 'sent']]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.to).toBe('919876500001');
  });

  it('emails anyone WhatsApp could not reach, with the email’s own subject', async () => {
    whatsappFails = true;
    const sent = await deliverAll([notice({ email: { to: 'asha@example.com', subject: 'Your quotation' } })], settings);
    expect(sent.map((n) => [n.channel, n.status, n.to])).toEqual([['whatsapp', 'failed', '9876500001'], ['email', 'sent', 'asha@example.com']]);
    expect(sent[0].error).toMatch(/not on WhatsApp/);
    expect(calls.at(-1)).toMatchObject({ url: 'https://api.brevo.com/v3/smtp/email', body: { to: [{ email: 'asha@example.com' }], subject: 'Your quotation' } });
  });

  it('says so when there is no address to fall back on', async () => {
    whatsappFails = true;
    const sent = await deliverAll([notice({})], settings);
    expect(sent.map((n) => [n.channel, n.status])).toEqual([['whatsapp', 'failed']]);
    expect(calls).toHaveLength(1);
  });

  it('leaves messages alone that the owner sent by hand', async () => {
    const sent = await deliverAll([notice({ status: 'manual', email: { to: 'asha@example.com', subject: 'Your quotation' } })], settings);
    expect(sent[0].status).toBe('manual');
    expect(calls).toHaveLength(0);
  });
});
