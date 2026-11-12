/**
 * Phase 8 — M: email preferences and status (admin banner), cost attribution roll-ups, SCIM profile attributes with
 * breakdowns, and the recommendations panel. Runs against the compiled API (dist/), Postgres and Redis, mock LLM.
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createP8MApp } from './p8m-app.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const aiMod = require('@edura/ai') as typeof import('@edura/ai');
const queue = require('@edura/queue') as typeof import('@edura/queue');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from user_profile_attrs limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@p8m2.edura.test`;
const PASSWORD = 'correct-horse-battery';
const SCIM_CT = 'application/scim+json';
const ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const EDU = 'urn:edura:params:scim:schemas:extension:profile:2.0:User';

describe.skipIf(!ok)('Email, cost attribution and SCIM profile attributes (Phase 8 — M)', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let memberId: string;
  const saved = { transport: process.env.EMAIL_TRANSPORT, smtp: process.env.SMTP_URL };

  const scim = (method: 'get' | 'post' | 'patch', path: string, tok: string, body?: unknown) => {
    let r = request(http)[method](`/api/scim/v2${path}`).set('Authorization', `Bearer ${tok}`).set('Accept', SCIM_CT);
    if (body !== undefined) r = r.set('Content-Type', SCIM_CT).send(JSON.stringify(body));
    return r.buffer(true).parse((res, cb) => { let s = ''; res.on('data', (c: Buffer) => { s += c.toString(); }); res.on('end', () => { try { cb(null, s ? JSON.parse(s) : {}); } catch { cb(null, { raw: s }); } }); });
  };

  beforeAll(async () => {
    delete process.env.EMAIL_TRANSPORT; delete process.env.SMTP_URL;
    app = await createP8MApp();
    http = app.getHttpServer();
    [owner, member] = Array.from({ length: 2 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `P8M2 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    const m = await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' });
    memberId = m.body.user.id;
  });

  afterAll(async () => {
    process.env.EMAIL_TRANSPORT = saved.transport; process.env.SMTP_URL = saved.smtp;
    if (saved.transport === undefined) delete process.env.EMAIL_TRANSPORT;
    if (saved.smtp === undefined) delete process.env.SMTP_URL;
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@p8m2.edura.test`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('email status: the log transport shows the admin banner; members cannot read it; a real transport clears it', async () => {
    const s = await owner.get('/api/email/status');
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ transport: 'log', banner: true, misconfigured: false });
    expect(s.body.message).toMatch(/not being sent/i);
    expect((await member.get('/api/email/status')).status).toBe(403);
    expect((await member.post('/api/email/test')).status).toBe(403);

    process.env.EMAIL_TRANSPORT = 'smtp';
    expect((await owner.get('/api/email/status')).body).toMatchObject({ transport: 'log', banner: true, misconfigured: true });
    process.env.SMTP_URL = 'smtp://user:supersecret@127.0.0.1:2525';
    const smtp = await owner.get('/api/email/status');
    expect(smtp.body).toMatchObject({ transport: 'smtp', banner: false, misconfigured: false });
    expect(JSON.stringify(smtp.body)).not.toContain('supersecret');
    delete process.env.EMAIL_TRANSPORT; delete process.env.SMTP_URL;
  });

  it('test email is queued (not sent in the request) and audited', async () => {
    const r = await owner.post('/api/email/test');
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ queued: true, transport: 'log' });
    const rows = await db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to).toBe(email('owner'));
    expect(['queued', 'logged']).toContain(rows[0]!.status); // the dev worker may already have logged it
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'email.test_send')));
    expect(audit).toHaveLength(1);
  });

  it('preferences: every type defaults on, changes are per user, digest toggles, unknown types are refused', async () => {
    const def = await member.get('/api/email/preferences');
    expect(def.status).toBe(200);
    expect(def.body.digest).toBe(false);
    expect(def.body.types.map((t: { type: string }) => t.type)).toEqual(['task_assigned', 'review_requested', 'sharing', 'intake_update', 'retention_deadline', 'export_ready', 'agent_finished', 'support_update']); // Phase 11 — B3
    expect(def.body.types.every((t: { enabled: boolean }) => t.enabled)).toBe(true);
    expect(def.body.delivering).toBe(false); // log transport

    const off = await member.put('/api/email/preferences').send({ types: { sharing: false, export_ready: false }, digest: true });
    expect(off.status).toBe(200);
    expect(off.body.digest).toBe(true);
    expect(off.body.types.filter((t: { enabled: boolean }) => !t.enabled).map((t: { type: string }) => t.type).sort()).toEqual(['export_ready', 'sharing']);
    // A partial update keeps the rest.
    const back = await member.put('/api/email/preferences').send({ types: { sharing: true } });
    expect(back.body.types.find((t: { type: string }) => t.type === 'sharing').enabled).toBe(true);
    expect(back.body.types.find((t: { type: string }) => t.type === 'export_ready').enabled).toBe(false);
    expect(back.body.digest).toBe(true);
    // Another user is unaffected.
    expect((await owner.get('/api/email/preferences')).body.types.every((t: { enabled: boolean }) => t.enabled)).toBe(true);
    expect((await member.put('/api/email/preferences').send({ types: { nonsense: false } })).status).toBe(400);
    const [row] = await db.getDb().select().from(db.emailPreferences).where(db.and(db.eq(db.emailPreferences.workspaceId, workspaceId), db.eq(db.emailPreferences.userId, memberId)));
    expect(row!.types).toMatchObject({ export_ready: false, sharing: true });
    expect((await request(http).get('/api/email/preferences')).status).toBe(401);
  });

  it('attribution resolves matter and client-matter from threads, grids, projects, tasks and agent runs', async () => {
    const d = db.getDb();
    const [proj] = await d.insert(db.projects).values({ workspaceId, ownerId, name: `Attr ${run}` }).returning();
    const [matter] = await d.insert(db.matters).values({ workspaceId, ownerId, name: `Attr matter ${run}`, projectId: proj!.id }).returning();
    const [cm] = await d.insert(db.clientMatters).values({ workspaceId, clientNumber: `C${run}`, matterNumber: '001', matterName: 'Acme v Beta' }).returning();
    const [thread] = await d.insert(db.threads).values({ workspaceId, ownerId, title: 'Tagged' }).returning();
    const [grid] = await d.insert(db.grids).values({ workspaceId, projectId: proj!.id, ownerId, name: 'G' }).returning();
    const [runRow] = await d.insert(db.agentRuns).values({ workspaceId, userId: ownerId, task: 't', context: { sources: [], projectIds: [], fileIds: [] } }).returning();
    await d.insert(db.tasks).values({ workspaceId, matterId: matter!.id, title: 'Agent task', assigneeType: 'agent', agentRunId: runRow!.id, createdBy: ownerId });
    await d.insert(db.clientMatterTags).values({ workspaceId, resourceType: 'thread', resourceId: thread!.id, clientMatterId: cm!.id });

    const base = { workspaceId };
    expect(await aiMod.resolveAttribution({ ...base, matterId: matter!.id })).toMatchObject({ matterId: matter!.id });
    expect(await aiMod.resolveAttribution({ ...base, projectIds: [proj!.id] })).toMatchObject({ matterId: matter!.id, clientMatterId: null });
    expect(await aiMod.resolveAttribution({ ...base, threadId: thread!.id })).toMatchObject({ matterId: null, clientMatterId: cm!.id });
    expect(await aiMod.resolveAttribution({ ...base, gridId: grid!.id })).toMatchObject({ matterId: matter!.id });
    expect(await aiMod.resolveAttribution({ ...base, agentRunId: runRow!.id })).toMatchObject({ matterId: matter!.id });
    expect(await aiMod.resolveAttribution({ ...base, threadId: randomUUID() })).toEqual({ matterId: null, clientMatterId: null });
    // Never crosses workspaces.
    expect(await aiMod.resolveAttribution({ workspaceId: randomUUID(), gridId: grid!.id })).toEqual({ matterId: null, clientMatterId: null });

    // A model call inside withAttribution is recorded with both ids (and an explicit context wins).
    await aiMod.withAttribution({ matterId: matter!.id, clientMatterId: cm!.id }, async () => {
      await aiMod.callLLM({ task: 'title', tier: 'fast', model: 'x', system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 20 }, { workspaceId, userId: ownerId, feature: 'assist' });
    });
    await aiMod.callLLM({ task: 'title', tier: 'fast', model: 'x', system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 20 }, { workspaceId, userId: ownerId, feature: 'grid' });
    const rows = await d.select().from(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId));
    expect(rows.filter((r) => r.matterId === matter!.id && r.clientMatterId === cm!.id && r.feature === 'assist')).toHaveLength(1);
    expect(rows.filter((r) => r.feature === 'grid' && r.matterId === null)).toHaveLength(1);

    const cost = await owner.get('/api/cost/matters?days=7');
    expect(cost.status).toBe(200);
    expect(cost.body.rows.find((r: { matterId: string | null }) => r.matterId === matter!.id)).toMatchObject({ label: `Attr matter ${run}` });
    expect(cost.body.byClientMatter[0]).toMatchObject({ clientMatterId: cm!.id, label: `C${run}-001 Acme v Beta` });
    expect(cost.body.attributedCostUsd).toBeGreaterThan(0);
    expect(cost.body.unattributedCostUsd).toBeGreaterThan(0);
    expect((await member.get('/api/cost/matters')).status).toBe(403);
  });

  it('SCIM profile attributes (title, department, practice area) feed the usage breakdowns', async () => {
    const token = (await owner.post('/api/scim/tokens').send({ name: 'Okta' })).body.token as string;
    const created = await scim('post', '/Users', token, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', ENT, EDU], userName: email('scim'), displayName: 'Sam Scim', active: true,
      title: 'Senior Associate', [ENT]: { department: 'Litigation' }, [EDU]: { practiceArea: 'Disputes' },
    });
    expect(created.status).toBe(201);
    const scimUserId = created.body.id as string;
    expect(created.body.title).toBe('Senior Associate');
    expect(created.body[ENT]).toEqual({ department: 'Litigation' });
    expect(created.body[EDU]).toEqual({ practiceArea: 'Disputes' });

    // PATCH by path keeps the other attributes.
    const patched = await scim('patch', `/Users/${scimUserId}`, token, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'title', value: 'Partner' }],
    });
    expect(patched.status).toBe(200);
    expect(patched.body.title).toBe('Partner');
    expect(patched.body[EDU]).toEqual({ practiceArea: 'Disputes' });
    const viaExt = await scim('patch', `/Users/${scimUserId}`, token, {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: `${EDU}:practiceArea`, value: 'Commercial' }],
    });
    expect(viaExt.body[EDU]).toEqual({ practiceArea: 'Commercial' });

    const profiles = await owner.get('/api/cost/profiles');
    expect(profiles.body).toEqual([{ userId: scimUserId, jobTitle: 'Partner', practiceArea: 'Commercial', department: 'Litigation', source: 'scim' }]);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'scim.provision')));
    expect(audit.some((a) => (a.metadata as { op?: string }).op === 'user.profile')).toBe(true);

    // Usage by that user (and by an unprofiled one) rolls up by attribute.
    const d = db.getDb();
    await d.insert(db.usageEvents).values([
      { workspaceId, userId: scimUserId, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 1_000_000, outputTokens: 0 },
      { workspaceId, userId: ownerId, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 500_000, outputTokens: 0 },
    ]);
    const byPa = await owner.get('/api/cost/breakdown?by=practiceArea&days=7');
    expect(byPa.status).toBe(200);
    const commercial = byPa.body.rows.find((r: { key: string }) => r.key === 'Commercial');
    expect(commercial).toMatchObject({ users: 1, calls: 1 });
    expect(commercial.costUsd).toBeCloseTo(3, 5); // 1M standard input tokens at $3 per million
    expect(byPa.body.rows.some((r: { key: string }) => r.key === '(not set)')).toBe(true);
    const byTitle = await owner.get('/api/cost/breakdown?by=jobTitle');
    expect(byTitle.body.rows.some((r: { key: string }) => r.key === 'Partner')).toBe(true);
    expect((await owner.get('/api/cost/breakdown?by=salary')).status).toBe(400);
    expect((await member.get('/api/cost/breakdown')).status).toBe(403);
    void memberId;
  });

  it('recommendations list features and setup steps not enabled yet, for admins', async () => {
    const r = await owner.get('/api/cost/recommendations');
    expect(r.status).toBe(200);
    const keys = r.body.items.map((i: { key: string }) => i.key);
    expect(keys).toContain('email'); // transport is log
    expect(keys).toContain('custom_agents');
    expect(keys).toContain('api');
    expect(keys).toContain('playbooks');
    // Turning a feature off adds it; setting up something removes its entry.
    expect((await owner.put('/api/admin/features').send({ features: [{ key: 'web_search', enabled: false, scope: 'workspace', groupIds: [] }] })).status).toBe(200);
    expect((await owner.get('/api/cost/recommendations')).body.items.map((i: { key: string }) => i.key)).toContain('feature:web_search');
    expect((await owner.post('/api/api-keys').send({ name: 'k', scopes: ['files:read'] })).status).toBe(201);
    expect((await owner.get('/api/cost/recommendations')).body.items.map((i: { key: string }) => i.key)).not.toContain('api');
    for (const i of r.body.items) expect(i).toEqual({ key: expect.any(String), label: expect.any(String), description: expect.any(String), reason: expect.any(String), settingsPath: expect.stringMatching(/^\//) });
    expect((await member.get('/api/cost/recommendations')).status).toBe(403);
  });
});
