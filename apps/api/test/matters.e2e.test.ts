/**
 * Matters, tasks, review gates, agent tasks, comments (+ mentions) and notifications, against the compiled API (dist/)
 * and the docker Postgres. Skipped when the DB is unreachable; the agent-run test also needs Redis.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The deterministic mock model, like every other API suite (real Claude is covered by scripts/e2e-*.mjs).
process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from matter_templates limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[matters e2e] Postgres not reachable / Phase 2 not migrated: skipping');

async function redisReachable(): Promise<boolean> {
  try {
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
const hasRedis = hasDb && await redisReachable();

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@m-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!hasDb)('Matters e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: Agent; let member: Agent; let outsider: Agent; let viewer: Agent;
  let workspaceId: string; let ownerId: string; let memberId: string; let outsiderId: string;
  let matterId: string;

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init(); // runs the MatterTemplatesSeeder
    http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); outsider = request.agent(http); viewer = request.agent(http);
    const o = await owner.post('/api/auth/signup').send({ email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `Matters ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id; ownerId = o.body.user.id;
    for (const [who, role] of [['member', 'member'], ['outsider', 'member'], ['viewer', 'viewer']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    const m = await member.post('/api/auth/signup').send({ email: email('member'), password: PASSWORD, name: 'Max Member', workspaceName: 'x' });
    const x = await outsider.post('/api/auth/signup').send({ email: email('outsider'), password: PASSWORD, name: 'Oscar Outsider', workspaceName: 'x' });
    await viewer.post('/api/auth/signup').send({ email: email('viewer'), password: PASSWORD, name: 'Vera Viewer', workspaceName: 'x' });
    memberId = m.body.user.id; outsiderId = x.body.user.id;
    expect(m.body.workspace.id).toBe(workspaceId);
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.comments).where(db.eq(db.comments.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.matters).where(db.eq(db.matters.workspaceId, workspaceId));
      await d.delete(db.matterTemplates).where(db.eq(db.matterTemplates.workspaceId, workspaceId));
      await d.delete(db.agentRuns).where(db.eq(db.agentRuns.workspaceId, workspaceId));
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, workspaceId));
      await d.delete(db.projects).where(db.eq(db.projects.workspaceId, workspaceId));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@m-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('seeds at least 4 system templates with phases, tasks and agent tasks naming system workflows', async () => {
    const res = await owner.get('/api/matter-templates');
    expect(res.status).toBe(200);
    const system = res.body.filter((t: { system: boolean }) => t.system);
    const names = system.map((t: { name: string }) => t.name);
    for (const n of ['M&A due diligence', 'Commercial contract negotiation', 'Litigation: early case assessment', 'Regulatory inquiry response']) expect(names).toContain(n);
    const { SYSTEM_WORKFLOWS } = require('@edura/ai') as typeof import('@edura/ai');
    const wfNames = SYSTEM_WORKFLOWS.map((w) => w.name);
    for (const t of system) {
      expect(t.phaseCount).toBeGreaterThan(0);
      expect(t.agentTaskCount).toBeGreaterThan(0);
      for (const task of t.definition.phases.flatMap((p: { tasks: Array<{ workflowName?: string }> }) => p.tasks)) {
        if (task.workflowName) expect(wfNames).toContain(task.workflowName);
      }
    }
  });

  it('creates a matter from a template: phases, tasks, due dates, linked new project', async () => {
    const tpl = (await owner.get('/api/matter-templates')).body.find((t: { name: string }) => t.name === 'Commercial contract negotiation');
    const res = await owner.post('/api/matters').send({
      name: 'Acme SaaS MSA', clientName: 'Acme Corp', matterNumber: `M-${run}`, templateId: tpl.id, createProject: true,
      startDate: '2026-01-05T09:00:00Z',
    });
    expect(res.status).toBe(201);
    matterId = res.body.id;
    expect(res.body).toMatchObject({ name: 'Acme SaaS MSA', clientName: 'Acme Corp', status: 'open', templateName: tpl.name, permission: 'owner', canEdit: true });
    expect(res.body.projectId).toBeTruthy();
    expect(res.body.phases.map((p: { title: string }) => p.title)).toEqual(tpl.definition.phases.map((p: { title: string }) => p.title));
    expect(res.body.tasks).toHaveLength(tpl.taskCount);
    const agentTask = res.body.tasks.find((t: { assigneeType: string; workflowName: string | null }) => t.assigneeType === 'agent' && t.workflowName === 'MSA Issues List');
    expect(agentTask).toBeTruthy();
    expect(agentTask.reviewGate).toBe(true);
    expect(agentTask.dueDate).toBe('2026-01-09T12:00:00.000Z'); // start + 4 days
    const userTask = res.body.tasks.find((t: { assigneeType: string }) => t.assigneeType === 'user');
    expect(userTask.assignee.id).toBe(ownerId);
    expect(res.body.people.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining([ownerId, memberId]));
    // Listing + filters
    const list = await owner.get('/api/matters?status=open&client=acme%20corp');
    expect(list.body.map((m: { id: string }) => m.id)).toContain(matterId);
    expect(list.body[0].counts.total).toBe(tpl.taskCount);
    expect((await owner.get('/api/matters?status=closed')).body).toHaveLength(0);
  });

  it('creates blank and plan-based matters; drafts a plan with AI (mock model)', async () => {
    const blank = await owner.post('/api/matters').send({ name: 'Blank matter' });
    expect(blank.status).toBe(201);
    expect(blank.body.phases).toHaveLength(1);
    expect(blank.body.tasks).toHaveLength(0);
    const draft = await owner.post('/api/matters/draft-plan').send({ description: 'Defend our client Orion Ltd against a breach of contract lawsuit in Delaware court.' });
    expect(draft.status).toBe(200);
    expect(draft.body.phases.length).toBeGreaterThan(0);
    const fromPlan = await owner.post('/api/matters').send({ name: draft.body.name, plan: { phases: draft.body.phases } });
    expect(fromPlan.status).toBe(201);
    expect(fromPlan.body.tasks.length).toBe(draft.body.phases.reduce((n: number, p: { tasks: unknown[] }) => n + p.tasks.length, 0));
    await owner.delete('/api/matters/' + blank.body.id).expect(204);
    await owner.delete('/api/matters/' + fromPlan.body.id).expect(204);
  }, 60_000);

  it('hides matters from members without access; viewers cannot write', async () => {
    expect((await outsider.get('/api/matters')).body.map((m: { id: string }) => m.id)).not.toContain(matterId);
    expect((await outsider.get('/api/matters/' + matterId)).status).toBe(404);
    expect((await viewer.post('/api/matters').send({ name: 'nope' })).status).toBe(403);
    expect((await outsider.get('/api/matters/not-a-uuid')).status).toBe(404);
  });

  let gatedTaskId: string;
  it('assigning a task notifies the assignee, who can then open the matter', async () => {
    const detail = (await owner.get('/api/matters/' + matterId)).body;
    const res = await owner.post(`/api/matters/${matterId}/tasks`).send({
      title: 'Draft the cover email', phaseId: detail.phases[0].id, assigneeType: 'user', assigneeUserId: memberId,
      reviewGate: true, reviewerId: ownerId, dueDate: '2026-02-01',
    });
    expect(res.status).toBe(201);
    gatedTaskId = res.body.id;
    expect(res.body).toMatchObject({ assignee: { id: memberId }, reviewer: { id: ownerId }, reviewGate: true, dueDate: '2026-02-01T12:00:00.000Z' });
    const n = await member.get('/api/notifications?unread=1');
    expect(n.status).toBe(200);
    expect(n.body.items.some((x: { kind: string; link: string }) => x.kind === 'task.assigned' && x.link === `/matters/${matterId}?task=${gatedTaskId}`)).toBe(true);
    // Assignment grants view access to the matter, not edit.
    const m = await member.get('/api/matters/' + matterId);
    expect(m.status).toBe(200);
    expect(m.body.canEdit).toBe(false);
    expect((await member.patch('/api/matters/' + matterId).send({ name: 'hijack' })).status).toBe(403);
    expect((await member.get('/api/my-tasks')).body.map((t: { id: string }) => t.id)).toContain(gatedTaskId);
    // Assignees may only change the status.
    expect((await member.patch('/api/tasks/' + gatedTaskId).send({ title: 'x' })).status).toBe(403);
    // Assignee must be a workspace member.
    expect((await owner.post(`/api/matters/${matterId}/tasks`).send({ title: 'bad', assigneeType: 'user', assigneeUserId: randomUUID() })).status).toBe(400);
  });

  it('a review gate blocks done until the reviewer approves', async () => {
    const blocked = await member.patch('/api/tasks/' + gatedTaskId).send({ status: 'done' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/review gate/i);
    expect((await member.patch('/api/tasks/' + gatedTaskId).send({ status: 'in_review' })).body).toMatchObject({ status: 'in_review', reviewStatus: 'pending' });
    // The reviewer was notified.
    const n = (await owner.get('/api/notifications?unread=1')).body.items;
    expect(n.some((x: { kind: string; link: string }) => x.kind === 'task.review_requested' && x.link.includes(gatedTaskId))).toBe(true);
    // Only the reviewer may decide; the assignee cannot approve their own work.
    expect((await member.post(`/api/tasks/${gatedTaskId}/review`).send({ decision: 'approve' })).status).toBe(403);
    const changes = await owner.post(`/api/tasks/${gatedTaskId}/review`).send({ decision: 'changes', note: 'Tighten the second paragraph.' });
    expect(changes.status).toBe(200);
    expect(changes.body).toMatchObject({ status: 'in_progress', reviewStatus: 'changes_requested', reviewNote: 'Tighten the second paragraph.' });
    expect((await member.get('/api/notifications')).body.items.some((x: { kind: string }) => x.kind === 'task.reviewed')).toBe(true);
    // The note was also left as a comment on the task.
    const cs = (await member.get(`/api/comments?resourceType=task&resourceId=${gatedTaskId}`)).body;
    expect(cs.some((c: { body: string }) => c.body.includes('Tighten'))).toBe(true);
    expect((await member.patch('/api/tasks/' + gatedTaskId).send({ status: 'done' })).status).toBe(409);
    await member.patch('/api/tasks/' + gatedTaskId).send({ status: 'in_review' }).expect(200);
    expect((await owner.post(`/api/tasks/${gatedTaskId}/review`).send({ decision: 'approve' })).body).toMatchObject({ status: 'done', reviewStatus: 'approved' });
    expect((await owner.post(`/api/tasks/${gatedTaskId}/review`).send({ decision: 'approve' })).status).toBe(409);
  });

  it.skipIf(!hasRedis)('running an agent task creates an agent_run with the matter project as context', async () => {
    const detail = (await owner.get('/api/matters/' + matterId)).body;
    const agentTask = detail.tasks.find((t: { workflowName: string | null }) => t.workflowName === 'MSA Issues List');
    const res = await owner.post(`/api/tasks/${agentTask.id}/run`).send({});
    expect(res.status).toBe(201);
    const [runRow] = await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, res.body.runId));
    expect(runRow).toBeTruthy();
    expect(runRow!.userId).toBe(ownerId);
    expect(runRow!.workflowId).toBe(agentTask.workflowId);
    expect(runRow!.context.projectIds).toEqual([detail.projectId]);
    expect(runRow!.task).toContain('Acme SaaS MSA');
    expect(Object.values(runRow!.inputs).some((v) => v.includes('Acme Corp'))).toBe(true);
    expect(res.body.task).toMatchObject({ agentRunId: res.body.runId, status: 'in_progress' });
    expect((await owner.post(`/api/tasks/${agentTask.id}/run`).send({})).status).toBe(409); // already running
    // Non-agent tasks cannot be run.
    expect((await owner.post(`/api/tasks/${gatedTaskId}/run`).send({})).status).toBe(400);
  });

  it('syncs finished agent runs onto tasks (review gate → in_review, failure → blocked)', async () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    const d = db.getDb();
    const detail = (await owner.get('/api/matters/' + matterId)).body;
    const [gated, plain] = await d.insert(db.tasks).values([
      { workspaceId, matterId, title: 'Gated agent', assigneeType: 'agent', reviewGate: true, reviewerId: ownerId, createdBy: ownerId, status: 'in_progress', phaseId: detail.phases[0].id },
      { workspaceId, matterId, title: 'Failing agent', assigneeType: 'agent', createdBy: ownerId, status: 'in_progress', phaseId: detail.phases[0].id },
    ]).returning();
    const [r1, r2] = await d.insert(db.agentRuns).values([
      { workspaceId, userId: ownerId, task: 'x', context: { sources: [], projectIds: [], fileIds: [] }, status: 'completed' },
      { workspaceId, userId: ownerId, task: 'y', context: { sources: [], projectIds: [], fileIds: [] }, status: 'failed', error: 'boom' },
    ]).returning();
    await d.update(db.tasks).set({ agentRunId: r1!.id }).where(db.eq(db.tasks.id, gated!.id));
    await d.update(db.tasks).set({ agentRunId: r2!.id }).where(db.eq(db.tasks.id, plain!.id));
    await ai.syncMatterAgentTasks({ taskIds: [gated!.id, plain!.id] });
    expect((await owner.get('/api/tasks/' + gated!.id)).body).toMatchObject({ status: 'in_review', reviewStatus: 'pending', agentRunStatus: 'completed' });
    expect((await owner.get('/api/tasks/' + plain!.id)).body).toMatchObject({ status: 'blocked' });
    // Idempotent: a second sync changes nothing.
    expect(await ai.syncMatterAgentTasks({ taskIds: [gated!.id, plain!.id] })).toEqual([]);
    const kinds = (await owner.get('/api/notifications')).body.items.map((x: { kind: string }) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(['task.review_requested', 'task.blocked']));
  });

  it('sends one due-date reminder per task, the day before', async () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    const now = new Date();
    const res = await owner.post(`/api/matters/${matterId}/tasks`).send({
      title: 'File the response', assigneeType: 'user', assigneeUserId: memberId, dueDate: new Date(now.getTime() + 6 * 3600_000).toISOString(),
    });
    const far = await owner.post(`/api/matters/${matterId}/tasks`).send({
      title: 'Far away', assigneeType: 'user', assigneeUserId: memberId, dueDate: new Date(now.getTime() + 5 * 24 * 3600_000).toISOString(),
    });
    await ai.sendMatterDueReminders(now);
    await ai.sendMatterDueReminders(now);
    const due = (await member.get('/api/notifications')).body.items.filter((x: { kind: string; link: string }) => x.kind === 'task.due');
    expect(due.filter((x: { link: string }) => x.link.includes(res.body.id))).toHaveLength(1);
    expect(due.filter((x: { link: string }) => x.link.includes(far.body.id))).toHaveLength(0);
    const [row] = await db.getDb().select().from(db.tasks).where(db.eq(db.tasks.id, res.body.id));
    expect(typeof row!.metadata.reminded).toBe('string');
  });

  it('comments: access via the parent, @mentions notify only members who can access it', async () => {
    const base = `/api/comments?resourceType=task&resourceId=${gatedTaskId}`;
    expect((await outsider.get(base)).status).toBe(404);
    expect((await outsider.post('/api/comments').send({ resourceType: 'task', resourceId: gatedTaskId, body: 'sneaky' })).status).toBe(404);
    const c = await owner.post('/api/comments').send({
      resourceType: 'task', resourceId: gatedTaskId,
      body: `Thanks @${email('member')} — looping in @${email('outsider')} and @nobody-${run}@nowhere.test`,
    });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ mine: true, author: { id: ownerId } });
    const memberN = (await member.get('/api/notifications?unread=1')).body.items.filter((x: { kind: string }) => x.kind === 'comment.mention');
    expect(memberN).toHaveLength(1);
    expect(memberN[0].link).toBe(`/matters/${matterId}?task=${gatedTaskId}`);
    expect(memberN[0].title).toContain('Olga Owner');
    // The outsider was mentioned but cannot access the task → no notification.
    expect((await outsider.get('/api/notifications')).body.items.filter((x: { kind: string }) => x.kind === 'comment.mention')).toHaveLength(0);
    const list = await member.get(base);
    expect(list.status).toBe(200);
    expect(list.body.at(-1)).toMatchObject({ id: c.body.id, mine: false });
    // Matter-level comments, validation, and delete permissions.
    expect((await member.post('/api/comments').send({ resourceType: 'matter', resourceId: matterId, body: 'On the matter' })).status).toBe(201);
    expect((await owner.post('/api/comments').send({ resourceType: 'nope', resourceId: matterId, body: 'x' })).status).toBe(400);
    expect((await owner.get(`/api/comments?resourceType=contract&resourceId=${randomUUID()}`)).status).toBe(404);
    expect((await member.delete('/api/comments/' + c.body.id)).status).toBe(403);
    expect((await owner.delete('/api/comments/' + c.body.id)).status).toBe(204);
  });

  it('notification read flow: unread filter, mark one read, mark all read; scoped to the caller', async () => {
    const before = (await member.get('/api/notifications?unread=1')).body;
    expect(before.unreadCount).toBeGreaterThan(0);
    const first = before.items[0];
    expect((await outsider.post(`/api/notifications/${first.id}/read`)).status).toBe(404);
    const read = await member.post(`/api/notifications/${first.id}/read`);
    expect(read.status).toBe(200);
    expect(read.body.readAt).toBeTruthy();
    const mid = (await member.get('/api/notifications?unread=1')).body;
    expect(mid.unreadCount).toBe(before.unreadCount - 1);
    expect(mid.items.map((x: { id: string }) => x.id)).not.toContain(first.id);
    const all = await member.post('/api/notifications/read-all');
    expect(all.body.updated).toBe(before.unreadCount - 1);
    expect((await member.get('/api/notifications?unread=1')).body).toMatchObject({ items: [], unreadCount: 0 });
    expect((await member.get('/api/notifications')).body.items.length).toBeGreaterThan(0);
    // Viewers may mark their own notifications read.
    expect((await viewer.post('/api/notifications/read-all')).status).toBe(200);
  });

  it('saves a matter as a template and closes / deletes matters', async () => {
    const t = await owner.post(`/api/matters/${matterId}/save-template`).send({ name: `Saved ${run}` });
    expect(t.status).toBe(201);
    expect(t.body.system).toBe(false);
    expect(t.body.taskCount).toBeGreaterThan(5);
    expect(t.body.definition.phases.flatMap((p: { tasks: unknown[] }) => p.tasks).some((x: { workflowName?: string }) => x.workflowName === 'MSA Issues List')).toBe(true);
    const closed = await owner.patch('/api/matters/' + matterId).send({ status: 'closed' });
    expect(closed.body.status).toBe('closed');
    expect((await member.delete('/api/matters/' + matterId)).status).toBe(403);
    expect((await owner.delete('/api/matter-templates/' + t.body.id)).status).toBe(204);
    const sys = (await owner.get('/api/matter-templates')).body.find((x: { system: boolean }) => x.system);
    expect((await owner.delete('/api/matter-templates/' + sys.id)).status).toBe(403);
  });
});
