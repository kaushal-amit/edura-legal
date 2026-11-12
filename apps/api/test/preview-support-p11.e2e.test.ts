/**
 * Phase 11 — B3: preview features (terms gate), optional AI services (opt-in gate and audit), in-app support (lifecycle,
 * permissions, notifications, operator view), the sensitive-exports capability in the UI routes, saved Insights
 * questions and the Insights .docx / .pptx reports. Runs against the compiled API (dist/), Postgres and Redis.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const queue = require('@edura/queue') as typeof import('@edura/queue');
const shared = require('@edura/shared') as typeof import('@edura/shared');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from preview_terms_acceptances limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[preview-support-p11] Postgres/Redis not reachable (or phase11-p.sql not applied): skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'psp11.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe.skipIf(!ok)('Preview features, AI services, support and Insights extras', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let member2: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let operator: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let opWorkspaceId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    process.env.SOURCES_HEALTH_CHECK = 'off';
    process.env.SUPPORT_OPERATOR_EMAILS = `someone-else@${DOMAIN}, ${email('operator').toUpperCase()}`;
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    [owner, admin, member, member2, viewer, operator] = Array.from({ length: 6 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `PSP11 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ids.owner = s.body.user.id;
    for (const [who, role, agent] of [['admin', 'admin', admin], ['member', 'member', member], ['member2', 'member', member2], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'x' });
      ids[who] = r.body.user.id;
    }
    const o = await signupVerified(operator, { email: email('operator'), password: PASSWORD, name: 'Sam Support', workspaceName: `Vendor ${run}` });
    opWorkspaceId = o.body.workspace.id;
  }, 120_000);

  afterAll(async () => {
    delete process.env.SUPPORT_OPERATOR_EMAILS;
    const d = db.getDb();
    for (const ws of [workspaceId, opWorkspaceId].filter(Boolean)) {
      const fs = await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, ws));
      const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
      for (const f of fs) await retrieval.deleteFile(f.id).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, ws));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, ws));
      await d.delete(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, ws));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  // ───────────────────────── preview features ─────────────────────────

  describe('preview terms gate', () => {
    it('marks preview features and keeps them off until the terms are accepted', async () => {
      expect(shared.PREVIEW_FEATURE_KEYS).toEqual(expect.arrayContaining(['mcp_server', 'watch_gap_analysis', 'agent_schedules']));
      const f = await member.get('/api/features');
      expect(f.body.preview).toEqual(expect.arrayContaining(['agent_schedules']));
      expect(f.body.flags.agent_schedules).toBe(false);
      expect((await member.get('/api/agent-schedules')).status).toBe(403);
      const list = await admin.get('/api/admin/features');
      expect(list.body.find((x: { key: string }) => x.key === 'agent_schedules')).toMatchObject({ stage: 'preview', previewTermsAccepted: false, enabled: false });
      expect(list.body.find((x: { key: string }) => x.key === 'translate').stage).toBe('ga');
      // Enabling before acceptance is refused.
      const r = await admin.put('/api/admin/features').send({ features: [{ key: 'agent_schedules', enabled: true, scope: 'workspace', groupIds: [] }] });
      expect(r.status).toBe(403);
      expect(r.body.message).toMatch(/preview terms/i);
    });

    it('records who accepted which terms version, once per workspace; only admins accept', async () => {
      const t = await admin.get('/api/preview/terms');
      expect(t.status).toBe(200);
      expect(t.body).toMatchObject({ version: shared.PREVIEW_TERMS_VERSION, accepted: false, acceptance: null });
      expect((await member.get('/api/preview/terms')).status).toBe(403);
      expect((await member.post('/api/preview/terms/accept').send({ version: t.body.version, confirm: true })).status).toBe(403);
      expect((await admin.post('/api/preview/terms/accept').send({ version: '1999-01-01', confirm: true })).status).toBe(409);
      expect((await admin.post('/api/preview/terms/accept').send({ version: t.body.version })).status).toBe(400); // must confirm
      const a = await admin.post('/api/preview/terms/accept').send({ version: t.body.version, confirm: true });
      expect(a.status).toBe(200);
      expect(a.body.accepted).toBe(true);
      expect(a.body.acceptance.acceptedBy.id).toBe(ids.admin);
      // Accepting again changes nothing (still one record, by the first admin).
      const again = await owner.post('/api/preview/terms/accept').send({ version: t.body.version, confirm: true });
      expect(again.body.history).toHaveLength(1);
      expect(again.body.acceptance.acceptedBy.id).toBe(ids.admin);
      const audit = await owner.get('/api/admin/audit?action=preview.terms_accept');
      expect(audit.body.items).toHaveLength(1);
    });

    it('then lets an admin enable a preview feature, and the releases panel shows the rollout', async () => {
      let rel = await admin.get('/api/admin/releases');
      expect(rel.status).toBe(200);
      expect(rel.body.termsAccepted).toBe(true);
      expect(rel.body.features.find((x: { key: string }) => x.key === 'agent_schedules').state).toBe('off');
      expect((await admin.put('/api/admin/features').send({ features: [{ key: 'agent_schedules', enabled: true, scope: 'workspace', groupIds: [] }] })).status).toBe(200);
      expect((await member.get('/api/features')).body.flags.agent_schedules).toBe(true);
      expect((await member.get('/api/agent-schedules')).status).toBe(200);
      // Metered like normal usage: creating a schedule is counted for the feature.
      const c = await member.post('/api/agent-schedules').send({ name: 'Weekly', task: 'Summarise new contracts', cron: '0 8 * * 1', timezone: 'UTC' });
      expect(c.status).toBe(201);
      rel = await admin.get('/api/admin/releases');
      const sched = rel.body.features.find((x: { key: string }) => x.key === 'agent_schedules');
      expect(sched).toMatchObject({ state: 'workspace', stage: 'preview' });
      expect(sched.usage30d.actions).toBeGreaterThan(0);
      expect(sched.usage30d.users).toBe(1);
      expect(rel.body.features.find((x: { key: string }) => x.key === 'mcp_server').state).toBe('off');
      expect((await member.get('/api/admin/releases')).status).toBe(403);
    });
  });

  // ───────────────────────── optional AI services ─────────────────────────

  describe('optional AI services', () => {
    it('lists the data handling and keeps the services (and their features) off until accepted', async () => {
      const l = await admin.get('/api/ai-services');
      expect(l.status).toBe(200);
      const web = l.body.find((s: { id: string }) => s.id === 'web_search_provider');
      expect(web).toMatchObject({ status: 'not_accepted', hipaaEligible: false, featureLabels: ['Web search'] });
      expect(web.region).toBeTruthy(); expect(web.retention).toBeTruthy(); expect(web.subprocessors.length).toBeGreaterThan(0);
      expect((await member.get('/api/ai-services')).status).toBe(403);
      const f = await member.get('/api/features');
      expect(f.body.flags.web_search).toBe(false);
      expect(f.body.servicesPending).toEqual(expect.arrayContaining(['web_search', 'dictation']));
      // Switching on without accepting is refused; a stale version is refused.
      expect((await admin.put('/api/ai-services/web_search_provider').send({ enabled: true })).status).toBe(403);
      expect((await admin.post('/api/ai-services/web_search_provider/accept').send({ version: 'old', confirm: true })).status).toBe(409);
      expect((await member.post('/api/ai-services/web_search_provider/accept').send({ version: web.version, confirm: true })).status).toBe(403);
      expect((await admin.post('/api/ai-services/nope/accept').send({ version: 'x', confirm: true })).status).toBe(404);
    });

    it('records and audits an acceptance; members then see the notice and the feature', async () => {
      const web = (await admin.get('/api/ai-services')).body.find((s: { id: string }) => s.id === 'web_search_provider');
      const a = await admin.post('/api/ai-services/web_search_provider/accept').send({ version: web.version, confirm: true });
      expect(a.status).toBe(200);
      const after = a.body.find((s: { id: string }) => s.id === 'web_search_provider');
      expect(after).toMatchObject({ status: 'enabled', acceptedVersion: web.version });
      expect(after.acceptedBy.id).toBe(ids.admin);
      const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'ai_service.accept')));
      expect(audit).toHaveLength(1);
      expect(audit[0]!.userId).toBe(ids.admin);
      expect(audit[0]!.metadata).toMatchObject({ version: web.version, hipaaEligible: false });
      expect((await member.get('/api/features')).body.flags.web_search).toBe(true);
      const notices = await member.get('/api/ai-services/notices');
      expect(notices.status).toBe(200);
      expect(notices.body.find((n: { id: string }) => n.id === 'web_search_provider')).toMatchObject({ enabled: true });
      expect(notices.body.find((n: { id: string }) => n.id === 'browser_dictation')).toMatchObject({ enabled: false });
      // Switched off again: the feature follows.
      expect((await admin.put('/api/ai-services/web_search_provider').send({ enabled: false })).status).toBe(200);
      expect((await member.get('/api/features')).body.flags.web_search).toBe(false);
      expect((await admin.put('/api/ai-services/web_search_provider').send({ enabled: true })).status).toBe(200);
      expect((await member.get('/api/features')).body.flags.web_search).toBe(true);
    });
  });

  // ───────────────────────── support ─────────────────────────

  describe('support requests', () => {
    let reqId: string;
    let attId: string;

    it('shows the support tier from the plan and its target times', async () => {
      const o = await member.get('/api/support/overview');
      expect(o.status).toBe(200);
      expect(shared.SUPPORT_TIERS).toContain(o.body.tier);
      expect(o.body.targets.S1.responseHours).toBe(shared.SUPPORT_TARGETS[o.body.tier as 'standard'].S1.responseHours);
      expect(o.body.statusPagePath).toBe('/status');
      expect(o.body.operator).toBe(false);
      expect((await operator.get('/api/support/overview')).body.operator).toBe(true);
    });

    it('a member opens a request with an attachment and an affected item; admins are notified', async () => {
      const bad = await member.post('/api/support/requests').field('subject', 'x').field('description', 'short').field('severity', 'S9').field('category', 'bug');
      expect(bad.status).toBe(400);
      const r = await member.post('/api/support/requests')
        .field('subject', 'Exports fail for one project')
        .field('description', 'Downloading the review table export returns an error every time.')
        .field('severity', 'S2').field('category', 'bug')
        .field('objectType', 'project').field('objectLink', '/vault/abc')
        .attach('files', Buffer.from('error log line 1\nline 2'), 'error.txt');
      expect(r.status).toBe(201);
      reqId = r.body.id;
      expect(r.body.reference).toBe('SUP-0001');
      expect(r.body).toMatchObject({ status: 'open', severity: 'S2', category: 'bug', object: { type: 'project', link: '/vault/abc' } });
      expect(r.body.attachments).toHaveLength(1);
      attId = r.body.attachments[0].id;
      expect(new Date(r.body.responseDueAt).getTime()).toBeGreaterThan(Date.now());
      expect((await member.post('/api/support/requests').field('subject', 'abc').field('description', 'Absolute links are refused here.').field('severity', 'S4').field('category', 'other').field('objectLink', 'https://evil.example')).status).toBe(400);
      const n = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'support.created')));
      expect(new Set(n.map((x) => x.userId))).toEqual(new Set([ids.owner, ids.admin]));
      expect(shared.emailTypeForKind('support.created')).toBe('support_update');
      // The operators are emailed.
      const mail = await db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
      expect(mail.some((m) => m.to.toLowerCase() === email('operator') && m.subject.includes('SUP-0001'))).toBe(true);
    });

    it('only the requester, workspace admins and operators can see it', async () => {
      expect((await member.get(`/api/support/requests/${reqId}`)).status).toBe(200);
      expect((await admin.get(`/api/support/requests/${reqId}`)).status).toBe(200);
      expect((await member2.get(`/api/support/requests/${reqId}`)).status).toBe(404);
      expect((await member2.get('/api/support/requests')).body).toHaveLength(0);
      expect((await member2.get('/api/support/requests?scope=workspace')).status).toBe(403);
      expect((await admin.get('/api/support/requests')).body.map((x: { id: string }) => x.id)).toContain(reqId);
      // A viewer can still ask for help.
      const v = await viewer.post('/api/support/requests').send({ subject: 'Cannot download', description: 'The download button is greyed out for me.', severity: 'S4', category: 'access' });
      expect(v.status).toBe(201);
      expect(v.body.reference).toBe('SUP-0002');
      // Attachments download for the requester, not for others.
      const dl = await member.get(`/api/support/requests/${reqId}/attachments/${attId}`).buffer(true).parse(binary);
      expect(dl.status).toBe(200);
      expect((dl.body as Buffer).toString()).toContain('error log line 1');
      expect((await member2.get(`/api/support/requests/${reqId}/attachments/${attId}`)).status).toBe(404);
    });

    it('the operator view lists every workspace\'s requests; others get 404', async () => {
      expect((await owner.get('/api/support/operator/requests')).status).toBe(404);
      const l = await operator.get('/api/support/operator/requests');
      expect(l.status).toBe(200);
      const mine = l.body.filter((x: { workspace: { id: string } }) => x.workspace.id === workspaceId);
      expect(mine.map((x: { reference: string }) => x.reference)).toEqual(['SUP-0001', 'SUP-0002']); // S2 before S4
      expect((await operator.get(`/api/support/requests/${reqId}`)).body.viewerIsOperator).toBe(true);
    });

    it('operator replies set the first response and notify the requester; the requester resolves', async () => {
      const c = await operator.post(`/api/support/requests/${reqId}/comments`).send({ body: 'Thanks, we are looking into it.' });
      expect(c.status).toBe(201);
      expect(c.body.fromSupport).toBe(true);
      const d = await member.get(`/api/support/requests/${reqId}`);
      expect(d.body.status).toBe('in_progress');
      expect(d.body.firstResponseAt).toBeTruthy();
      expect(d.body.comments).toHaveLength(1);
      const n = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.userId, ids.member!), db.eq(db.notifications.kind, 'support.reply')));
      expect(n).toHaveLength(1);
      expect(n[0]!.link).toBe(`/support/${reqId}`);
      // The requester cannot change severity, but can resolve; a status change notifies the admins.
      expect((await member.patch(`/api/support/requests/${reqId}`).send({ severity: 'S1' })).status).toBe(403);
      expect((await member.patch(`/api/support/requests/${reqId}`).send({ status: 'in_progress' })).status).toBe(403);
      expect((await member2.patch(`/api/support/requests/${reqId}`).send({ status: 'resolved' })).status).toBe(404);
      const res = await member.patch(`/api/support/requests/${reqId}`).send({ status: 'resolved' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('resolved');
      const sn = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'support.status')));
      expect(sn.map((x) => x.userId)).toEqual(expect.arrayContaining([ids.owner, ids.admin]));
      expect(sn.some((x) => x.userId === ids.member)).toBe(false); // never the actor
      // A customer comment reopens it; an admin can raise the severity.
      await member.post(`/api/support/requests/${reqId}/comments`).send({ body: 'It happened again.' });
      expect((await member.get(`/api/support/requests/${reqId}`)).body.status).toBe('open');
      const up = await admin.patch(`/api/support/requests/${reqId}`).send({ severity: 'S1' });
      expect(up.status).toBe(200);
      expect(up.body.severity).toBe('S1');
      const audit = await owner.get('/api/admin/audit?action=support.update');
      expect(audit.body.items.length).toBeGreaterThanOrEqual(2);
    });
  });

  // ───────────────────────── sensitive exports + Insights extras ─────────────────────────

  describe('sensitive exports and Insights extras', () => {
    let qid: string;

    it('the export policy gates admin exports and the Insights report', async () => {
      const p = await admin.get('/api/admin/export-policy');
      expect(p.body).toMatchObject({ roles: ['owner', 'admin'], canExport: true });
      expect((await member.get('/api/admin/export-policy')).body.canExport).toBe(false);
      expect((await admin.put('/api/admin/export-policy').send({ roles: ['owner', 'admin', 'member'] })).status).toBe(403); // owners only
      expect((await owner.put('/api/admin/export-policy').send({ roles: ['admin'] })).status).toBe(400); // owners always included
      expect((await owner.put('/api/admin/export-policy').send({ roles: ['owner'] })).status).toBe(200);
      expect((await admin.post('/api/admin/exports').send({ kind: 'audit', days: 30 })).status).toBe(403);
      expect((await admin.get('/api/insights/report?format=docx')).status).toBe(403);
      expect((await owner.post('/api/admin/exports').send({ kind: 'audit', days: 30 })).status).toBe(202);
      expect((await owner.put('/api/admin/export-policy').send({ roles: ['owner', 'admin'] })).status).toBe(200);
      expect((await admin.post('/api/admin/exports').send({ kind: 'usage', days: 30 })).status).toBe(202);
    });

    it('saves an analytics question and re-runs it on demand (admins only)', async () => {
      const spec = { metric: 'feature_actions', groupBy: 'feature', period: '30d', filters: { feature: null } };
      expect((await member.post('/api/insights/questions').send({ name: 'x', spec })).status).toBe(403);
      expect((await admin.post('/api/insights/questions').send({ name: '', spec })).status).toBe(400);
      const c = await admin.post('/api/insights/questions').send({ name: 'Actions by feature', question: 'What do people use?', spec, scheduleWeekly: true, scheduleDay: 1 });
      expect(c.status).toBe(201);
      qid = c.body.id;
      expect(c.body).toMatchObject({ name: 'Actions by feature', scheduleWeekly: true, lastRunAt: null });
      const r = await admin.post(`/api/insights/questions/${qid}/run`);
      expect(r.status).toBe(200);
      expect(r.body.series.metric).toBe('feature_actions');
      expect(r.body.series.groupBy).toBe('feature');
      expect(typeof r.body.answer).toBe('string');
      expect(r.body.question.lastRunAt).toBeTruthy();
      const u = await admin.patch(`/api/insights/questions/${qid}`).send({ name: 'Feature use', scheduleWeekly: false });
      expect(u.body).toMatchObject({ name: 'Feature use', scheduleWeekly: false });
      expect((await admin.get('/api/insights/questions')).body.map((x: { id: string }) => x.id)).toContain(qid);
    });

    it('emails weekly saved questions (worker job)', async () => {
      const ai = require('@edura/ai') as typeof import('@edura/ai');
      await admin.patch(`/api/insights/questions/${qid}`).send({ scheduleWeekly: true });
      const sent = await ai.runWeeklyInsightQuestions(new Date(), { workspaceId, force: true, enqueue: false });
      expect(sent).toBe(1);
      const mail = await db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId));
      expect(mail.some((m) => m.subject === 'Weekly analytics: Feature use')).toBe(true);
    });

    it('exports the Insights view as a valid .docx report and .pptx deck', async () => {
      const docx = await owner.get('/api/insights/report?format=docx&days=30').buffer(true).parse(binary);
      expect(docx.status).toBe(200);
      expect(docx.headers['content-type']).toContain('wordprocessingml');
      const d = docx.body as Buffer;
      expect(d.subarray(0, 2).toString()).toBe('PK');
      expect(d.includes(Buffer.from('word/document.xml'))).toBe(true);
      const pptx = await owner.get(`/api/insights/report?format=pptx&days=30&questionId=${qid}`).buffer(true).parse(binary);
      expect(pptx.status).toBe(200);
      expect(pptx.headers['content-type']).toContain('presentationml');
      const p = pptx.body as Buffer;
      expect(p.subarray(0, 2).toString()).toBe('PK');
      expect(p.includes(Buffer.from('ppt/presentation.xml'))).toBe(true);
      expect((await owner.get('/api/insights/report?format=pdf')).status).toBe(400);
      const audit = await owner.get('/api/admin/audit?action=insights.report_export');
      expect(audit.body.items).toHaveLength(2);
      expect((await admin.delete(`/api/insights/questions/${qid}`)).status).toBe(204);
    });
  });
});
