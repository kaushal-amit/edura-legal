/** Phase 11 — B4: public GET /api/status, the uptime helpers and Academy lesson progress. */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';
import { buildUptime, overallUptime, worstState } from '../src/site-p11/status.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

describe('status helpers', () => {
  it('builds a 90-day uptime series from the counters', () => {
    const now = new Date('2026-11-12T10:00:00Z');
    const days = buildUptime({ '2026-11-12:total': '100', '2026-11-12:ok': '99', '2026-11-11:total': '10', '2026-11-11:ok': '10' }, now);
    expect(days).toHaveLength(90);
    expect(days[89]).toEqual({ date: '2026-11-12', uptime: 99 });
    expect(days[88]!.uptime).toBe(100);
    expect(days[0]!.uptime).toBeNull();
    expect(overallUptime(days)).toBe(99.5);
    expect(overallUptime(buildUptime({}, now))).toBeNull();
  });
  it('takes the worst component state', () => {
    expect(worstState(['operational', 'degraded'])).toBe('degraded');
    expect(worstState(['degraded', 'down'])).toBe('down');
    expect(worstState(['operational'])).toBe('operational');
  });
});

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from users limit 1`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((res, rej) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); rej(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); res(); });
      s.once('error', rej);
    });
    return true;
  } catch { return false; }
}
const ok = await reachable();
if (!ok) console.warn('[site-p11] Postgres/Redis not reachable: skipping e2e');
const run = randomUUID().slice(0, 8);

describe.skipIf(!ok)('status and academy API', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  beforeAll(async () => {
    process.env.SOURCES_HEALTH_CHECK = 'off';
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
  });
  afterAll(async () => {
    await db.getDb().delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('serves component health and 90 days of uptime without a session', async () => {
    const res = await request(http).get('/api/status');
    expect(res.status).toBe(200);
    expect(['operational', 'degraded', 'down']).toContain(res.body.overall);
    expect(res.body.components.map((c: { id: string }) => c.id)).toEqual(['api', 'assist', 'ingest', 'search', 'email', 'sources']);
    expect(res.body.components[0].state).toBe('operational');
    expect(res.body.uptime.days).toHaveLength(90);
  });

  it('keeps Academy progress per user and requires sign-in', async () => {
    expect((await request(http).get('/api/academy/progress')).status).toBe(401);
    const a = request.agent(http);
    const signup = await signupVerified(a, { email: `acad-${run}@e2e.edura.test`, password: 'correct-horse-battery', name: 'Ada Academy', workspaceName: `Acad ${run}` });
    expect(signup.status).toBe(201);
    const userId = signup.body.user.id as string;
    try {
      expect((await a.get('/api/academy/progress')).body.completed).toEqual({});
      const put = await a.put('/api/academy/progress/assist-basics').send({ done: true });
      expect(put.status).toBe(200);
      expect(Object.keys(put.body.completed)).toEqual(['assist-basics']);
      expect((await a.put('/api/academy/progress/Bad Id').send({ done: true })).status).toBe(400);
      const off = await a.put('/api/academy/progress/assist-basics').send({ done: false });
      expect(off.body.completed).toEqual({});
    } finally {
      await (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().del(`edura:academy:${userId}`);
    }
  });
});
