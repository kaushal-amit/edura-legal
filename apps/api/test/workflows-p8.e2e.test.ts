/**
 * Phase 8 — F e2e against the compiled API (dist/) and the docker Postgres + Redis: workflow step types (branch,
 * optional steps skipped at approval and at run time, file output, deep analysis, connector tool step, office edit),
 * the agent-run retry policy, and conversational edit / improve proposals for workflows and custom agents.
 * WorkflowsP8Module and OfficeP8Module are mounted next to AppModule so the suite passes before the lead registers them.
 * Agent runs execute in this process (planAgentRun / executeAgentRun) and queue jobs are captured, so a running
 * worker never picks them up. Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import 'reflect-metadata';
import { signupVerified } from './verify-helper.js';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';
process.env.AGENT_RETRY_BACKOFF_MS = '0';

const require = createRequire(import.meta.url);
const aiRequire = createRequire(require.resolve('@edura/ai'));
const JSZip = aiRequire('jszip') as typeof import('jszip');
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from change_proposals limit 1`),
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
if (!ok) console.warn('[workflows-p8 e2e] Postgres/Redis (or migration 0008) not available: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@wfp8-e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;
type DevServer = { port: number; url: string; calls: { name: string; arguments: Record<string, unknown> }[]; close(): Promise<void> };

const CONTRACT = 'Master Services Agreement. Clause 12.3: The Supplier\'s total liability shall not exceed USD 2,000,000 in any contract year. '
  + 'Clause 14: Either party may terminate for convenience on 90 days written notice. Clause 20: This agreement is governed by the laws of New York.';

describe.skipIf(!ok)('Phase 8 F: workflow builder depth and agent retries e2e', () => {
  let app: INestApplication;
  let owner: Agent; let viewer: Agent;
  let workspaceId: string; let ownerId: string; let projectId: string; let contractFileId: string;
  let aiMod: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let mcp: DevServer; let connectorId: string;
  const jobs: { runId: string; action: string }[] = [];
  const queue = require('@edura/queue') as typeof import('@edura/queue') & Record<string, unknown>;
  const originals = { enqueueAgent: queue.enqueueAgent, enqueueIngest: queue.enqueueIngest };

  const runRow = async (id: string) => (await db.getDb().select().from(db.agentRuns).where(db.eq(db.agentRuns.id, id)))[0]!;
  const steps = async (id: string) => db.getDb().select().from(db.agentSteps).where(db.eq(db.agentSteps.runId, id)).orderBy(db.asc(db.agentSteps.ordinal));

  /** Create a workflow, start it, plan it in-process and return the run id (awaiting approval). */
  async function startWorkflow(definition: unknown, inputs: Record<string, string> = {}, extra: Record<string, unknown> = {}): Promise<{ workflowId: string; runId: string }> {
    const wf = await owner.post('/api/workflows').send({ name: `WF ${randomUUID().slice(0, 6)}`, description: 'p8', definition });
    expect(wf.status).toBe(201);
    const r = await owner.post(`/api/workflows/${wf.body.id}/run`).send({ inputs, projectId, ...extra });
    expect(r.status).toBe(201);
    await aiMod.planAgentRun(r.body.runId, () => undefined);
    expect((await runRow(r.body.runId)).status).toBe('awaiting_approval');
    return { workflowId: wf.body.id, runId: r.body.runId };
  }

  async function approve(runId: string, skip: string[] = []): Promise<request.Response> {
    const plan = (await runRow(runId)).plan;
    return owner.post(`/api/agents/runs/${runId}/approve`).send({ steps: plan.map((s) => ({ id: s.id, title: s.title, kind: s.kind, ...(s.detail ? { detail: s.detail } : {}), ...(skip.includes(s.id) ? { skip: true } : {}) })) });
  }

  beforeAll(async () => {
    aiMod = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    aiMod.setLLMForTesting(new aiMod.MockProvider());
    aiMod.setUsageSinkForTesting(async () => undefined);
    // Capture queue jobs: runs execute in this process, never on a running worker.
    queue.enqueueAgent = (async (job: { runId: string; action: string }) => { jobs.push(job); }) as never;
    queue.enqueueIngest = (async () => undefined) as never;

    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { WorkflowsP8Module } = require('../dist/workflows-p8/workflows-p8.module.js') as typeof import('../src/workflows-p8/workflows-p8.module.js');
    const { OfficeP8Module } = require('../dist/office-p8/office-p8.module.js') as typeof import('../src/office-p8/office-p8.module.js');
    @Module({ imports: [AppModule, WorkflowsP8Module, OfficeP8Module] })
    class TestRoot {}
    app = await NestFactory.create(TestRoot, { logger: false });
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    await app.listen(0, '127.0.0.1');
    const http = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    [owner, viewer] = Array.from({ length: 2 }, () => request.agent(http));

    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `WFP8 ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('viewer'), role: 'viewer' })).status).toBe(201);
    expect((await signupVerified(viewer, { email: email('viewer'), password: PASSWORD, name: 'Vic', workspaceName: 'ignored' })).status).toBe(201);
    projectId = (await owner.post('/api/projects').send({ name: `Deal ${run}` })).body.id;
    const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'msa.txt', mimeType: 'text/plain', buffer: Buffer.from(CONTRACT) });
    contractFileId = f.id;
    await retrieval.ingestFile(contractFileId);

    const { startDevMcpServer } = (await import('../scripts/dev-mcp-server.mjs' as string)) as { startDevMcpServer(o: { port?: number; token?: string | null }): Promise<DevServer> };
    mcp = await startDevMcpServer({ port: 0, token: 'wf-token' });
    const tools = await aiMod.listConnectorMcpTools({ url: mcp.url, authorization: 'Bearer wf-token' });
    const [c] = await db.getDb().insert(db.connectors).values({
      workspaceId, name: 'Dev tools', url: mcp.url, authEncrypted: await aiMod.encryptConnectorAuth(workspaceId, 'Bearer wf-token'), enabled: true, createdBy: ownerId,
      toolsCache: tools, allowedTools: ['echo', 'lookup_matter'], confirmTools: ['lookup_matter'],
    }).returning();
    connectorId = c!.id;
  }, 120_000);

  afterAll(async () => {
    queue.enqueueAgent = originals.enqueueAgent;
    queue.enqueueIngest = originals.enqueueIngest;
    aiMod?.setLLMForTesting(null);
    aiMod?.setUsageSinkForTesting(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@wfp8-e2e.edura.test`));
    await mcp?.close();
    await app?.close();
    await db.closeDb();
    try { queue.redisConnection().disconnect(); } catch { /* never opened */ }
  });

  // ───────────────────────── Definitions ─────────────────────────

  describe('definitions', () => {
    it('accepts the new step types and still lists the built-in workflows', async () => {
      const def = {
        steps: [
          { id: 'facts', type: 'input', title: 'Facts', prompt: 'Describe the dispute' },
          { id: 'law', type: 'deep_analysis', title: 'Research', question: '{{inputs.facts}}', sources: [] },
          { id: 'gate', type: 'branch', title: 'Risky?', condition: { mode: 'model', stepId: 'law', question: 'Is litigation likely?' }, ifTrue: ['memo'], ifFalse: [] },
          { id: 'memo', type: 'draft', title: 'Memo', prompt: 'Write it', optional: true },
          { id: 'save', type: 'file_output', title: 'Save', format: 'docx', fromStepId: 'memo' },
        ],
        retry: { maxAttempts: 2 },
      };
      const r = await owner.post('/api/workflows').send({ name: 'P8 definition', definition: def });
      expect(r.status).toBe(201);
      expect(r.body.definition.steps.map((s: { type: string }) => s.type)).toEqual(['input', 'deep_analysis', 'branch', 'draft', 'file_output']);
      expect(r.body.definition.retry).toMatchObject({ maxAttempts: 2, backoffMs: 2000 });
      const list = await owner.get('/api/workflows');
      expect(list.body.filter((w: { workspaceId: string | null }) => !w.workspaceId).length).toBeGreaterThanOrEqual(9);
    });

    it('rejects branches and file outputs that point at the wrong steps', async () => {
      const bad = await owner.post('/api/workflows').send({
        name: 'Bad', definition: { steps: [
          { id: 'a', type: 'llm', title: 'A', prompt: 'x' },
          { id: 'b', type: 'branch', title: 'B', condition: { mode: 'rule', stepId: 'c', operator: 'not_empty' }, ifTrue: ['a'], ifFalse: ['zzz'] },
          { id: 'c', type: 'file_output', title: 'C', format: 'pdf', fromStepId: 'nope' },
        ] },
      });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toMatch(/comes after it|only skip later steps|does not exist/);
    });
  });

  // ───────────────────────── Runs ─────────────────────────

  describe('runs', () => {
    it('branches, skips an optional step at approval, and saves file outputs', async () => {
      const { runId } = await startWorkflow({
        steps: [
          { id: 'facts', type: 'input', title: 'Facts', prompt: 'Describe the deal' },
          { id: 'analysis', type: 'llm', title: 'Assess the liability cap', prompt: 'Assess the liability cap for {{inputs.facts}}' },
          { id: 'gate', type: 'branch', title: 'Analysis available?', condition: { mode: 'rule', stepId: 'analysis', operator: 'not_empty' }, ifTrue: ['memo'], ifFalse: ['note'] },
          { id: 'memo', type: 'draft', title: 'Liability memo', prompt: 'Write a memo on {{steps.analysis}}' },
          { id: 'note', type: 'draft', title: 'Short note', prompt: 'Write a one-line note' },
          { id: 'extra', type: 'llm', title: 'Extra review', prompt: 'Second opinion', optional: true },
          { id: 'save', type: 'file_output', title: 'Save the memo', format: 'docx', fromStepId: 'memo', fileName: 'Liability memo.docx' },
          { id: 'sheet', type: 'file_output', title: 'Spreadsheet copy', format: 'xlsx', fromStepId: 'memo', saveTo: 'none' },
        ],
      }, { facts: 'Supplier MSA, we act for the customer' });
      const plan = (await runRow(runId)).plan;
      expect(plan.find((s) => s.id === 'extra')?.optional).toBe(true);
      expect(plan.map((s) => s.kind)).toEqual(['input', 'analyze', 'branch', 'draft', 'draft', 'analyze', 'file_output', 'file_output']);

      expect((await approve(runId, ['memo'])).status).toBe(400); // not optional
      const a = await approve(runId, ['extra']);
      expect(a.status).toBe(202);
      expect(jobs).toContainEqual({ runId, action: 'execute' });
      expect((await runRow(runId)).plan.find((s) => s.id === 'extra')!.status).toBe('skipped');

      await aiMod.executeAgentRun(runId, () => undefined);
      const r = await runRow(runId);
      expect(r.status).toBe('completed');
      const status = Object.fromEntries(r.plan.map((s) => [s.id, s.status]));
      expect(status).toMatchObject({ analysis: 'done', gate: 'done', memo: 'done', note: 'skipped', extra: 'skipped', save: 'done', sheet: 'done' });
      const st = await steps(runId);
      const gate = st.find((s) => s.kind === 'worker' && s.planStepId === 'gate')!.output as { branch: { answer: boolean; skipped: string[] } };
      expect(gate.branch).toMatchObject({ answer: true, skipped: ['note'] });
      const saved = (st.find((s) => s.kind === 'worker' && s.planStepId === 'save')!.output as { files: { fileId: string; name: string; projectId: string | null }[] }).files[0]!;
      expect(saved).toMatchObject({ name: 'Liability memo.docx', projectId });
      const [file] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, saved.fileId));
      expect(file).toMatchObject({ projectId, ext: 'docx' });
      const content = await retrieval.readFileContent(saved.fileId);
      expect(await (await JSZip.loadAsync(content.buffer)).file('word/document.xml')!.async('string')).toContain('Liability memo');
      const sheet = (st.find((s) => s.kind === 'worker' && s.planStepId === 'sheet')!.output as { files: { projectId: string | null; name: string }[] }).files[0]!;
      expect(sheet).toMatchObject({ projectId: null });
      expect(sheet.name).toMatch(/\.xlsx$/);
    }, 60_000);

    it('skips an optional step while the run waits on it, and refuses to skip a required one', async () => {
      const { runId } = await startWorkflow({
        steps: [
          { id: 'analysis', type: 'llm', title: 'Analyse', prompt: 'Analyse termination rights' },
          { id: 'review', type: 'checkpoint', title: 'Partner review', instructions: 'Check the analysis', optional: true },
          { id: 'draft', type: 'draft', title: 'Advice', prompt: 'Write the advice' },
        ],
      });
      expect((await approve(runId)).status).toBe(202);
      await aiMod.executeAgentRun(runId, () => undefined);
      let r = await runRow(runId);
      expect(r.status).toBe('awaiting_input');
      expect(r.pendingQuestion?.questionId).toBe('q-review');
      expect((await owner.post(`/api/agents/runs/${runId}/steps/draft/skip`).send({})).status).toBe(400);
      const sk = await owner.post(`/api/agents/runs/${runId}/steps/review/skip`).send({ reason: 'Partner unavailable' });
      expect(sk.status).toBe(202);
      expect(jobs).toContainEqual({ runId, action: 'resume' });
      r = await runRow(runId);
      expect(r.status).toBe('running');
      expect(r.pendingQuestion).toBeNull();
      await aiMod.executeAgentRun(runId, () => undefined);
      r = await runRow(runId);
      expect(r.status).toBe('completed');
      expect(r.plan.find((s) => s.id === 'review')!.status).toBe('skipped');
      const worker = (await steps(runId)).find((s) => s.kind === 'worker' && s.planStepId === 'review')!;
      expect(worker.output).toMatchObject({ status: 'skipped', summary: 'Partner unavailable' });
      expect((await owner.post(`/api/agents/runs/${runId}/steps/review/skip`).send({})).status).toBe(409);
    }, 60_000);

    it('retries transient model failures with backoff and records each retry', async () => {
      let failures = 0;
      const mock = new aiMod.MockProvider();
      aiMod.setLLMForTesting({
        name: 'mock',
        async chat(req) {
          if (req.task === 'agent_analyze' && failures < 2) { failures++; throw Object.assign(new Error('Overloaded'), { status: 529 }); }
          return mock.chat(req);
        },
      });
      try {
        const { runId } = await startWorkflow({
          steps: [{ id: 'analysis', type: 'llm', title: 'Analyse', prompt: 'Analyse the cap' }, { id: 'draft', type: 'draft', title: 'Advice', prompt: 'Write it' }],
          retry: { maxAttempts: 3, backoffMs: 0 },
        });
        expect((await approve(runId)).status).toBe(202);
        await aiMod.executeAgentRun(runId, () => undefined);
        expect((await runRow(runId)).status).toBe('completed');
        const st = await steps(runId);
        const retries = st.filter((s) => s.kind === 'retry');
        expect(retries).toHaveLength(2);
        expect(retries[0]!.output).toMatchObject({ status: 'retry', attempt: 1, transient: true });
        const worker = st.find((s) => s.kind === 'worker' && s.planStepId === 'analysis')!.output as { status: string; retries: number; attempts: unknown[] };
        expect(worker).toMatchObject({ status: 'done', retries: 2 });
        expect(worker.attempts).toHaveLength(2);
        const audits = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'agent.step_retry')));
        expect(audits.length).toBeGreaterThanOrEqual(2);
      } finally {
        aiMod.setLLMForTesting(new aiMod.MockProvider());
      }
    }, 60_000);

    it('gives up after the last attempt and fails the step (not the whole run)', async () => {
      const mock = new aiMod.MockProvider();
      aiMod.setLLMForTesting({ name: 'mock', async chat(req) { if (req.task === 'agent_analyze') throw Object.assign(new Error('Service unavailable'), { status: 503 }); return mock.chat(req); } });
      try {
        const { runId } = await startWorkflow({
          steps: [{ id: 'analysis', type: 'llm', title: 'Analyse', prompt: 'x' }, { id: 'draft', type: 'draft', title: 'Advice', prompt: 'Write it' }],
          retry: { maxAttempts: 2, backoffMs: 0 },
        });
        expect((await approve(runId)).status).toBe(202);
        await aiMod.executeAgentRun(runId, () => undefined);
        const r = await runRow(runId);
        expect(r.status).toBe('completed');
        expect(r.plan.find((s) => s.id === 'analysis')!.status).toBe('error');
        expect((await steps(runId)).filter((s) => s.kind === 'retry')).toHaveLength(1);
      } finally {
        aiMod.setLLMForTesting(new aiMod.MockProvider());
      }
    }, 60_000);

    it('runs a deep analysis over the Vault with citations carried into the run', async () => {
      const { runId } = await startWorkflow({
        steps: [
          { id: 'research', type: 'deep_analysis', title: 'Research the liability position', question: 'What is the liability cap and can the agreement be terminated for convenience?', maxSearches: 4 },
          { id: 'draft', type: 'draft', title: 'Advice', prompt: 'Summarise {{steps.research}}' },
        ],
      });
      expect((await approve(runId)).status).toBe(202);
      await aiMod.executeAgentRun(runId, () => undefined);
      const r = await runRow(runId);
      expect(r.status).toBe('completed');
      const worker = (await steps(runId)).find((s) => s.kind === 'worker' && s.planStepId === 'research')!.output as { status: string; text: string; citables: unknown[]; research: { searches: number } };
      expect(worker.status).toBe('done');
      expect(worker.research.searches).toBeGreaterThan(0);
      expect(worker.text).toMatch(/\[\[c:\d+\]\]/);
      expect(worker.citables.length).toBeGreaterThan(0);
      expect(r.outputCitations.length).toBeGreaterThan(0);
    }, 90_000);

    it('calls connector tools: a direct call, and a confirm-required call that pauses for Allow', async () => {
      const tools = await owner.get('/api/workflows-p8/connector-tools');
      expect(tools.status).toBe(200);
      expect(tools.body).toEqual(expect.arrayContaining([
        expect.objectContaining({ connectorId, tool: 'echo', requiresConfirmation: false }),
        expect.objectContaining({ connectorId, tool: 'lookup_matter', requiresConfirmation: true }),
      ]));
      const before = mcp.calls.length;
      const { runId } = await startWorkflow({
        steps: [
          { id: 'ping', type: 'connector', title: 'Echo the matter', connectorId, tool: 'echo', arguments: { text: 'matter {{inputs.ref}}' } },
          { id: 'lookup', type: 'connector', title: 'Look up the matter', connectorId, tool: 'lookup_matter', arguments: { query: '{{inputs.ref}}' } },
          { id: 'draft', type: 'draft', title: 'Matter summary', prompt: 'Summarise the matter' },
        ],
      }, { ref: 'M-1001' });
      expect((await approve(runId)).status).toBe(202);
      await aiMod.executeAgentRun(runId, () => undefined);
      let r = await runRow(runId);
      expect(r.status).toBe('awaiting_input');
      expect(r.pendingQuestion).toMatchObject({ questionId: 'cs-lookup', options: ['Allow', 'Deny'] });
      expect(r.pendingQuestion!.question).toContain('M-1001');
      expect(mcp.calls.slice(before).map((c) => c.name)).toEqual(['echo']);
      expect(mcp.calls.slice(before)[0]!.arguments).toEqual({ text: 'matter M-1001' });
      expect((await owner.post(`/api/agents/runs/${runId}/answer`).send({ questionId: 'cs-lookup', answer: 'Allow' })).status).toBe(202);
      await aiMod.executeAgentRun(runId, () => undefined);
      r = await runRow(runId);
      expect(r.status).toBe('completed');
      expect(mcp.calls.slice(before).map((c) => c.name)).toEqual(['echo', 'lookup_matter']);
      const worker = (await steps(runId)).find((s) => s.kind === 'worker' && s.planStepId === 'lookup')!.output as { status: string; text: string };
      expect(worker.status).toBe('done');
      expect(worker.text).toMatch(/\[\[c:\d+\]\]/);
    }, 60_000);

    it('edits Office files in scope as new versions (the agent tool)', async () => {
      const docx = await aiMod.markdownToDocx({ title: 'Side letter', markdown: 'Payment is due within **30 days** of invoice.', citations: [], includeCitations: false, formatting: null });
      const f = await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'side-letter.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx });
      await db.getDb().update(db.files).set({ status: 'ready' }).where(db.eq(db.files.id, f.id));
      const { runId } = await startWorkflow({
        steps: [{ id: 'edit', type: 'office_edit', title: 'Update the payment term', instructions: 'Replace "30 days" with "45 days"', fileTypes: ['docx'] }],
      }, {}, { fileIds: [f.id], projectId: undefined });
      expect((await approve(runId)).status).toBe(202);
      await aiMod.executeAgentRun(runId, () => undefined);
      expect((await runRow(runId)).status).toBe('completed');
      const out = (await steps(runId)).find((s) => s.kind === 'worker' && s.planStepId === 'edit')!.output as { status: string; files: { fileId: string; name: string; projectId: string | null }[] };
      expect(out.status).toBe('done');
      expect(out.files[0]).toMatchObject({ name: 'side-letter (v2).docx', projectId });
      const edited = await retrieval.readFileContent(out.files[0]!.fileId);
      const xml = await (await JSZip.loadAsync(edited.buffer)).file('word/document.xml')!.async('string');
      expect(xml).toContain('45 days');
      expect(await (await JSZip.loadAsync((await retrieval.readFileContent(f.id)).buffer)).file('word/document.xml')!.async('string')).toContain('30 days');
      const versions = await owner.get(`/api/office-p8/files/${f.id}/versions`);
      expect(versions.body.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    }, 60_000);
  });

  // ───────────────────────── Proposals ─────────────────────────

  describe('conversational edit / improve', () => {
    it('proposes a workflow edit as a diff, applies it on accept, and refuses a second decision', async () => {
      const wf = await owner.post('/api/workflows').send({ name: 'Summary', definition: {
        steps: [{ id: 'facts', type: 'retrieve', title: 'Find terms', query: 'fees term' }, { id: 'draft', type: 'draft', title: 'Summary', prompt: 'Summarise' }],
      } });
      const p = await owner.post(`/api/workflows/${wf.body.id}/proposals`).send({ kind: 'edit', message: 'Also save the output as a Word file' });
      expect(p.status).toBe(201);
      expect(p.body.status).toBe('proposed');
      expect(p.body.diff).toEqual([expect.objectContaining({ change: 'added', label: expect.stringContaining('Save as DOCX') })]);
      // nothing changed yet
      expect((await owner.get(`/api/workflows/${wf.body.id}`)).body.definition.steps).toHaveLength(2);
      expect((await viewer.post(`/api/workflows/${wf.body.id}/proposals`).send({ kind: 'improve' })).status).toBeGreaterThanOrEqual(403);
      const acc = await owner.post(`/api/workflow-proposals/${p.body.id}/accept`).send({});
      expect(acc.status).toBe(200);
      expect(acc.body.workflow.version).toBe(wf.body.version + 1);
      expect(acc.body.workflow.definition.steps.at(-1)).toMatchObject({ type: 'file_output', fromStepId: 'draft' });
      expect((await owner.post(`/api/workflow-proposals/${p.body.id}/accept`).send({})).status).toBe(409);

      const imp = await owner.post(`/api/workflows/${wf.body.id}/proposals`).send({ kind: 'improve' });
      expect(imp.status).toBe(201);
      expect(imp.body.recommendations.length).toBeGreaterThan(0);
      expect(imp.body.recommendations.some((r: { applied: boolean }) => r.applied)).toBe(true);
      // the workflow is saved meanwhile: the proposal is stale
      expect((await owner.patch(`/api/workflows/${wf.body.id}`).send({ definition: acc.body.workflow.definition })).status).toBe(200);
      expect((await owner.post(`/api/workflow-proposals/${imp.body.id}/accept`).send({})).status).toBe(409);
      const list = await owner.get(`/api/workflows/${wf.body.id}/proposals`);
      expect(list.body.map((x: { status: string }) => x.status)).toEqual(['stale', 'accepted']);

      const rej = await owner.post(`/api/workflows/${wf.body.id}/proposals`).send({ kind: 'edit', message: 'Add a human review checkpoint' });
      expect((await owner.post(`/api/workflow-proposals/${rej.body.id}/reject`).send({})).body.status).toBe('rejected');
    });

    it('edits and improves a custom agent through proposals (a new version on accept)', async () => {
      const a = await owner.post('/api/agent-builder/agents').send({ name: 'NDA reviewer', instructions: 'Review NDAs.' });
      expect(a.status).toBe(201);
      const p = await owner.post(`/api/agent-builder/agents/${a.body.id}/proposals`).send({ kind: 'edit', message: 'Add a required input field "Counterparty name"' });
      expect(p.status).toBe(201);
      expect(p.body.diff).toEqual([expect.objectContaining({ path: 'inputs.counterparty_name', change: 'added' })]);
      // a follow-up turn builds on the open proposal
      const p2 = await owner.post(`/api/agent-builder/agents/${a.body.id}/proposals`).send({ kind: 'edit', message: 'Rename it to "Mutual NDA reviewer"', basedOn: p.body.id });
      expect(p2.status).toBe(201);
      expect(p2.body.diff.map((d: { path: string }) => d.path).sort()).toEqual(['inputs.counterparty_name', 'name']);
      const acc = await owner.post(`/api/agent-builder/proposals/${p2.body.id}/accept`).send({});
      expect(acc.status).toBe(200);
      expect(acc.body.agent).toMatchObject({ name: 'Mutual NDA reviewer', version: a.body.version + 1 });
      expect(acc.body.agent.config.inputs).toEqual([expect.objectContaining({ key: 'counterparty_name', required: true })]);
      expect((await owner.post(`/api/agent-builder/proposals/${p.body.id}/accept`).send({})).status).toBe(409); // superseded

      const imp = await owner.post(`/api/agent-builder/agents/${a.body.id}/proposals`).send({ kind: 'improve' });
      expect(imp.status).toBe(201);
      expect(imp.body.recommendations.map((r: { title: string }) => r.title)).toEqual(expect.arrayContaining(['Add an output template']));
      expect((await owner.post(`/api/agent-builder/proposals/${imp.body.id}/reject`).send({})).body.status).toBe('rejected');
      const versions = await owner.get(`/api/agent-builder/agents/${a.body.id}/versions`);
      expect(versions.body[0].note).toMatch(/Edit accepted/);
    });
  });
});
