/**
 * Phase 13 — A1: setup checklist derived from events, activation audit events, starter packs (idempotent, removable,
 * owners/admins only), workflow pins, and Academy progress in Postgres (with lazy migration of the old Redis hash).
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from activation_checklists limit 1`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const ok = await reachable();
if (!ok) console.warn('[activation-p13] Postgres (with phase13-a.sql) not reachable: skipping e2e');
const run = randomUUID().slice(0, 8);
const email = (who: string) => `act-${who}-${run}@e2e.edura.test`;

type Step = { id: string; done: boolean; completedAt: string | null };
const step = (body: { steps: Step[] }, id: string) => body.steps.find((s) => s.id === id)!;

describe.skipIf(!ok)('guided activation API', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId = '';
  let ownerId = '';

  const auditCount = async (action: string, where?: (m: Record<string, unknown>) => boolean) => {
    const rows = await db.getDb().select().from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, action as never)));
    return rows.filter((r) => !where || where(r.metadata)).length;
  };

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    const s = await signupVerified(owner, { email: email('owner'), password: 'correct-horse-battery', name: 'Olive Owner', workspaceName: `Activation ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
  });
  afterAll(async () => {
    if (workspaceId) await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await db.getDb().delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('starts a workspace checklist with nothing done', async () => {
    const res = await owner.get('/api/activation');
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('workspace');
    expect(res.body.profile).toBe('in_house');
    expect(res.body.visible).toBe(true);
    expect(res.body.canManagePacks).toBe(true);
    expect(res.body.steps.map((s: Step) => s.id)).toEqual([
      'upload_documents', 'ask_cited_question', 'playbook_review', 'intake_portal', 'create_matter', 'invite_colleague', 'connect_word', 'secure_sign_in',
    ]);
    expect(res.body.steps.every((s: Step) => !s.done)).toBe(true);
    expect(res.body.total).toBe(7); // secure_sign_in is optional
    expect(res.body.hasSamples).toBe(false);
  });

  it('loads the in-house starter pack once and labels everything as sample', async () => {
    const first = await owner.post('/api/activation/starter-packs/in-house');
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    expect(first.body.counts).toMatchObject({ project: 1, file: 3, playbook: 2, contract: 3, intake_type: 3, intake_portal: 1, matter: 1 });
    expect(first.body.counts.workflow_pin).toBeGreaterThanOrEqual(1);
    expect(first.body.state.hasSamples).toBe(true);
    expect(first.body.state.packs.find((p: { id: string }) => p.id === 'in_house').loaded).toBe(true);
    expect(first.body.state.samples.projectId).toBeTruthy();
    expect(first.body.state.samples.contractId).toBeTruthy();

    const again = await owner.post('/api/activation/starter-packs/in_house');
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    const projects = await db.getDb().select().from(db.projects).where(db.eq(db.projects.workspaceId, workspaceId));
    expect(projects).toHaveLength(1);
    expect(projects[0]!.name).toMatch(/^Sample/);
    const pbs = await db.getDb().select().from(db.playbooks).where(db.eq(db.playbooks.workspaceId, workspaceId));
    expect(pbs.filter((p) => p.metadata?.sample === true)).toHaveLength(2);
    expect(await auditCount('starter_pack.load')).toBe(1);

    // Sample content never completes a step on its own.
    const state = await owner.get('/api/activation');
    expect(step(state.body, 'upload_documents').done).toBe(false);
    expect(step(state.body, 'create_matter').done).toBe(false);
    expect(step(state.body, 'intake_portal').done).toBe(false);

    // The pinned workflows are listed and marked as sample pins.
    const pins = await owner.get('/api/workflow-pins');
    expect(pins.status).toBe(200);
    expect(pins.body.length).toBe(first.body.counts.workflow_pin);
    expect(pins.body.every((p: { sample: boolean }) => p.sample)).toBe(true);
  });

  it('derives steps from real events and emits activation audit events', async () => {
    // A real matter.
    const tpl = (await owner.get('/api/matter-templates')).body[0];
    expect((await owner.post('/api/matters').send({ name: 'Real matter', clientName: 'Acme', templateId: tpl.id })).status).toBe(201);
    // A playbook review: evidence is the audit event (the review itself needs a model, so the event is written here).
    const reviewAt = new Date(Date.now() - 60_000);
    await db.getDb().insert(db.auditEvents).values({ workspaceId, userId: ownerId, action: 'contract.review', resourceType: 'contract', resourceId: randomUUID(), metadata: {}, createdAt: reviewAt });
    // A cited answer in the owner's thread.
    const [thread] = await db.getDb().insert(db.threads).values({ workspaceId, ownerId, title: 'Caps' }).returning();
    await db.getDb().insert(db.messages).values({ threadId: thread!.id, role: 'user', content: 'What is the cap?' });
    await db.getDb().insert(db.messages).values({
      threadId: thread!.id, role: 'assistant', content: 'The cap is the annual fees [[c:1]].',
      citations: [{ n: 1, kind: 'file', fileId: randomUUID(), quote: 'fees paid or payable' }] as never,
    });

    const res = await owner.get('/api/activation');
    expect(step(res.body, 'create_matter').done).toBe(true);
    expect(step(res.body, 'ask_cited_question').done).toBe(true);
    const review = step(res.body, 'playbook_review');
    expect(review.done).toBe(true);
    // The completion time is the time of the evidence, not of the check.
    expect(Math.abs(new Date(review.completedAt!).getTime() - reviewAt.getTime())).toBeLessThan(1000);
    expect(res.body.done).toBe(3);

    const events = await db.getDb().select().from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'activation.step_complete')));
    expect(events.map((e) => e.metadata.step).sort()).toEqual(['ask_cited_question', 'create_matter', 'playbook_review']);
    expect(typeof events[0]!.metadata.secondsSinceStart).toBe('number');
    // Re-reading records nothing twice.
    await owner.get('/api/activation');
    expect(await auditCount('activation.step_complete')).toBe(3);
    const rows = await db.getDb().select().from(db.activationStepCompletions).where(db.eq(db.activationStepCompletions.workspaceId, workspaceId));
    expect(rows).toHaveLength(3);
  });

  it('gives members their own short checklist and keeps starter packs to owners and admins', async () => {
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    member = request.agent(http);
    const s = await signupVerified(member, { email: email('member'), password: 'correct-horse-battery', name: 'Max Member', workspaceName: `Member ${run}` });
    expect(s.status).toBe(201);
    expect(s.body.workspace.id).toBe(workspaceId);

    const mine = await member.get('/api/activation');
    expect(mine.status).toBe(200);
    expect(mine.body.scope).toBe('member');
    expect(mine.body.steps.map((x: Step) => x.id)).toEqual(['ask_cited_question', 'connect_word']);
    // The owner's cited answer is not the member's.
    expect(step(mine.body, 'ask_cited_question').done).toBe(false);
    expect(mine.body.canManagePacks).toBe(false);

    expect((await member.post('/api/activation/starter-packs/law-firm')).status).toBe(403);
    expect((await member.delete('/api/activation/samples')).status).toBe(403);
    expect((await member.put('/api/activation/profile').send({ profile: 'law_firm' })).status).toBe(403);

    // Dismissing hides only the member's own checklist.
    const d = await member.post('/api/activation/dismiss').send({ dismissed: true });
    expect(d.status).toBe(200);
    expect(d.body.visible).toBe(false);
    expect((await owner.get('/api/activation')).body.visible).toBe(true);

    // The invitation (and the member joining) completes the owner's invite step.
    expect(step((await owner.get('/api/activation')).body, 'invite_colleague').done).toBe(true);
  });

  it('completes the checklist once and emits activation.complete', async () => {
    // Remaining required steps: upload_documents, intake_portal, connect_word.
    const projectId = (await owner.post('/api/projects').send({ name: 'Real project' })).body.id;
    const up = await owner.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from('A short real document about payment terms.'), 'terms.txt');
    expect(up.status).toBe(201);
    await db.getDb().update(db.intakePortals).set({ enabled: true, updatedAt: new Date() }).where(db.eq(db.intakePortals.workspaceId, workspaceId));
    await db.getDb().insert(db.auditEvents).values({ workspaceId, userId: ownerId, action: 'addin.pair', metadata: {} });
    const res = await owner.get('/api/activation');
    expect(res.body.done).toBe(res.body.total);
    expect(res.body.completedAt).toBeTruthy();
    expect(res.body.visible).toBe(false);
    await owner.get('/api/activation');
    expect(await auditCount('activation.complete')).toBe(1);
    expect(await auditCount('activation.complete', (m) => m.scope === 'workspace' && typeof m.secondsSinceStart === 'number')).toBe(1);
  });

  it('removes all sample content in one go and can load a pack again', async () => {
    const before = (await owner.get('/api/activation')).body;
    const sampleProject = before.samples.projectId as string;
    const res = await owner.delete('/api/activation/samples');
    expect(res.status).toBe(200);
    expect(res.body.removed).toMatchObject({ project: 1, file: 3, playbook: 2, contract: 3, intake_type: 3, matter: 1 });
    expect(res.body.state.hasSamples).toBe(false);
    expect(res.body.state.packs.every((p: { loaded: boolean }) => !p.loaded)).toBe(true);
    const projects = await db.getDb().select().from(db.projects).where(db.eq(db.projects.workspaceId, workspaceId));
    expect(projects.map((p) => p.name)).toEqual(['Real project']);
    expect(projects.find((p) => p.id === sampleProject)).toBeUndefined();
    const ms = await db.getDb().select().from(db.matters).where(db.eq(db.matters.workspaceId, workspaceId));
    expect(ms.map((m) => m.name)).toEqual(['Real matter']);
    const types = await db.getDb().select().from(db.intakeRequestTypes).where(db.eq(db.intakeRequestTypes.workspaceId, workspaceId));
    expect(types.some((t) => t.metadata?.sample === true)).toBe(false);
    const [portal] = await db.getDb().select().from(db.intakePortals).where(db.eq(db.intakePortals.workspaceId, workspaceId));
    expect(portal!.title).toBe('Request help from Legal');
    expect((await owner.get('/api/workflow-pins')).body).toEqual([]);
    expect(await auditCount('starter_pack.remove')).toBe(1);
    // Completed steps stay completed (funnel history is kept).
    expect((await owner.get('/api/activation')).body.done).toBe(before.done);

    const law = await owner.post('/api/activation/starter-packs/law_firm');
    expect(law.status).toBe(200);
    expect(law.body.created).toBe(true);
    expect(law.body.counts).toMatchObject({ project: 1, file: 4, chronology: 1, matter: 1, contract: 1 });
    expect(law.body.counts.intake_type).toBeUndefined();
    expect((await owner.delete('/api/activation/samples')).body.removed.chronology).toBe(1);
  });

  it('lets members pin workflows for the workspace', async () => {
    const wf = (await owner.get('/api/workflows')).body.find((w: { system: boolean }) => w.system);
    const pinned = await member.put(`/api/workflow-pins/${wf.id}`);
    expect(pinned.status).toBe(200);
    expect(pinned.body.map((p: { workflowId: string }) => p.workflowId)).toContain(wf.id);
    expect((await owner.get('/api/workflow-pins')).body[0].sample).toBe(false);
    expect((await member.delete(`/api/workflow-pins/${wf.id}`)).body).toEqual([]);
    expect((await member.put(`/api/workflow-pins/${randomUUID()}`)).status).toBe(404);
  });

  it('keeps Academy progress in Postgres and migrates the old Redis hash on read', async () => {
    const put = await owner.put('/api/academy/progress/vault').send({ done: true });
    expect(put.status).toBe(200);
    expect(Object.keys(put.body.completed)).toEqual(['vault']);
    const rows = await db.getDb().select().from(db.academyProgress).where(db.eq(db.academyProgress.userId, ownerId));
    expect(rows.map((r) => r.lessonId)).toEqual(['vault']);

    // Progress saved by the old Redis implementation is copied on first read, then the hash is deleted.
    let redis: { hset(k: string, f: string, v: string): Promise<unknown>; exists(k: string): Promise<number> } | null = null;
    try { redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection(); await redis.exists('x'); } catch { redis = null; }
    if (redis) {
      const legacyAt = '2026-01-02T03:04:05.000Z';
      await redis.hset(`edura:academy:${ownerId}`, 'assist', legacyAt);
      const got = await owner.get('/api/academy/progress');
      expect(got.body.completed).toMatchObject({ vault: expect.any(String), assist: legacyAt });
      expect(await redis.exists(`edura:academy:${ownerId}`)).toBe(0);
      const after = await db.getDb().select().from(db.academyProgress).where(db.eq(db.academyProgress.userId, ownerId));
      expect(after.map((r) => r.lessonId).sort()).toEqual(['assist', 'vault']);
    }
    const undo = await owner.put('/api/academy/progress/vault').send({ done: false });
    expect(Object.keys(undo.body.completed)).not.toContain('vault');
    expect((await owner.put('/api/academy/progress/Bad_Id').send({ done: true })).status).toBe(400);
  });
});
