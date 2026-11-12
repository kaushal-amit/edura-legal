/**
 * Phase 11 — B5 e2e against the compiled API (dist/) and the docker Postgres + Redis: guardrail configuration CRUD,
 * runs warned / retried / blocked by a validator (mock model), a sandboxed simulation of a workflow with a Vault file
 * output and an "email" connector step (nothing written, nothing sent), draft-vs-published comparison of a custom
 * agent, and regional deployments (directory, home-realm hash lookup, redirect decision with two instances simulated
 * in-process, workspace region at signup). Runs and simulations execute in this process; queue jobs are captured.
 */
import 'reflect-metadata';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified } from './verify-helper.js';
import { enablePreview } from './p11-preview-helper.js';

process.env.ANTHROPIC_API_KEY = '';
process.env.AGENT_RETRY_BACKOFF_MS = '0';
delete process.env.EDURA_REGION;
delete process.env.EDURA_REGION_DIRECTORY;

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from simulation_runs limit 1`),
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
if (!ok) console.warn('[guardrails-p11 e2e] Postgres/Redis (or phase11-g.sql) not available: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `gr-${run}.edura.test`;
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

const CONTRACT = 'SUPPLY AGREEMENT. Clause 9: The Supplier\'s total liability is capped at the fees paid in the prior twelve months. '
  + 'Clause 14: Either party may terminate on ninety days written notice. Clause 20: This agreement is governed by English law.';

describe.skipIf(!ok)('Phase 11 B5: guardrails, simulation and regions e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent;
  let workspaceId: string; let ownerId: string; let projectId: string; let fileId: string;
  let aiMod: typeof import('@edura/ai');
  const evalJobs: { action: string; runId: string }[] = [];
  const agentJobs: { action: string; runId: string }[] = [];
  const queue = require('@edura/queue') as typeof import('@edura/queue') & Record<string, unknown>;
  const originals = { enqueueAgent: queue.enqueueAgent, enqueueEval: queue.enqueueEval, enqueueIngest: queue.enqueueIngest, enqueueWebhooks: queue.enqueueWebhooks };

  const runRow = async (id: string) => (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, id)))[0]!;

  beforeAll(async () => {
    aiMod = require('@edura/ai') as typeof import('@edura/ai');
    const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    aiMod.setLLMForTesting(new aiMod.MockProvider());
    aiMod.setUsageSinkForTesting(async () => undefined);
    queue.enqueueAgent = (async (job: { runId: string; action: string }) => { agentJobs.push(job); }) as never;
    queue.enqueueEval = (async (job: { runId: string; action: string }) => { evalJobs.push(job); }) as never;
    queue.enqueueIngest = (async () => undefined) as never;
    queue.enqueueWebhooks = (async () => undefined) as never;
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    [owner, member, viewer] = Array.from({ length: 3 }, () => request.agent(http));
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Guardrails ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id; ownerId = s.body.user.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      expect((await signupVerified(agent, { email: email(who), password: PASSWORD, name: `${who} user`, workspaceName: 'ignored' })).status).toBe(201);
    }
    projectId = (await owner.post('/api/projects').send({ name: `Supplier deals ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'supply.txt', mimeType: 'text/plain', buffer: Buffer.from(CONTRACT) });
    await retrieval.ingestFile(f.id);
    fileId = f.id;
    await enablePreview(owner, ['agent_simulation']); // simulation is a preview feature
  }, 120_000);

  afterAll(async () => {
    Object.assign(queue, originals);
    aiMod?.setLLMForTesting(null);
    aiMod?.setUsageSinkForTesting(null);
    delete process.env.EDURA_REGION;
    delete process.env.EDURA_REGION_DIRECTORY;
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    const mine = await d.select({ id: db.users.id }).from(db.users).where(db.ilike(db.users.email, `%-${run}@%`));
    for (const u of mine) {
      const ws = await d.select({ id: db.memberships.workspaceId }).from(db.memberships).where(db.eq(db.memberships.userId, u.id));
      for (const w of ws) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, w.id));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@%`));
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* */ }
  });

  const agentDefinition = (name: string) => ({
    name, description: 'Reviews supplier agreements for liability caps and termination rights.',
    instructions: 'Check the limitation of liability and the termination clauses.',
    inputs: [], knowledge: { projectIds: [projectId], fileIds: [], sources: [], playbookIds: [] },
    outputTemplate: '## Liability\n## Termination', nudges: { requiredInputs: [], confirmBefore: [] }, parallel: { enabled: false, maxWorkers: 2, splitBy: 'document' },
  });

  /** Starts a test run of the agent, approves the plan and executes it in this process. */
  async function runAgent(agentId: string): Promise<string> {
    const r = await owner.post(`/api/agent-builder/agents/${agentId}/run`).send({ task: 'Review the liability cap', test: true });
    expect(r.status).toBe(201);
    const plan = (await runRow(r.body.runId)).plan;
    const a = await owner.post(`/api/agents/runs/${r.body.runId}/approve`).send({ steps: plan.map((s) => ({ id: s.id, title: s.title, kind: s.kind, ...(s.detail ? { detail: s.detail } : {}) })) });
    expect(a.status).toBe(202);
    await aiMod.executeAgentRun(r.body.runId, () => undefined);
    return r.body.runId as string;
  }

  let agentId: string;

  it('reads and saves the workspace defaults (admins only) and per-agent guardrails; refuses bad patterns', async () => {
    const empty = await member.get('/api/guardrails/defaults');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ targetType: 'workspace', canEdit: false, effective: [], updatedAt: null });
    const defaults = { scope: 'deliverable', validators: [{ id: 'sections', kind: 'required_sections', sections: [], fromTemplate: true, policy: 'warn' }] };
    expect((await member.put('/api/guardrails/defaults').send(defaults)).status).toBe(403);
    const saved = await owner.put('/api/guardrails/defaults').send(defaults);
    expect(saved.status).toBe(200);
    expect(saved.body.config.validators[0]).toMatchObject({ id: 'sections', kind: 'required_sections', enabled: true });
    expect(saved.body.updatedByName).toBe('Olive Owner');
    expect((await owner.put('/api/guardrails/defaults').send({ validators: [{ id: 'bad', kind: 'banned_phrases', patterns: ['('] }] })).status).toBe(400);
    expect((await owner.put('/api/guardrails/defaults').send({ validators: [{ id: 'x', kind: 'pii', detectors: ['dna'] }] })).status).toBe(400);
    expect((await owner.put('/api/guardrails/defaults').send({ validators: [{ id: 'a', kind: 'pii' }, { id: 'a', kind: 'pii' }] })).status).toBe(400);

    const a = await owner.post('/api/agent-builder/agents').send(agentDefinition(`Guarded review ${run}`));
    expect(a.status).toBe(201);
    agentId = a.body.id;
    const got = await owner.get(`/api/guardrails/agents/${agentId}`);
    expect(got.body).toMatchObject({ targetType: 'custom_agent', canEdit: true, effective: [{ id: 'sections', source: 'workspace' }] });
    const put = await owner.put(`/api/guardrails/agents/${agentId}`).send({
      inheritDefaults: true,
      validators: [{ id: 'no-mock', kind: 'banned_phrases', phrases: ['deterministic mock'], policy: 'warn' }, { id: 'cite', kind: 'citation_coverage', threshold: 0.5 }],
    });
    expect(put.status).toBe(200);
    expect(put.body.effective.map((v: { id: string; source: string }) => `${v.id}:${v.source}`)).toEqual(['sections:workspace', 'no-mock:target', 'cite:target']);
    // Members without access to the agent cannot see or change it; viewers cannot change anything.
    expect((await member.get(`/api/guardrails/agents/${agentId}`)).status).toBe(404);
    expect((await viewer.put(`/api/guardrails/agents/${agentId}`).send({ validators: [] })).status).toBe(403);
  });

  it('warns: the run completes and the run page reports the failing check', async () => {
    const runId = await runAgent(agentId);
    const r = await runRow(runId);
    expect(r.status).toBe('completed');
    const g = await owner.get(`/api/guardrails/runs/${runId}`);
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ status: 'warn', sandbox: false, sideEffects: [] });
    const results = g.body.evaluations[0].results as { validatorId: string; status: string; source: string }[];
    expect(results.find((x) => x.validatorId === 'no-mock')).toMatchObject({ status: 'fail', source: 'target' });
    expect(results.find((x) => x.validatorId === 'sections')).toMatchObject({ status: 'pass', source: 'workspace' });
    const steps = await db.getDb().select().from(db.agentSteps).where(db.and(db.eq(db.agentSteps.runId, runId), db.eq(db.agentSteps.kind, 'guardrail')));
    expect(steps).toHaveLength(1);
    const sums = await owner.get(`/api/guardrails/run-summaries?ids=${runId}`);
    expect(sums.body).toEqual([expect.objectContaining({ runId, status: 'warn', warned: 1 })]);
    // A member who did not start the run cannot read its results.
    expect((await member.get(`/api/guardrails/runs/${runId}`)).status).toBe(404);
  });

  it('retries once with feedback, then flags the output', async () => {
    await owner.put(`/api/guardrails/agents/${agentId}`).send({ validators: [{ id: 'no-mock', kind: 'banned_phrases', phrases: ['deterministic mock'], policy: 'retry' }] });
    const runId = await runAgent(agentId);
    expect((await runRow(runId)).status).toBe('completed');
    const g = (await owner.get(`/api/guardrails/runs/${runId}`)).body;
    expect(g.evaluations.map((e: { attempt: number; outcome: string }) => `${e.attempt}:${e.outcome}`)).toEqual(['1:retry', '2:warn']);
    expect(g.status).toBe('warn');
  });

  it('blocks: the step fails with a clear reason and the run fails', async () => {
    await owner.put(`/api/guardrails/agents/${agentId}`).send({ validators: [{ id: 'no-mock', kind: 'banned_phrases', phrases: ['deterministic mock'], policy: 'block' }] });
    const runId = await runAgent(agentId);
    const r = await runRow(runId);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/Blocked by a guardrail on ".+": banned phrases: 1 banned phrase used/);
    expect(r.output).toBeNull();
    const g = (await owner.get(`/api/guardrails/runs/${runId}`)).body;
    expect(g).toMatchObject({ status: 'fail' });
    expect(g.evaluations).toHaveLength(1);
    const audit = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'guardrails.block')));
    expect(audit.length).toBeGreaterThan(0);
    // Switched off for this agent: nothing is checked.
    await owner.put(`/api/guardrails/agents/${agentId}`).send({ enabled: false, validators: [] });
    const r2 = await runAgent(agentId);
    expect((await runRow(r2)).status).toBe('completed');
    expect((await owner.get(`/api/guardrails/runs/${r2}`)).body.status).toBe('none');
  });

  it('simulates a workflow in a sandbox: no Vault write, no connector call, no webhook event; scored and costed', async () => {
    const d = db.getDb();
    const [conn] = await d.insert(db.connectors).values({
      workspaceId, name: 'Mailer', url: 'http://127.0.0.1:9/never-called', enabled: true, createdBy: ownerId,
      toolsCache: [{ name: 'send_email', description: 'Sends an email to a client', inputSchema: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } } } }],
      allowedTools: ['send_email'], confirmTools: ['send_email'],
    }).returning();
    const wf = await owner.post('/api/workflows').send({
      name: `Liability memo ${run}`, description: 'Memo and email', definition: {
        steps: [
          { id: 'find', type: 'retrieve', title: 'Find the liability clause', query: 'liability cap', sources: [] },
          { id: 'memo', type: 'draft', title: 'Write the memo', prompt: 'Write a short memo on the liability cap.' },
          { id: 'save', type: 'file_output', title: 'Save the memo', format: 'docx', fromStepId: 'memo', saveTo: 'project' },
          { id: 'mail', type: 'connector', title: 'Email the client', connectorId: conn!.id, tool: 'send_email', arguments: { to: 'client@example.com', body: '{{steps.memo}}' } },
        ],
      },
    });
    expect(wf.status).toBe(201);
    const workflowId = wf.body.id as string;
    const set = await owner.post(`/api/simulations/workflows/${workflowId}/test-sets`).send({
      name: 'Liability basics', passScore: 2,
      cases: [{ id: 'cap', name: 'Liability cap', task: 'Summarise the liability cap', projectIds: [projectId], expectedPoints: ['liability is capped at the fees paid'] }],
    });
    expect(set.status).toBe(201);
    expect((await viewer.get(`/api/simulations/workflows/${workflowId}/test-sets`)).status).toBe(403);
    // A case may only name files its author can read.
    expect((await member.post(`/api/simulations/workflows/${workflowId}/test-sets`).send({ name: 'x', cases: [{ id: 'a', name: 'a', fileIds: [fileId] }] })).status).toBeGreaterThanOrEqual(403);

    const filesBefore = (await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId))).length;
    const eventsBefore = (await d.select({ id: db.domainEvents.id }).from(db.domainEvents).where(db.eq(db.domainEvents.workspaceId, workspaceId))).length;
    const started = await owner.post('/api/simulations/runs').send({ testSetId: set.body.id });
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ status: 'queued', versions: [1], results: [expect.objectContaining({ caseId: 'cap', status: 'pending' })] });
    expect(evalJobs).toContainEqual({ action: 'simulation', runId: started.body.id });
    expect((await owner.post('/api/simulations/runs').send({ testSetId: set.body.id })).status).toBe(409);

    await aiMod.runSimulation(started.body.id);
    const sim = (await owner.get(`/api/simulations/runs/${started.body.id}`)).body;
    expect(sim.status).toBe('completed');
    const res = sim.results[0];
    expect(['passed', 'failed']).toContain(res.status);
    expect(res.judge).toMatchObject({ met: ['liability is capped at the fees paid'] });
    expect(res.status).toBe('passed');
    expect(res.sideEffects.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(['file_save', 'connector_call', 'domain_event']));
    expect(res.sideEffects.find((e: { kind: string }) => e.kind === 'connector_call').label).toMatch(/would call Mailer · send_email/);
    expect(sim.summary.versions[0]).toMatchObject({ version: 1, label: 'current', cases: 1, passed: 1, passRate: 1 });
    expect(typeof sim.summary.credits).toBe('number');
    // Nothing happened for real.
    expect((await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId))).length).toBe(filesBefore);
    expect((await d.select({ id: db.domainEvents.id }).from(db.domainEvents).where(db.eq(db.domainEvents.workspaceId, workspaceId))).length).toBe(eventsBefore);
    const sandboxRun = await runRow(res.runId);
    expect(sandboxRun.context).toMatchObject({ sandbox: true, simulationRunId: sim.id });
    const g = (await owner.get(`/api/guardrails/runs/${res.runId}`)).body;
    expect(g).toMatchObject({ sandbox: true });
    // Sandbox runs stay out of the run lists.
    expect(((await owner.get('/api/agents/runs')).body as { id: string }[]).some((x) => x.id === res.runId)).toBe(false);
    const listed = (await owner.get(`/api/simulations/test-sets/${set.body.id}/runs`)).body;
    expect(listed[0]).toMatchObject({ id: sim.id, status: 'completed' });
    const sets = (await owner.get(`/api/simulations/workflows/${workflowId}/test-sets`)).body;
    expect(sets[0].lastRun).toMatchObject({ id: sim.id, passRate: 1 });
  });

  it('compares the draft with the published version, against the previous run as a baseline', async () => {
    const a = await owner.post('/api/agent-builder/agents').send(agentDefinition(`Compared review ${run}`));
    const id = a.body.id as string;
    expect((await owner.post(`/api/agent-builder/agents/${id}/publish`)).status).toBe(201); // admins publish directly (v1)
    const v2 = await owner.patch(`/api/agent-builder/agents/${id}`).send({ outputTemplate: '## Liability\n## Termination\n## Governing law' });
    expect(v2.body.version).toBe(2);
    await owner.put(`/api/guardrails/agents/${id}`).send({ inheritDefaults: false, validators: [{ id: 'sections', kind: 'required_sections', fromTemplate: true, sections: [], policy: 'warn' }] });
    const set = await owner.post(`/api/simulations/agents/${id}/test-sets`).send({
      name: 'Basics', cases: [
        { id: 'cap', name: 'Liability cap', task: 'What is the liability cap?', expectedPoints: ['liability is capped at the fees paid'] },
        { id: 'law', name: 'Governing law', task: 'Which law governs?', expectedPoints: ['governed by English law'], rubric: 'Names the governing law' },
      ],
    });
    expect(set.status).toBe(201);
    const s1 = await owner.post('/api/simulations/runs').send({ testSetId: set.body.id });
    expect(s1.status).toBe(202);
    expect(s1.body.versions).toEqual([2, 1]);
    await aiMod.runSimulation(s1.body.id);
    const sim = (await owner.get(`/api/simulations/runs/${s1.body.id}`)).body;
    expect(sim.status).toBe('completed');
    expect(sim.results).toHaveLength(4);
    expect(sim.summary.versions.map((v: { version: number; label: string; cases: number }) => [v.version, v.label, v.cases])).toEqual([[2, 'draft', 2], [1, 'published', 2]]);
    for (const r of sim.results) {
      expect(r.runId).toBeTruthy();
      const run = await runRow(r.runId);
      expect((run.context as { customAgentVersion?: number }).customAgentVersion).toBe(r.version);
      expect(r.guardrails.length).toBeGreaterThan(0);
    }
    expect(sim.baseline).toBeNull();
    // Unknown versions are refused.
    expect((await owner.post('/api/simulations/runs').send({ testSetId: set.body.id, versions: [7] })).status).toBe(400);
    const s2 = await owner.post('/api/simulations/runs').send({ testSetId: set.body.id, versions: [2] });
    expect(s2.status).toBe(202);
    await aiMod.runSimulation(s2.body.id);
    const second = (await owner.get(`/api/simulations/runs/${s2.body.id}`)).body;
    expect(second.baseline).toMatchObject({ runId: s1.body.id, versions: [2, 1] });
    expect(second.baseline.results).toHaveLength(4);
    // Cancelling a finished simulation is refused; deleting the set removes its runs.
    expect((await owner.post(`/api/simulations/runs/${s2.body.id}/cancel`)).status).toBe(409);
    expect((await owner.delete(`/api/simulations/test-sets/${set.body.id}`)).status).toBe(204);
    expect((await owner.get(`/api/simulations/runs/${s2.body.id}`)).status).toBe(404);
  });

  describe('regional deployments', () => {
    let eu: Server; let euApi: string;
    const claimedByEu = createHash('sha256').update('edura-home-realm:eu-firm.example').digest('hex');

    beforeAll(async () => {
      // A stand-in for the EU instance's public home-realm endpoint (it only ever sees the domain hash).
      eu = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const hash = (JSON.parse(body || '{}') as { domainHash?: string }).domainHash;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ region: 'eu', claimed: req.url === '/api/regions/home-realm' && hash === claimedByEu }));
        });
      });
      await new Promise<void>((r) => eu.listen(0, '127.0.0.1', () => r()));
      euApi = `http://127.0.0.1:${(eu.address() as AddressInfo).port}/api`;
    });
    afterAll(async () => { await new Promise<void>((r) => eu.close(() => r())); });

    const multi = () => {
      process.env.EDURA_REGION = 'us';
      process.env.EDURA_REGION_DIRECTORY = JSON.stringify({
        us: { appUrl: 'https://us.edura.test', apiUrl: 'https://us.edura.test/api' },
        eu: { appUrl: 'https://eu.edura.test', apiUrl: euApi },
      });
    };
    const single = () => { delete process.env.EDURA_REGION; delete process.env.EDURA_REGION_DIRECTORY; };

    it('is single-region by default: no redirect, nothing changes', async () => {
      single();
      expect((await request(app.getHttpServer()).get('/api/regions/directory')).body).toEqual({ currentRegion: null, multiRegion: false, regions: [] });
      const r = await request(app.getHttpServer()).post('/api/regions/resolve').send({ email: 'someone@eu-firm.example' });
      expect(r.body).toEqual({ region: null, local: true, redirectUrl: null });
      expect((await owner.get('/api/regions/workspace')).body).toMatchObject({ region: 'us', instanceRegion: null, multiRegion: false, apiBaseUrl: null });
    });

    it('lists the regions, answers home-realm by domain hash, and redirects to the region that claims the domain', async () => {
      multi();
      const dir = (await request(app.getHttpServer()).get('/api/regions/directory')).body;
      expect(dir).toMatchObject({ currentRegion: 'us', multiRegion: true });
      expect(dir.regions.map((r: { id: string; current: boolean }) => `${r.id}:${r.current}`)).toEqual(['us:true', 'eu:false']);
      const hash = (d: string) => createHash('sha256').update(`edura-home-realm:${d}`).digest('hex');
      expect((await request(app.getHttpServer()).post('/api/regions/home-realm').send({ domainHash: hash(DOMAIN) })).body).toEqual({ region: 'us', claimed: true });
      expect((await request(app.getHttpServer()).post('/api/regions/home-realm').send({ domainHash: hash('nobody.example') })).body).toEqual({ region: 'us', claimed: false });
      expect((await request(app.getHttpServer()).post('/api/regions/home-realm').send({ domain: DOMAIN })).status).toBe(400);
      const resolve = (e: string) => request(app.getHttpServer()).post('/api/regions/resolve').send({ email: e }).then((r) => r.body);
      // An account here, or a domain known here, stays here.
      expect(await resolve(email('owner'))).toEqual({ region: 'us', local: true, redirectUrl: null });
      expect(await resolve(`new-person@${DOMAIN}`)).toEqual({ region: 'us', local: true, redirectUrl: null });
      // A domain the EU instance claims goes there.
      expect(await resolve('partner@eu-firm.example')).toEqual({ region: 'eu', local: false, redirectUrl: 'https://eu.edura.test/login?region=us' });
      // Unknown everywhere, and public mail providers without an account: stay here.
      expect((await resolve('x@unknown-firm.example')).local).toBe(true);
      expect((await resolve('someone@gmail.com')).local).toBe(true);
      const ws = (await owner.get('/api/regions/workspace')).body;
      expect(ws).toMatchObject({ region: 'us', instanceRegion: 'us', multiRegion: true, apiBaseUrl: 'https://us.edura.test/api/v1' });
    });

    it('decides between two instances simulated in-process (domain hash only)', async () => {
      const { loadRegionConfig, decideHomeRealm, homeRealmHash } = require('../dist/guardrails-p11/regions.js') as typeof import('../src/guardrails-p11/regions.js');
      const directory = JSON.stringify({ us: { appUrl: 'https://us.x' }, eu: { appUrl: 'https://eu.x' }, au: { appUrl: 'https://au.x' } });
      const instances = {
        us: { config: loadRegionConfig({ EDURA_REGION: 'us', EDURA_REGION_DIRECTORY: directory }), domains: new Set(['acme.com']) },
        eu: { config: loadRegionConfig({ EDURA_REGION: 'eu', EDURA_REGION_DIRECTORY: directory }), domains: new Set(['kanzlei.de']) },
        au: { config: loadRegionConfig({ EDURA_REGION: 'au', EDURA_REGION_DIRECTORY: directory }), domains: new Set<string>() },
      };
      const seen: string[] = [];
      const decide = (from: keyof typeof instances, e: string) => decideHomeRealm({
        email: e, config: instances[from].config,
        local: async (_email, domain) => (instances[from].domains.has(domain) ? 'domain' : null),
        ask: async (region, h) => {
          seen.push(h);
          const other = instances[region.id as keyof typeof instances];
          return { region: region.id, claimed: [...other.domains].some((d) => homeRealmHash(d) === h) };
        },
      });
      expect(await decide('us', 'anna@kanzlei.de')).toEqual({ region: 'eu', local: false, redirectUrl: 'https://eu.x/login?region=us' });
      expect(await decide('eu', 'bob@acme.com')).toMatchObject({ region: 'us', local: false });
      expect(await decide('eu', 'anna@kanzlei.de')).toEqual({ region: 'eu', local: true, redirectUrl: null });
      expect(await decide('au', 'z@nowhere.example')).toEqual({ region: 'au', local: true, redirectUrl: null });
      // Only hashes cross regions, never the address or the domain.
      expect(seen.every((h) => /^[a-f0-9]{64}$/.test(h))).toBe(true);
      // Invalid settings fall back to single-region.
      expect(loadRegionConfig({ EDURA_REGION: 'us', EDURA_REGION_DIRECTORY: '{not json' }).multiRegion).toBe(false);
      expect(loadRegionConfig({ EDURA_REGION_DIRECTORY: directory }).multiRegion).toBe(false);
    });

    it('records the instance region on new workspaces', async () => {
      multi();
      process.env.EDURA_REGION = 'eu';
      const agent = request.agent(app.getHttpServer());
      const s = await agent.post('/api/auth/signup').send({ email: email('eu-signup'), password: PASSWORD, name: 'Eve Euro', workspaceName: `EU ${run}` });
      expect(s.status).toBe(201);
      const [ws] = await db.getDb().select({ region: db.workspaces.region }).from(db.workspaces).where(db.eq(db.workspaces.id, s.body.workspace.id));
      expect(ws!.region).toBe('eu');
      single();
      const s2 = await request.agent(app.getHttpServer()).post('/api/auth/signup').send({ email: email('plain-signup'), password: PASSWORD, name: 'Pat Plain', workspaceName: `Plain ${run}` });
      const [ws2] = await db.getDb().select({ region: db.workspaces.region }).from(db.workspaces).where(db.eq(db.workspaces.id, s2.body.workspace.id));
      expect(ws2!.region).toBe('us');
    });
  });
});
