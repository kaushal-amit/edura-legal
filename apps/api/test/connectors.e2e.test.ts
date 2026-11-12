/**
 * Connectors (MCP) + scheduled agents e2e: boots the compiled app (dist/) against the docker Postgres and
 * an in-process MCP test server (apps/api/scripts/dev-mcp-server.mjs) on a random port.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { enablePreview } from './p11-preview-helper.js'; // Phase 11 — B3
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

type DevServer = { url: string; calls: { name: string }[]; close(): Promise<void> };
const { startDevMcpServer } = (await import('../scripts/dev-mcp-server.mjs')) as { startDevMcpServer(o: { port?: number; token?: string | null }): Promise<DevServer> };

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from connectors limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[connectors e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@conn.e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
const TOKEN = 'e2e-mcp-token';

describe.skipIf(!ok)('Connectors + schedules e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let srv: DevServer;
  let connectorId: string;

  beforeAll(async () => {
    srv = await startDevMcpServer({ port: 0, token: TOKEN });
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    member = request.agent(http);
    viewer = request.agent(http);
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Conn ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
      expect(r.body.role).toBe(role);
    }
    await enablePreview(owner, ['agent_schedules']); // Phase 11 — B3: agent schedules are a preview feature
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@conn.e2e.edura.test`));
    await app?.close();
    await srv?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  describe('connectors', () => {
    it('rejects unsafe URLs (SSRF guard) with 400', async () => {
      for (const url of ['http://example.com/mcp', 'https://10.0.0.8/mcp', 'https://169.254.169.254/latest', 'https://192.168.1.1/', 'https://[fd00::1]/', 'ftp://example.com/', 'https://u:p@example.com/']) {
        const r = await owner.post('/api/connectors').send({ name: 'Bad', url });
        expect(r.status, url).toBe(400);
      }
    });

    it('admin creates a connector; the Authorization value is encrypted and never returned', async () => {
      const r = await owner.post('/api/connectors').send({ name: 'Dev tools', url: srv.url, authorization: `Bearer ${TOKEN}` });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ name: 'Dev tools', slug: 'dev-tools', hasAuth: true, enabled: true, tools: [], allowedTools: [] });
      expect(JSON.stringify(r.body)).not.toContain(TOKEN);
      connectorId = r.body.id;
      const [row] = await db.getDb().select().from(db.connectors).where(db.eq(db.connectors.id, connectorId));
      expect(Buffer.from(row!.authEncrypted!).toString('utf8')).not.toContain(TOKEN);
      const list = await owner.get('/api/connectors');
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain(TOKEN);
      const audit = await owner.get('/api/admin/audit?action=connector.create');
      expect(JSON.stringify(audit.body)).not.toContain(TOKEN);
    });

    it('non-admins cannot manage connectors', async () => {
      expect((await member.get('/api/connectors')).status).toBe(403);
      expect((await member.post('/api/connectors').send({ name: 'x', url: srv.url })).status).toBe(403);
      expect((await member.post(`/api/connectors/${connectorId}/test`)).status).toBe(403);
      expect((await viewer.patch(`/api/connectors/${connectorId}`).send({ enabled: false })).status).toBe(403);
    });

    it('test connection runs tools/list and caches the tools', async () => {
      const r = await owner.post(`/api/connectors/${connectorId}/test`);
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      expect(r.body.connector.tools.map((t: { name: string }) => t.name).sort()).toEqual(['echo', 'lookup_matter']);
      expect(r.body.connector.tools.find((t: { name: string }) => t.name === 'lookup_matter').exposedName).toBe('mcp__dev-tools__lookup_matter');
      expect(r.body.connector.lastTestedAt).toBeTruthy();
    });

    it('a wrong token surfaces as a failed test with the error stored', async () => {
      await owner.patch(`/api/connectors/${connectorId}`).send({ authorization: 'Bearer wrong' }).expect(200);
      const bad = await owner.post(`/api/connectors/${connectorId}/test`);
      expect(bad.body.ok).toBe(false);
      expect(bad.body.error).toBeTruthy();
      expect(bad.body.connector.lastError).toBeTruthy();
      expect(bad.body.connector.tools).toHaveLength(2); // the previous cache is kept
      await owner.patch(`/api/connectors/${connectorId}`).send({ authorization: `Bearer ${TOKEN}` }).expect(200);
      expect((await owner.post(`/api/connectors/${connectorId}/test`)).body.ok).toBe(true);
    });

    it('admin allow-lists tools and marks confirmation; unknown tools are rejected', async () => {
      expect((await owner.patch(`/api/connectors/${connectorId}`).send({ allowedTools: ['nope'] })).status).toBe(400);
      const r = await owner.patch(`/api/connectors/${connectorId}`).send({ allowedTools: ['echo', 'lookup_matter'], confirmTools: ['lookup_matter', 'echo2'] });
      expect(r.status).toBe(200);
      expect(r.body.allowedTools.sort()).toEqual(['echo', 'lookup_matter']);
      expect(r.body.confirmTools).toEqual(['lookup_matter']);
      expect(r.body.tools.find((t: { name: string }) => t.name === 'lookup_matter')).toMatchObject({ allowed: true, requiresConfirmation: true });
    });

    it('members see enabled connectors and allowed tools without URLs or secrets', async () => {
      const r = await member.get('/api/connectors/available');
      expect(r.status).toBe(200);
      expect(r.body).toHaveLength(1);
      expect(r.body[0]).toMatchObject({ id: connectorId, name: 'Dev tools', slug: 'dev-tools' });
      expect(r.body[0].tools.map((t: { exposedName: string }) => t.exposedName).sort()).toEqual(['mcp__dev-tools__echo', 'mcp__dev-tools__lookup_matter']);
      expect(r.body[0].url).toBeUndefined();
      expect(JSON.stringify(r.body)).not.toContain(TOKEN);
      await owner.patch(`/api/connectors/${connectorId}`).send({ enabled: false }).expect(200);
      expect((await member.get('/api/connectors/available')).body).toHaveLength(0);
      await owner.patch(`/api/connectors/${connectorId}`).send({ enabled: true }).expect(200);
    });

    it('changing the URL clears cached tools and the allow-list', async () => {
      const r = await owner.patch(`/api/connectors/${connectorId}`).send({ url: srv.url.replace('/mcp', '/mcp?v=2') });
      expect(r.status).toBe(200);
      expect(r.body.tools).toHaveLength(0);
      expect(r.body.allowedTools).toHaveLength(0);
    });

    it('deletes connectors (audited)', async () => {
      const c = await owner.post('/api/connectors').send({ name: 'Temp', url: srv.url });
      expect((await owner.delete(`/api/connectors/${c.body.id}`)).status).toBe(204);
      expect((await owner.delete(`/api/connectors/${c.body.id}`)).status).toBe(404);
      const audit = await owner.get('/api/admin/audit?action=connector.delete');
      expect(audit.body.items.some((e: { resourceId: string }) => e.resourceId === c.body.id)).toBe(true);
    });
  });

  describe('agent schedules', () => {
    let scheduleId: string;

    it('validates cron and time zone', async () => {
      for (const [cron, timezone] of [['every day', 'UTC'], ['0 8 * *', 'UTC'], ['* * * * *', 'UTC'], ['0 8 * * *', 'Mars/Olympus']]) {
        const r = await member.post('/api/agent-schedules').send({ name: 'x', task: 'y', cron, timezone });
        expect(r.status, `${cron} ${timezone}`).toBe(400);
      }
    });

    it('previews the next runs', async () => {
      const r = await member.get('/api/agent-schedules/preview').query({ cron: '0 9 * * 1-5', timezone: 'Europe/London' });
      expect(r.status).toBe(200);
      expect(r.body.valid).toBe(true);
      expect(r.body.next).toHaveLength(5);
      const bad = await member.get('/api/agent-schedules/preview').query({ cron: 'nope', timezone: 'UTC' });
      expect(bad.body).toMatchObject({ valid: false, next: [] });
    });

    it('members create schedules with a computed nextRunAt; viewers cannot', async () => {
      expect((await viewer.post('/api/agent-schedules').send({ name: 'x', task: 'y', cron: '0 8 * * *' })).status).toBe(403);
      const r = await member.post('/api/agent-schedules').send({ name: 'Morning sweep', task: 'Summarise regulatory changes since yesterday', cron: '0 8 * * *', timezone: 'America/New_York' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ name: 'Morning sweep', cron: '0 8 * * *', timezone: 'America/New_York', autoApprove: true, enabled: true, lastRunId: null });
      expect(new Date(r.body.nextRunAt).getTime()).toBeGreaterThan(Date.now());
      scheduleId = r.body.id;
      expect((await member.get('/api/agent-schedules')).body.map((s: { id: string }) => s.id)).toContain(scheduleId);
      expect((await viewer.get('/api/agent-schedules')).body).toHaveLength(0);
      expect((await viewer.get(`/api/agent-schedules/${scheduleId}`)).status).toBe(404);
    });

    it('updates: disabling clears nextRunAt, re-enabling recomputes it', async () => {
      const off = await member.patch(`/api/agent-schedules/${scheduleId}`).send({ enabled: false });
      expect(off.body).toMatchObject({ enabled: false, nextRunAt: null });
      const on = await member.patch(`/api/agent-schedules/${scheduleId}`).send({ enabled: true, cron: '30 7 * * 1' });
      expect(on.body.enabled).toBe(true);
      expect(on.body.cron).toBe('30 7 * * 1');
      expect(on.body.nextRunAt).toBeTruthy();
      expect((await member.patch(`/api/agent-schedules/${scheduleId}`).send({ cron: 'bad cron x y z' })).status).toBe(400);
    });

    it('run-now creates an agent run like POST /agents/runs', async () => {
      const r = await member.post(`/api/agent-schedules/${scheduleId}/run-now`);
      expect(r.status).toBe(201);
      expect(r.body.runId).toBeTruthy();
      const runRes = await member.get(`/api/agents/runs/${r.body.runId}`);
      expect(runRes.status).toBe(200);
      expect(runRes.body.task).toBe('Summarise regulatory changes since yesterday');
      const s = await member.get(`/api/agent-schedules/${scheduleId}`);
      expect(s.body.lastRunId).toBe(r.body.runId);
      expect(s.body.lastRunStatus).toBeTruthy();
    });

    it('deletes schedules', async () => {
      expect((await owner.delete(`/api/agent-schedules/${scheduleId}`)).status).toBe(204); // admin may manage any schedule
      expect((await member.get(`/api/agent-schedules/${scheduleId}`)).status).toBe(404);
    });
  });
});
