/**
 * Phase 13 — V: answer feedback (CRUD, permissions, Insights aggregation, feedback → eval case, CSV export), value
 * realisation (assumptions, calculation, breakdowns, intake SLA, the .docx / .pptx report), the sensitive-exports rule
 * on these exports, and the adoption rollup (funnel, cohorts, active users, quality rates) on seeded events.
 * Runs against the compiled API (dist/), Postgres and Redis.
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
      db.getDb().execute(db.sql`select 1 from answer_feedback, adoption_daily limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    await Promise.race([queue.redisConnection().ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[value-p13] Postgres/Redis not reachable (or phase13-v.sql not applied): skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = 'vp13.edura.test';
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const DAY = 86_400_000;
const ago = (days: number, hours = 0) => new Date(Date.now() - days * DAY - hours * 3_600_000);

const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe.skipIf(!ok)('Phase 13 — V: feedback, value and adoption', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let member2: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let ws: string;
  let rollupWs: string | null = null;
  const ids: Record<string, string> = {};
  const extraUsers: string[] = [];
  const d = () => db.getDb();

  beforeAll(async () => {
    process.env.SOURCES_HEALTH_CHECK = 'off';
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    [owner, admin, member, member2, viewer] = Array.from({ length: 5 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `VP13 ${run}` });
    expect(s.status).toBe(201);
    ws = s.body.workspace.id;
    ids.owner = s.body.user.id;
    for (const [who, role, agent] of [['admin', 'admin', admin], ['member', 'member', member], ['member2', 'member', member2], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'x' });
      ids[who] = r.body.user.id;
    }

    // Content owned by the member: a project with one file (and its text), a thread with a cited answer, a grid cell.
    const [p] = await d().insert(db.projects).values({ workspaceId: ws, ownerId: ids.member!, name: 'VP13 project' }).returning();
    ids.project = p!.id;
    const [f] = await d().insert(db.files).values({
      workspaceId: ws, projectId: p!.id, uploadedBy: ids.member!, name: 'msa.txt', mimeType: 'text/plain', ext: 'txt', sizeBytes: 10, sha256: 'x',
      storageKey: `${ws}/vp13-${run}.enc`, status: 'ready',
    }).returning();
    ids.file = f!.id;
    await d().insert(db.fileTexts).values({ fileId: f!.id, text: 'Either party may terminate on 60 days notice.' });
    const [t] = await d().insert(db.threads).values({ workspaceId: ws, ownerId: ids.member!, title: 'Termination' }).returning();
    ids.thread = t!.id;
    await d().insert(db.messages).values({ threadId: t!.id, role: 'user', content: 'What is the termination notice period?', createdAt: ago(0, 2) });
    const cite = (verification: string) => ({
      n: 1, target: { kind: 'file', fileId: f!.id, fileName: 'msa.txt', projectId: p!.id, page: null }, quote: '60 days notice', verification,
    });
    const [m] = await d().insert(db.messages).values({
      threadId: t!.id, role: 'assistant', content: 'The notice period is 60 days [[c:1]].', model: 'claude-test', createdAt: ago(0, 1),
      citations: [cite('verified'), cite('unchecked')] as never,
    }).returning();
    ids.message = m!.id;
    const [vt] = await d().insert(db.threads).values({ workspaceId: ws, ownerId: ids.viewer!, title: 'Viewer thread' }).returning();
    const [vm] = await d().insert(db.messages).values({ threadId: vt!.id, role: 'assistant', content: 'Answer.' }).returning();
    ids.viewerThread = vt!.id; ids.viewerMessage = vm!.id;
    const [g] = await d().insert(db.grids).values({ workspaceId: ws, projectId: p!.id, ownerId: ids.member!, name: 'VP13 grid' }).returning();
    const [col] = await d().insert(db.gridColumns).values({ gridId: g!.id, ordinal: 0, title: 'Notice', prompt: 'What is the notice period?', type: 'text' }).returning();
    const [row] = await d().insert(db.gridRows).values({ gridId: g!.id, fileId: f!.id, ordinal: 0 }).returning();
    const [cell] = await d().insert(db.gridCells).values({ gridId: g!.id, rowId: row!.id, columnId: col!.id, status: 'done', value: '60 days' }).returning();
    ids.grid = g!.id; ids.cell = cell!.id;
  }, 120_000);

  afterAll(async () => {
    for (const w of [ws, rollupWs].filter((x): x is string => !!x)) {
      await d().delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, w));
      await d().delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, w));
      await d().delete(db.evalSets).where(db.eq(db.evalSets.workspaceId, w));
      await d().delete(db.notifications).where(db.eq(db.notifications.workspaceId, w));
      await d().delete(db.workspaces).where(db.eq(db.workspaces.id, w));
    }
    if (extraUsers.length) await d().delete(db.users).where(db.inArray(db.users.id, extraUsers));
    await d().delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  // ───────────────────────── feedback ─────────────────────────

  describe('answer feedback', () => {
    it('lets a reader rate an answer, replace the rating and read it back per container', async () => {
      const up = await member.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.message, rating: 'up', reasons: ['inaccurate'], comment: 'ignored' });
      expect(up.status).toBe(200);
      expect(up.body).toMatchObject({ rating: 'up', reasons: [], comment: '' }); // reasons only kept for a thumbs down
      const down = await member.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.message, rating: 'down', reasons: ['missing_citation', 'inaccurate', 'inaccurate'], comment: 'Cites the wrong clause' });
      expect(down.status).toBe(200);
      expect(down.body.reasons).toEqual(['missing_citation', 'inaccurate']);
      const mine = await member.get(`/api/feedback/mine?resourceType=message&scopeId=${ids.thread}`);
      expect(mine.status).toBe(200);
      expect(mine.body).toHaveLength(1);
      expect(mine.body[0]).toMatchObject({ resourceId: ids.message, rating: 'down', comment: 'Cites the wrong clause' });
      const [row] = await d().select().from(db.answerFeedback).where(db.eq(db.answerFeedback.resourceId, ids.message!));
      expect(row).toMatchObject({ feature: 'assist', scopeId: ids.thread, model: 'claude-test', promptVersion: 'assist:answer' });
      expect(row!.context).toMatchObject({ citations: 2, verified: 1 });
      expect(JSON.stringify(row)).not.toContain('termination notice period'); // no prompt text copied
    });

    it('refuses resources the caller cannot read and validates input', async () => {
      expect([403, 404]).toContain((await member2.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.message, rating: 'up' })).status);
      expect([403, 404]).toContain((await member2.put('/api/feedback').send({ resourceType: 'grid_cell', resourceId: ids.cell, rating: 'up' })).status);
      expect((await member.put('/api/feedback').send({ resourceType: 'message', resourceId: randomUUID(), rating: 'up' })).status).toBe(404);
      expect((await member.put('/api/feedback').send({ resourceType: 'nope', resourceId: ids.message, rating: 'up' })).status).toBe(400);
      expect((await member.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.message, rating: 'meh' })).status).toBe(400);
      expect((await member.del(`/api/feedback/nope/${ids.message}`)).status).toBe(400);
    });

    it('lets a viewer rate (read-only role) and remove their own rating', async () => {
      expect((await viewer.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.viewerMessage, rating: 'up' })).status).toBe(200);
      expect((await viewer.del(`/api/feedback/message/${ids.viewerMessage}`)).status).toBe(204);
      expect((await viewer.del(`/api/feedback/message/${ids.viewerMessage}`)).status).toBe(404);
      expect((await viewer.put('/api/feedback').send({ resourceType: 'message', resourceId: ids.viewerMessage, rating: 'up' })).status).toBe(200);
    });

    it('rates a grid cell with a prompt-version hash', async () => {
      const r = await member.put('/api/feedback').send({ resourceType: 'grid_cell', resourceId: ids.cell, rating: 'down', reasons: ['wrong_source'] });
      expect(r.status).toBe(200);
      const [row] = await d().select().from(db.answerFeedback).where(db.eq(db.answerFeedback.resourceId, ids.cell!));
      expect(row!.feature).toBe('grid');
      expect(row!.promptVersion).toMatch(/^grid_column:[0-9a-f]{10}$/);
    });

    it('aggregates for admins only: rate by feature, reasons and recent negatives with links', async () => {
      expect((await member.get('/api/insights/feedback')).status).toBe(403);
      const r = await admin.get('/api/insights/feedback?days=30');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ total: 3, up: 1, down: 2 });
      expect(r.body.score).toBeCloseTo(1 / 3, 2);
      expect(r.body.byFeature.find((f: { feature: string }) => f.feature === 'assist')).toMatchObject({ up: 1, down: 1, score: 0.5 });
      expect(r.body.byFeature.find((f: { feature: string }) => f.feature === 'grid')).toMatchObject({ up: 0, down: 1, score: 0 });
      expect(r.body.byReason.find((x: { reason: string }) => x.reason === 'inaccurate').count).toBe(1);
      expect(r.body.byReason.find((x: { reason: string }) => x.reason === 'wrong_source').count).toBe(1);
      const neg = r.body.recentNegative.find((x: { resourceId: string }) => x.resourceId === ids.message);
      expect(neg).toMatchObject({ link: `/t/${ids.thread}`, comment: 'Cites the wrong clause', user: { id: ids.member } });
      expect(r.body.recentNegative.find((x: { resourceId: string }) => x.resourceId === ids.cell).link).toBe(`/grids/${ids.grid}`);
      const g = await admin.get('/api/insights/feedback?days=30&feature=grid');
      expect(g.body.total).toBe(1);
    });

    it('turns a thumbs-down into an eval case (idempotent), and refuses a thumbs-up', async () => {
      const list = (await admin.get('/api/insights/feedback?days=30')).body.recentNegative as { id: string; resourceType: string }[];
      const msg = list.find((x) => x.resourceType === 'message')!;
      expect((await member.post(`/api/insights/feedback/${msg.id}/eval-case`)).status).toBe(403);
      const c = await admin.post(`/api/insights/feedback/${msg.id}/eval-case`);
      expect(c.status).toBe(201);
      expect(c.body).toMatchObject({ evalSetName: 'From feedback: Assist', existing: false });
      const [ec] = await d().select().from(db.evalCases).where(db.eq(db.evalCases.id, c.body.evalCaseId));
      expect(ec!.input).toEqual({ question: 'What is the termination notice period?' });
      expect(ec!.fixtures).toEqual([{ name: 'msa.txt', text: 'Either party may terminate on 60 days notice.' }]);
      expect(ec!.metadata).toMatchObject({ source: 'feedback', feedbackId: msg.id, reasons: ['missing_citation', 'inaccurate'] });
      const again = await admin.post(`/api/insights/feedback/${msg.id}/eval-case`);
      expect(again.body).toMatchObject({ evalCaseId: c.body.evalCaseId, existing: true });
      const sets = await admin.get('/api/evals/sets');
      expect(sets.body.find((s: { id: string }) => s.id === c.body.evalSetId)).toMatchObject({ builtIn: false, caseCount: 1, feature: 'assist' });

      const cell = list.find((x) => x.resourceType === 'grid_cell')!;
      const gc = await admin.post(`/api/insights/feedback/${cell.id}/eval-case`);
      expect(gc.status).toBe(201);
      const [gec] = await d().select().from(db.evalCases).where(db.eq(db.evalCases.id, gc.body.evalCaseId));
      expect(gec!.input).toMatchObject({ document: 'msa.txt', columns: [{ title: 'Notice', prompt: 'What is the notice period?', type: 'text' }] });

      const [upRow] = await d().select().from(db.answerFeedback).where(db.eq(db.answerFeedback.resourceId, ids.viewerMessage!));
      expect((await admin.post(`/api/insights/feedback/${upRow!.id}/eval-case`)).status).toBe(400);
      expect((await admin.post(`/api/insights/feedback/${randomUUID()}/eval-case`)).status).toBe(404);
    });
  });

  // ───────────────────────── value ─────────────────────────

  describe('value realisation', () => {
    beforeAll(async () => {
      const [tpl] = await d().insert(db.matterTemplates).values({ workspaceId: ws, name: 'Commercial template', practiceArea: 'Commercial', definition: { phases: [] } }).returning();
      const [matter] = await d().insert(db.matters).values({ workspaceId: ws, ownerId: ids.member!, name: 'Acme MSA', templateId: tpl!.id }).returning();
      ids.matter = matter!.id;
      const [nda] = await d().insert(db.contracts).values({ workspaceId: ws, ownerId: ids.member!, fileId: ids.file!, title: 'Helix NDA', contractType: 'Mutual NDA' }).returning();
      const [msa] = await d().insert(db.contracts).values({ workspaceId: ws, ownerId: ids.member!, fileId: ids.file!, title: 'Acme MSA', contractType: 'MSA', matterId: matter!.id }).returning();
      const review = (contractId: string, at: Date, meta: Record<string, unknown> = { findings: 4, partial: false }) =>
        ({ workspaceId: ws, userId: ids.member!, action: 'contract.review' as const, resourceType: 'contract', resourceId: contractId, metadata: meta, createdAt: at });
      await d().insert(db.auditEvents).values([
        review(nda!.id, ago(2)), review(msa!.id, ago(3)),
        review(msa!.id, ago(3), { findings: 1, partial: true }), // a partial re-run is not a review
        review(msa!.id, ago(3), { update: ['playbookId'] }), // a settings change is not a review
        review(msa!.id, ago(40)), // previous period
        { workspaceId: ws, userId: ids.member!, action: 'citecheck.run', metadata: {}, createdAt: ago(1) },
        { workspaceId: ws, userId: ids.member!, action: 'ask_legal.ask', metadata: { status: 'answered' }, createdAt: ago(1) },
        { workspaceId: ws, userId: ids.member!, action: 'ask_legal.ask', metadata: { status: 'escalated' }, createdAt: ago(1) },
        { workspaceId: ws, userId: ids.member!, action: 'research.create', metadata: {}, createdAt: ago(1) },
        { workspaceId: ws, userId: ids.member!, action: 'chronology.create', metadata: {}, createdAt: ago(1) },
      ]);
      await d().insert(db.contractFindings).values([
        { contractId: msa!.id, ruleTitle: 'Liability', status: 'accepted' },
        { contractId: msa!.id, ruleTitle: 'Law', status: 'accepted' },
        { contractId: msa!.id, ruleTitle: 'Term', status: 'rejected' },
      ]);
      // Intake: one on time (first reply after 2 h), one late, one open past its due date.
      const [type] = await d().insert(db.intakeRequestTypes).values({ workspaceId: ws, name: 'NDA request', slaHours: 48 }).returning();
      const req = (n: number, v: Partial<typeof db.intakeRequests.$inferInsert>) => ({ workspaceId: ws, reference: `REQ-${run}-${n}`, title: `R${n}`, ...v });
      const reqs = await d().insert(db.intakeRequests).values([
        req(1, { typeId: type!.id, priority: 'high', createdAt: ago(5), dueAt: ago(3), resolvedAt: ago(4), assigneeId: ids.member!, status: 'resolved' }),
        req(2, { typeId: type!.id, priority: 'normal', createdAt: ago(5), dueAt: ago(4), resolvedAt: ago(2), status: 'resolved' }),
        req(3, { priority: 'normal', createdAt: ago(5), dueAt: ago(1), status: 'in_progress' }),
      ]).returning();
      await d().insert(db.intakeMessages).values([
        { requestId: reqs[0]!.id, body: 'Requester note', fromRequester: true, createdAt: ago(5, -1) },
        { requestId: reqs[0]!.id, body: 'Internal', internal: true, createdAt: ago(5, -1) },
        { requestId: reqs[0]!.id, body: 'On it', authorUserId: ids.member!, createdAt: ago(5, -2) },
      ]);
    });

    it('starts from documented defaults (shown as estimates) and counts every activity', async () => {
      expect((await member.get('/api/insights/value/assumptions')).status).toBe(403);
      const a = await admin.get('/api/insights/value/assumptions');
      expect(a.status).toBe(200);
      expect(a.body.configured).toBe(false);
      expect(a.body.settings.activities.contract_first_pass).toMatchObject({ minutes: 90, enabled: true, basis: 'default' });
      expect(a.body.settings.activities.nda_review.minutes).toBe(30);
      expect(a.body.sources.nda_review).toMatch(/NDA/);

      const v = await admin.get('/api/insights/value?days=30');
      expect(v.status).toBe(200);
      const by = (k: string) => v.body.byActivity.find((x: { activity: string }) => x.activity === k);
      expect(v.body.configured).toBe(false);
      expect(by('nda_review')).toMatchObject({ count: 1, minutes: 30, hours: 0.5 });
      expect(by('contract_first_pass')).toMatchObject({ count: 1, hours: 1.5 });
      expect(by('assist_answer').count).toBe(2); // the member's and the viewer's answers
      expect(by('grid_review_document').count).toBe(1);
      expect(by('intake_triage').count).toBe(3);
      expect(by('cite_check').count).toBe(1);
      expect(by('ask_legal_answer').count).toBe(1); // escalated questions are not counted
      expect(v.body.hoursSaved).toBeGreaterThan(0); // value shows from day one
      expect(v.body.costAvoided).toBeCloseTo(v.body.hoursSaved * 250, 1);
    });

    it('counts research, chronology and Ask Legal actions in the Insights feature breakdown', async () => {
      const o = await admin.get('/api/insights/overview?days=30');
      expect(o.status).toBe(200);
      const f = (k: string) => o.body.byFeature.find((x: { feature: string }) => x.feature === k)?.actions ?? 0;
      expect(f('research')).toBe(1);
      expect(f('chronology')).toBe(1);
      expect(f('citecheck')).toBe(1);
      expect(f('ask_legal')).toBe(2);
      expect(o.body.roi.byFeature.every((x: { hours: number }) => Number.isFinite(x.hours))).toBe(true);
    });

    it('saves per-workspace assumptions (admins only, validated) and recalculates', async () => {
      const cur = (await admin.get('/api/insights/value/assumptions')).body.settings;
      const next = {
        ...cur, currency: 'eur', rateBasis: 'outside_counsel', outsideCounselHourlyRate: 500,
        activities: { ...cur.activities, nda_review: { minutes: 60, enabled: true, basis: 'timed_sample', sampleSize: 12 }, contract_first_pass: { ...cur.activities.contract_first_pass, enabled: false } },
      };
      expect((await member.put('/api/insights/value/assumptions').send(next)).status).toBe(403);
      expect((await admin.put('/api/insights/value/assumptions').send({ ...next, blendedHourlyRate: -1 })).status).toBe(400);
      const s = await admin.put('/api/insights/value/assumptions').send(next);
      expect(s.status).toBe(200);
      expect(s.body).toMatchObject({ configured: true, updatedBy: { id: ids.admin } });
      expect(s.body.settings.currency).toBe('EUR');
      const v = await admin.get('/api/insights/value?days=30');
      const by = (k: string) => v.body.byActivity.find((x: { activity: string }) => x.activity === k);
      expect(by('nda_review')).toMatchObject({ count: 1, minutes: 60, hours: 1 });
      expect(by('contract_first_pass')).toMatchObject({ count: 1, minutes: 0, hours: 0 });
      expect(v.body).toMatchObject({ currency: 'EUR', rateBasis: 'outside_counsel', rate: 500, configured: true });
      expect(v.body.costAvoided).toBeCloseTo(v.body.hoursSaved * 500, 1);
      const audit = await d().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, ws), db.eq(db.auditEvents.action, 'value.assumptions_update')));
      expect(audit).toHaveLength(1);
    });

    it('reports period comparison, practice area, matter, service levels and intake SLA', async () => {
      // Re-enable first-pass reviews so the matter breakdown has hours.
      const cur = (await admin.get('/api/insights/value/assumptions')).body.settings;
      await admin.put('/api/insights/value/assumptions').send({ ...cur, activities: { ...cur.activities, contract_first_pass: { ...cur.activities.contract_first_pass, enabled: true } } });
      const r = await admin.get('/api/insights/value/report?days=30');
      expect(r.status).toBe(200);
      expect(r.body.previous.byActivity.find((x: { activity: string }) => x.activity === 'contract_first_pass').count).toBe(1);
      expect(r.body.change.hours).not.toBeNull();
      expect(r.body.byMatter.find((x: { key: string }) => x.key === ids.matter)).toMatchObject({ label: 'Acme MSA', count: 1, hours: 1.5 });
      expect(r.body.byMatter.find((x: { key: string }) => x.key === '')).toBeTruthy();
      expect(r.body.byPracticeArea.find((x: { key: string }) => x.key === 'Commercial')).toMatchObject({ count: 1, hours: 1.5 });
      expect(r.body.indicators).toMatchObject({ findingsAccepted: 2, findingsRejected: 1, playbookAcceptanceRate: 0.67, contractsReviewed: 2, reviewers: 1, intakeResolved: 2 });
      expect(r.body.weekly.reduce((t: number, w: { hours: number }) => t + w.hours, 0)).toBeCloseTo(r.body.current.hoursSaved, 1);
      expect(r.body.caveat).toMatch(/estimates/);
      const it = r.body.intake;
      expect(it).toMatchObject({ requests: 3, resolved: 2, open: 1, openOverdue: 1, measured: 3, met: 1 });
      expect(it.rate).toBeCloseTo(0.33, 2);
      // First response: a 2 h reply on one; the other had no reply, so its resolution (72 h) is its first response.
      expect(it.medianFirstResponseHours).toBe(37);
      expect(it.medianResolutionHours).toBe(48);
      expect(it.byType.find((x: { key: string }) => x.key === 'NDA request')).toMatchObject({ requests: 2, measured: 2, met: 1, rate: 0.5 });
      expect(it.byType.find((x: { key: string }) => x.key === 'Other')).toMatchObject({ requests: 1, met: 0 });
      expect(it.byPriority.find((x: { key: string }) => x.key === 'high')).toMatchObject({ requests: 1, rate: 1 });
    });

    it('exports the report as valid .docx and .pptx files, under the sensitive-exports rule', async () => {
      const docx = await owner.get('/api/insights/value/export?format=docx&days=30').buffer(true).parse(binary);
      expect(docx.status).toBe(200);
      expect(docx.headers['content-type']).toMatch(/wordprocessingml/);
      const b = docx.body as Buffer;
      expect(b.subarray(0, 2).toString()).toBe('PK');
      expect(b.includes(Buffer.from('word/document.xml'))).toBe(true);
      const pptx = await admin.get('/api/insights/value/export?format=pptx&days=30').buffer(true).parse(binary);
      expect(pptx.status).toBe(200);
      expect((pptx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
      expect((pptx.body as Buffer).includes(Buffer.from('ppt/presentation.xml'))).toBe(true);
      expect((await admin.get('/api/insights/value/export?format=pdf')).status).toBe(400);
      expect((await member.get('/api/insights/value/export?format=docx')).status).toBe(403);

      // The owner withdraws the capability from admins: their value report and feedback CSV exports are refused.
      expect((await owner.put('/api/admin/export-policy').send({ roles: ['owner'] })).status).toBe(200);
      expect((await admin.get('/api/insights/value/export?format=docx')).status).toBe(403);
      expect((await admin.post('/api/admin/exports').send({ kind: 'feedback', days: 30 })).status).toBe(403);
      expect((await owner.get('/api/insights/value/export?format=docx')).status).toBe(200);
      const audit = await d().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, ws), db.eq(db.auditEvents.action, 'value.report_export')));
      expect(audit.length).toBeGreaterThanOrEqual(3);
    });

    it('exports every rating as CSV through the admin export path', async () => {
      const e = await owner.post('/api/admin/exports').send({ kind: 'feedback', days: 30 });
      expect(e.status).toBe(202);
      const ai = require('@edura/ai') as typeof import('@edura/ai');
      await ai.runAdminExport(e.body.id);
      const csv = await owner.get(`/api/admin/exports/${e.body.id}/download`).buffer(true).parse(binary);
      expect(csv.status).toBe(200);
      const text = (csv.body as Buffer).toString('utf8');
      expect(text).toContain('rating,reasons,comment');
      expect(text).toContain('missing_citation;inaccurate');
      expect(text).toContain('Cites the wrong clause');
      expect(text.trim().split(/\r?\n/)).toHaveLength(4); // header + 3 ratings
    });
  });

  // ───────────────────────── adoption ─────────────────────────

  describe('adoption rollup', () => {
    it('computes the funnel, cohorts, active users and rates from seeded events', async () => {
      const ai = require('@edura/ai') as typeof import('@edura/ai');
      const now = new Date();
      const [w] = await d().insert(db.workspaces).values({ name: `VP13 rollup ${run}`, settings: shared.DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
      rollupWs = w!.id;
      const us = await d().insert(db.users).values(['u1', 'u2', 'u3'].map((u) => ({ email: `${u}-r-${run}@${DOMAIN}`, name: u }))).returning();
      extraUsers.push(...us.map((u) => u.id));
      const [u1, u2, u3] = us.map((u) => u.id) as [string, string, string];
      await d().insert(db.memberships).values([
        { workspaceId: rollupWs, userId: u1, role: 'member', createdAt: ago(21) },
        { workspaceId: rollupWs, userId: u2, role: 'member', createdAt: ago(11) },
        { workspaceId: rollupWs, userId: u3, role: 'member', createdAt: ago(5) },
      ]);
      const ev = (userId: string, action: string, days: number, metadata: Record<string, unknown> = {}) =>
        ({ workspaceId: rollupWs!, userId, action: action as never, metadata, createdAt: ago(days) });
      await d().insert(db.auditEvents).values([
        ev(u1, 'file.upload', 20), ...[20, 19, 18, 17, 16].map((n) => ev(u1, 'thread.message', n)), ev(u1, 'grid.run', 15),
        ev(u2, 'file.upload', 10), ev(u2, 'activation.step_complete', 10, { step: 'upload_documents' }),
      ]);
      const [t] = await d().insert(db.threads).values({ workspaceId: rollupWs, ownerId: u1, title: 'Q' }).returning();
      await d().insert(db.messages).values({
        threadId: t!.id, role: 'assistant', content: 'A', createdAt: ago(18),
        citations: [{ n: 1, target: { kind: 'file', fileId: randomUUID(), fileName: 'x', projectId: randomUUID(), page: null }, quote: 'q', verification: 'verified' },
          { n: 2, target: { kind: 'file', fileId: randomUUID(), fileName: 'x', projectId: randomUUID(), page: null }, quote: 'q', verification: 'partial' }] as never,
      });

      const first = await ai.rollupAdoption(rollupWs, { now });
      expect(first.days).toBe(120); // first run backfills
      const second = await ai.rollupAdoption(rollupWs, { now });
      expect(second.days).toBe(3); // later runs recompute the recent days only
      const a = await ai.adoptionView(rollupWs, 30, now);
      const step = (s: string) => a.funnel.find((x) => x.step === s)!;
      expect(step('joined')).toMatchObject({ users: 3, rate: 1 });
      expect(step('first_upload')).toMatchObject({ users: 2, rate: 0.667 });
      expect(step('first_cited_answer').users).toBe(1);
      expect(step('first_review').users).toBe(1);
      expect(step('five_active_days')).toMatchObject({ users: 1, rate: 0.333 });
      expect(step('first_upload').medianHours).toBeCloseTo(24, 0); // both uploaded a day after joining
      expect(a.checklist).toEqual([expect.objectContaining({ step: 'activation.step.upload_documents', users: 1 })]);
      expect(a.cohorts.reduce((n, c) => n + c.size, 0)).toBe(2);
      const c1 = a.cohorts.find((c) => c.size > 0)!;
      expect(c1.retention[0]).toBe(1);
      expect(a.mau).toBe(2);
      expect(a.wau).toBe(0);
      expect(a.active.find((x) => x.day === ago(16).toISOString().slice(0, 10))).toMatchObject({ dau: 1, wau: 1 });
      expect(a.seats).toMatchObject({ members: 3, active: 2, paid: null, utilisation: null });
      expect(a.breadth.average).toBe(2); // u1: assist, grid, vault; u2: vault
      expect(a.breadth.byFeature.find((f) => f.feature === 'vault')!.users).toBe(2);
      expect(a.citations).toMatchObject({ total: 2, verified: 1, rate: 0.5 });
      expect(a.lastRollupAt).not.toBeNull();
    });

    it('serves the Adoption view to admins, with an on-demand refresh', async () => {
      expect((await member.get('/api/insights/adoption')).status).toBe(403);
      expect((await member.post('/api/insights/adoption/refresh')).status).toBe(403);
      const r = await admin.post('/api/insights/adoption/refresh?days=30');
      expect(r.status).toBe(200);
      expect(r.body.lastRollupAt).not.toBeNull();
      expect(r.body.funnel.find((x: { step: string }) => x.step === 'joined').users).toBe(5);
      expect(r.body.feedback).toMatchObject({ up: 1, down: 2 });
      expect(r.body.playbook).toMatchObject({ accepted: 2, rejected: 1 });
      expect(r.body.intake.requests).toBe(3);
      const g = await admin.get('/api/insights/adoption?days=30');
      expect(g.status).toBe(200);
      expect(g.body.seats.members).toBe(5);
    });
  });
});
