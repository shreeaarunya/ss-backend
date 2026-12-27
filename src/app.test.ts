// API checks that need no database: health, input checks and sign-in protection.
// The full flow (database, website, referrals) was checked end to end separately; see PROGRESS.md.
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5999/none';
  process.env.JWT_SECRET ??= 'test-secret-that-is-long-enough-123';
  process.env.ADMIN_PASSWORD = 'right-password';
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
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${ok.body.token}`);
    expect(me.status).toBe(200);
  });

  it('tells the website which sign-in methods are set up', async () => {
    const r = await request(app).get('/api/auth/config');
    expect(r.body).toMatchObject({ password: true });
  });
});
