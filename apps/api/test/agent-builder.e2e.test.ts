/**
 * Agent Builder e2e: create / version / restore, sharing levels (run / view / edit / full), viewers read-only,
 * runs (knowledge filtered to what the runner can read, the version recorded), publishing with admin approval
 * (publication-only runners get the approved version), the approvals queue and CSV, suggestions, delete.
 * Boots its own app from dist (see api.e2e.test.ts). Runs are created but never executed (no worker).
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from custom_agents limit 1`),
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
if (!ok) console.warn('[agent-builder e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@agent-builder-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!ok)('Agent Builder e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent; let other: Agent;
  let workspaceId: string; let memberId: string;
  let projectId: string; let fileId: string;
  let agentId: string; let handle: string;
  let memberAgentId: string;

  beforeAll(async () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    ai.setLLMForTesting(new ai.MockProvider());
    ai.setUsageSinkForTesting(async () => undefined);
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http); member = request.agent(http); viewer = request.agent(http); other = request.agent(http);
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Agents ${run}` });
    workspaceId = res.body.workspace.id;
    const ownerId = res.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer], ['other', 'member', other]] as const) {
      await owner.post('/api/admin/invitations').send({ email: email(who), role });
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: `${who} user`, workspaceName: 'ignored' });
      if (who === 'member') memberId = r.body.user.id;
    }
    projectId = (await owner.post('/api/projects').send({ name: `Supplier deals ${run}` })).body.id;
    const f = await retrieval.saveUpload({
      workspaceId, userId: ownerId, projectId, name: 'acme-supply.txt', mimeType: 'text/plain',
      buffer: Buffer.from('SUPPLY AGREEMENT. 9. Liability is capped at the fees paid in the prior twelve months.'),
    });
    await retrieval.ingestFile(f.id);
    fileId = f.id;
  }, 60_000);

  afterAll(async () => {
    const ai = require('@edura/ai') as typeof import('@edura/ai');
    ai.setLLMForTesting(null);
    ai.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@agent-builder-e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  const definition = () => ({
    name: `Supplier review ${run}`,
    description: 'Reviews supplier agreements for liability caps and termination rights.',
    instructions: 'Check the limitation of liability and the termination clauses.',
    inputs: [
      { key: 'counterparty', label: 'Counterparty', type: 'text', required: true },
      { key: 'side', label: 'Our side', type: 'select', options: ['Customer', 'Supplier'] },
    ],
    knowledge: { projectIds: [projectId], fileIds: [], sources: [], playbookIds: [] },
    outputTemplate: '## Liability\n## Termination\n## Recommendations',
    nudges: { requiredInputs: ['counterparty', 'unknown_key'], confirmBefore: ['final_draft'] },
    parallel: { enabled: true, maxWorkers: 2, splitBy: 'document' },
  });

  it('creates an agent with a derived handle; viewers cannot create; unreadable knowledge is refused', async () => {
    const res = await owner.post('/api/agent-builder/agents').send(definition());
    expect(res.status).toBe(201);
    agentId = res.body.id; handle = res.body.handle;
    expect(handle).toBe(`supplier-review-${run}`);
    expect(res.body).toMatchObject({ version: 1, visibility: 'private', publishStatus: 'draft', myLevel: 'owner', canEdit: true, canManage: true });
    expect(res.body.config.nudges.requiredInputs).toEqual(['counterparty']); // unknown keys dropped
    expect((await viewer.post('/api/agent-builder/agents').send(definition())).status).toBe(403);
    // A member cannot point an agent at a project they cannot read.
    expect((await member.post('/api/agent-builder/agents').send({ ...definition(), name: 'Sneaky' })).status).toBe(404);
    // Handles are unique per workspace.
    expect((await owner.post('/api/agent-builder/agents').send({ ...definition(), handle })).status).toBe(409);
  });

  it('versions every changing save, keeps no-op saves, lists and restores versions', async () => {
    const v2 = await owner.patch(`/api/agent-builder/agents/${agentId}`).send({ instructions: 'Check liability, termination and data protection.', note: 'Added data protection' });
    expect(v2.status).toBe(200);
    expect(v2.body.version).toBe(2);
    const same = await owner.patch(`/api/agent-builder/agents/${agentId}`).send({ instructions: 'Check liability, termination and data protection.' });
    expect(same.body.version).toBe(2);
    const versions = (await owner.get(`/api/agent-builder/agents/${agentId}/versions`)).body;
    expect(versions.map((v: { version: number; current: boolean }) => [v.version, v.current])).toEqual([[2, true], [1, false]]);
    expect(versions[0].note).toBe('Added data protection');
    const v1 = await owner.get(`/api/agent-builder/agents/${agentId}/versions/1`);
    expect(v1.body.config.instructions).toBe('Check the limitation of liability and the termination clauses.');
    const restored = await owner.post(`/api/agent-builder/agents/${agentId}/versions/1/restore`);
    expect(restored.body.version).toBe(3);
    expect(restored.body.config.instructions).toBe('Check the limitation of liability and the termination clauses.');
  });

  it('enforces sharing levels: run hides the configuration, view shows it, edit can save, full can share', async () => {
    expect((await member.get(`/api/agent-builder/agents/${agentId}`)).status).toBe(404);
    expect((await member.get('/api/agent-builder/agents')).body.some((a: { id: string }) => a.id === agentId)).toBe(false);

    const shared = await owner.post(`/api/agent-builder/agents/${agentId}/shares`).send({ email: email('member'), level: 'run' });
    expect(shared.status).toBe(201);
    expect(shared.body).toEqual([expect.objectContaining({ userId: memberId, level: 'run' })]);
    let got = await member.get(`/api/agent-builder/agents/${agentId}`);
    expect(got.body).toMatchObject({ myLevel: 'run', config: null, canEdit: false, canRun: true, visibility: 'shared' });
    expect(got.body.inputs).toHaveLength(2);
    expect((await member.patch(`/api/agent-builder/agents/${agentId}`).send({ description: 'x' })).status).toBe(403);
    expect((await member.get(`/api/agent-builder/agents/${agentId}/versions`)).status).toBe(403);

    await owner.post(`/api/agent-builder/agents/${agentId}/shares`).send({ email: email('member'), level: 'edit' });
    got = await member.get(`/api/agent-builder/agents/${agentId}`);
    expect(got.body.config.instructions).toBeTruthy();
    expect((await member.patch(`/api/agent-builder/agents/${agentId}`).send({ instructions: 'Edited by member: check liability.' })).body.version).toBe(4);
    expect((await member.post(`/api/agent-builder/agents/${agentId}/shares`).send({ email: email('other'), level: 'run' })).status).toBe(403);
    expect((await member.delete(`/api/agent-builder/agents/${agentId}`)).status).toBe(403);

    // The @-mention menu lists agents the caller can run.
    const runnable = (await member.get('/api/agent-builder/agents?scope=runnable')).body;
    expect(runnable.map((a: { handle: string }) => a.handle)).toContain(handle);
    // Viewers are read-only (and nothing is shared with this one).
    expect((await viewer.get(`/api/agent-builder/agents/${agentId}`)).status).toBe(404);
  });

  it('runs: validates inputs, filters knowledge to the runner, records the version; viewers cannot run', async () => {
    const bad = await member.post(`/api/agent-builder/agents/${agentId}/run`).send({ task: 'Review', inputs: { side: 'Reseller' } });
    expect(bad.status).toBe(400);
    const res = await member.post(`/api/agent-builder/agents/${agentId}/run`).send({ task: 'Review the Acme deal', inputs: { side: 'Customer' } });
    expect(res.status).toBe(201);
    expect(res.body.version).toBe(4);
    expect(res.body.steps.map((s: { id: string }) => s.id)).toEqual(['in-counterparty', 'gather', 'map', 'confirm-draft', 'deliver']);
    let row = (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, res.body.runId)))[0]!;
    expect(row.status).toBe('awaiting_approval');
    expect(row.context).toMatchObject({ customAgentId: agentId, customAgentVersion: 4, projectIds: [] }); // member cannot read the project
    expect(row.inputs).toEqual({ side: 'Customer' });
    // The run is the member's own: visible through the existing agents API.
    expect((await member.get(`/api/agents/runs/${res.body.runId}`)).body.plan).toHaveLength(5);

    // Once the project is shared with the member, their runs include it (AccessService-backed filter).
    await owner.post(`/api/projects/${projectId}/share`).send({ email: email('member'), permission: 'view' });
    const res2 = await member.post(`/api/agent-builder/agents/${agentId}/run`).send({ task: 'Again', inputs: { counterparty: 'Acme' }, context: { sources: [], projectIds: [], fileIds: [fileId] } });
    row = (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, res2.body.runId)))[0]!;
    expect(row.context).toMatchObject({ projectIds: [projectId], fileIds: [fileId] });
    expect(row.plan.some((s) => s.id === 'in-counterparty')).toBe(false);

    expect((await viewer.post(`/api/agent-builder/agents/${agentId}/run`).send({})).status).toBe(403);
    const runs = (await owner.get(`/api/agent-builder/agents/${agentId}/runs`)).body;
    expect(runs).toHaveLength(2);
    expect(runs[0].version).toBe(4);
    const mine = (await member.get(`/api/agent-builder/agents/${agentId}/runs`)).body;
    expect(mine.every((r: { task: string }) => r.task.length > 0)).toBe(true);
  });

  it('runs an "@handle" task from the Agents tab through the Agent Builder (knowledge filtered for the runner)', async () => {
    const res = await member.post('/api/agents/runs').send({ task: `@${handle} Review the Acme deal`, context: { sources: [], projectIds: [], fileIds: [] } });
    expect(res.status).toBe(201);
    const row = (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, res.body.runId)))[0]!;
    // Created by the Agent Builder path (not a plain run the worker would convert): the agent's project is
    // kept because the member can now read it, and the handle is stripped from the task.
    expect(row.context).toMatchObject({ customAgentId: agentId, projectIds: [projectId] });
    expect(row.task).toContain('Review the Acme deal');
    expect(row.task).not.toContain('@');
    // An unknown handle stays a normal agent run.
    const plain = await member.post('/api/agents/runs').send({ task: '@no-such-agent-here do something', context: { sources: [], projectIds: [], fileIds: [] } });
    const plainRow = (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, plain.body.runId)))[0]!;
    expect((plainRow.context as Record<string, unknown>).customAgentId).toBeUndefined();
  });

  it('publishing needs admin approval; publication-only runners get the approved version', async () => {
    const created = await member.post('/api/agent-builder/agents').send({
      name: `NDA review ${run}`, description: 'Reviews non-disclosure agreements for confidentiality term and carve-outs.',
      instructions: 'Check the confidentiality term.', outputTemplate: '## Term\n## Carve-outs',
    });
    memberAgentId = created.body.id;
    expect((await other.get(`/api/agent-builder/agents/${memberAgentId}`)).status).toBe(404);

    const req = await member.post(`/api/agent-builder/agents/${memberAgentId}/publish`);
    expect(req.body).toMatchObject({ publishStatus: 'pending', visibility: 'private' });
    expect((await member.post(`/api/agent-builder/agents/${memberAgentId}/publish`)).status).toBe(409);
    expect((await member.get('/api/agent-builder/approvals')).status).toBe(403);
    const queue = (await owner.get('/api/agent-builder/approvals')).body;
    expect(queue[0]).toMatchObject({ id: memberAgentId, publishStatus: 'pending', ownerName: 'member user' });
    // Admins were notified of the request.
    const notes = (await owner.get('/api/notifications')).body;
    expect(JSON.stringify(notes)).toContain(`NDA review ${run}`);

    const approved = await owner.post(`/api/agent-builder/approvals/${memberAgentId}`).send({ decision: 'approve', note: 'Looks good' });
    expect(approved.body).toMatchObject({ visibility: 'published', publishStatus: 'approved', approvedVersion: 1 });
    expect((await owner.post(`/api/agent-builder/approvals/${memberAgentId}`).send({ decision: 'approve' })).status).toBe(409);

    let seen = await other.get(`/api/agent-builder/agents/${memberAgentId}`);
    expect(seen.body).toMatchObject({ myLevel: 'run', config: null, approvedVersion: 1 });
    await member.patch(`/api/agent-builder/agents/${memberAgentId}`).send({ instructions: 'Check the term and the residuals clause.' });
    const r = await other.post(`/api/agent-builder/agents/${memberAgentId}/run`).send({ task: 'Review this NDA' });
    expect(r.body.version).toBe(1);
    // The owner runs the latest version.
    expect((await member.post(`/api/agent-builder/agents/${memberAgentId}/run`).send({ task: 'x' })).body.version).toBe(2);

    // A new request for version 2 can be rejected; version 1 stays published.
    await member.post(`/api/agent-builder/agents/${memberAgentId}/publish`);
    const rejected = await owner.post(`/api/agent-builder/approvals/${memberAgentId}`).send({ decision: 'reject', note: 'Residuals wording needs work' });
    expect(rejected.body).toMatchObject({ visibility: 'published', publishStatus: 'rejected', approvedVersion: 1, runs: 2 });
    seen = await other.get(`/api/agent-builder/agents/${memberAgentId}`);
    expect(seen.body.myLevel).toBe('run');

    const csv = await owner.get('/api/agent-builder/approvals/export.csv');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(`"supplier-review-${run}"`);
    expect(csv.text.split('\r\n')[0]).toContain('"Last run"');

    // Unpublish removes workspace access.
    await member.post(`/api/agent-builder/agents/${memberAgentId}/unpublish`);
    expect((await other.get(`/api/agent-builder/agents/${memberAgentId}`)).status).toBe(404);
  });

  it('suggests a runnable agent for a matching prompt (mock fast tier); viewers cannot ask', async () => {
    const s = await member.post('/api/agent-builder/suggest').send({ prompt: 'Please review the liability caps and termination rights in this supplier agreement' });
    expect(s.status).toBe(200);
    expect(s.body.agent).toMatchObject({ id: agentId, handle });
    const none = await member.post('/api/agent-builder/suggest').send({ prompt: 'What time is it in Tokyo?' });
    expect(none.body.agent).toBeNull();
    const mention = await member.post('/api/agent-builder/suggest').send({ prompt: `@${handle} review the supplier agreement` });
    expect(mention.body.agent).toBeNull();
    expect((await viewer.post('/api/agent-builder/suggest').send({ prompt: 'supplier agreement liability' })).status).toBe(403);
  });

  it('archives, exports and deletes; audit events are written', async () => {
    const exp = await owner.get(`/api/agent-builder/agents/${agentId}/export`);
    expect(exp.status).toBe(200);
    expect(JSON.parse(exp.text)).toMatchObject({ format: 'edura.custom-agent', agent: { handle } });
    const arch = await owner.post(`/api/agent-builder/agents/${agentId}/archive`).send({ archived: true });
    expect(arch.body.archived).toBe(true);
    expect((await member.post(`/api/agent-builder/agents/${agentId}/run`).send({})).status).toBe(409);
    expect((await member.get('/api/agent-builder/agents?scope=runnable')).body.some((a: { id: string }) => a.id === agentId)).toBe(false);
    expect((await owner.delete(`/api/agent-builder/agents/${agentId}`)).status).toBe(204);
    expect((await owner.get(`/api/agent-builder/agents/${agentId}`)).status).toBe(404);
    const audits = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
    const actions = new Set(audits.map((a) => a.action));
    for (const a of ['agent_builder.create', 'agent_builder.update', 'agent_builder.share', 'agent_builder.publish', 'agent_builder.approve', 'agent_builder.run', 'agent_builder.delete']) {
      expect(actions.has(a as never)).toBe(true);
    }
  });
});
