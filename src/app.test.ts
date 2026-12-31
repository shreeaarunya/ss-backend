// API checks that need no database: health, input checks and sign-in protection.
// The full flow (database, website, referrals) was checked end to end separately; see PROGRESS.md.
import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5999/none';
  process.env.JWT_SECRET ??= 'test-secret-that-is-long-enough-123';
  process.env.ADMIN_PASSWORD = 'right-password';
  process.env.WHATSAPP_APP_SECRET = 'app-secret';
  const { createApp } = await import('./app');
  app = createApp();
});

describe('API', () => {
  it('health check reports a missing database', async () => {
    // There is no database in this test, so the check must say so rather than claim all is well.
    const r = await request(app).get('/api/health');
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
  }, 20_000);

  it('returns 404 for unknown paths', async () => {
    expect((await request(app).get('/api/nothing-here')).status).toBe(404);
  });

  it('rejects a bad estimate with a clear message', async () => {
    const r = await request(app).post('/api/public/estimate').send({ contact: { name: '', phone: '123' } });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/10-digit mobile|name/i);
  });

  it('rejects a CCTV package outside what the builder offers', async () => {
    const kit = { system: 'ip', cameras: 99, channels: 32, resolution: 4, look: 'both', bullets: 2, cableRun: 20, hdd: 2, adjust: {}, extras: {} };
    const input = { service: 'cctv', tier: 'better', property: { type: 'house', size: 'm', floors: 1, area: 'Taleigao' }, cctv: { indoor: 1, outdoor: 1, days: 15 }, electrical: { points: {}, appliances: {} }, security: { systems: [] }, kit };
    const r = await request(app).post('/api/public/estimate').send({ input, contact: { name: 'Asha Naik', phone: '9876500001' }, source: 'website', kind: 'package' });
    expect(r.status).toBe(400);
  });

  it('rejects a malformed customer link before touching the database', async () => {
    expect((await request(app).get('/api/public/hub/bad!link')).status).toBe(400);
  });

  it('keeps admin data behind sign-in', async () => {
    expect((await request(app).get('/api/admin/state')).status).toBe(401);
    expect((await request(app).get('/api/admin/state').set('Authorization', 'Bearer not-a-token')).status).toBe(401);
  });

  it('signs in with the admin password only', async () => {
    expect((await request(app).post('/api/auth/password').send({ password: 'wrong' })).status).toBe(401);
    const ok = await request(app).post('/api/auth/password').send({ password: 'right-password' });
    expect(ok.status).toBe(200);
    // The token opens the admin API: this fails on the missing date, not on the sign-in.
    const inside = await request(app).get('/api/admin/changes').set('Authorization', `Bearer ${ok.body.token}`);
    expect(inside.status).toBe(400);
  });
});

describe('WhatsApp delivery reports', () => {
  it('answers Meta’s check only with the right token', async () => {
    const { webhookToken } = await import('./lib/whatsapp');
    const check = (token: string) => request(app).get('/api/whatsapp/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '4711' });
    expect((await check('guess')).status).toBe(403);
    const ok = await check(webhookToken);
    expect([ok.status, ok.text]).toEqual([200, '4711']);
  });

  it('takes only reports that Meta signed', async () => {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const post = (signature: string) => request(app).post('/api/whatsapp/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', signature).send(body);
    expect((await post('sha256=00')).status).toBe(403);
    expect((await post(`sha256=${createHmac('sha256', 'app-secret').update(body).digest('hex')}`)).status).toBe(200);
  });
});

describe('messages', () => {
  it('plans the summary for today, or for tomorrow once the time has passed', async () => {
    const { nextSummary } = await import('./services/alerts');
    const at = (h: number, m = 0) => new Date(2027, 0, 1, h, m);
    expect(nextSummary('09:00', at(7))).toEqual(at(9));
    // Started a little late, for example after a deploy: still sent today.
    expect(nextSummary('09:00', at(10))).toEqual(at(9));
    expect(nextSummary('09:00', at(12))).toEqual(new Date(2027, 0, 2, 9));
  });

  const settings = { businessName: 'Sutar Solutions', tagline: '', phone: '917030866653', whatsapp: '917030866653', ownerWhatsapp: '917030866653', email: 'a@b.in', address: '', siteUrl: 'https://sutar.example/' };
  const htmlOf = async (m: { text: string; team?: boolean; link?: string }) => {
    const { emailHtml } = await import('./lib/email');
    return emailHtml(m, settings as Parameters<typeof emailHtml>[1]);
  };

  it('writes emails with a button to our own page and no raw HTML from customers', async () => {
    const html = await htmlOf({ text: 'Hi Asha.\n\nWork: <script>x</script>\n\nSee it here: https://sutar.example/q/abc\n\nCall us on +91 70308 66653.' });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toMatch(/href="https:\/\/sutar\.example\/q\/abc"[^>]*>Open my page<\/a>/);
    expect(html).not.toContain('wa.me');
  });

  it('gives the owner buttons to reach the customer, never himself', async () => {
    const html = await htmlOf({ team: true, text: 'New enquiry.\n\nOwner: +91 70308 66653\nCustomer: Asha, +91 98765 00001' });
    expect(html).toMatch(/href="tel:\+919876500001"[^>]*>Call<\/a>/);
    expect(html).toMatch(/href="https:\/\/wa\.me\/919876500001"[^>]*>WhatsApp<\/a>/);
    expect(html).not.toMatch(/917030866653"[^>]*>(Call|WhatsApp)<\/a>/);
    expect(await htmlOf({ team: true, link: '/admin', text: 'Your plan for the day.' })).toMatch(/href="https:\/\/sutar\.example\/admin"[^>]*>Open the admin panel<\/a>/);
  });
});
