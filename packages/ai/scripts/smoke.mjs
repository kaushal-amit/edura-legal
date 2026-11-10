// Optional end-to-end smoke test of @edura/ai against local Postgres/Redis (docker compose up -d).
// Uses the mock LLM unless ANTHROPIC_API_KEY is set. Creates a throwaway workspace and deletes it afterwards.
// Usage (repo root): pnpm --filter @edura/ai build && node packages/ai/scripts/smoke.mjs [--keep]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const db = require('@edura/db');
const retrieval = require('@edura/retrieval');
const ai = require('../dist/index.js');
const { DEFAULT_WORKSPACE_SETTINGS } = require('@edura/shared');

const { getDb, closeDb, eq, users, workspaces, memberships, projects, threads, messages, grids, gridColumns, gridRows, gridCells, agentRuns, agentSteps, workflows, usageEvents, memories } = db;
const d = getDb();
const log = (...a) => console.log('•', ...a);
const short = (e) => JSON.stringify(e).slice(0, 160);

const CONTRACT = `MASTER SERVICES AGREEMENT

This Master Services Agreement is entered into as of March 1, 2024 between Acme Corp ("Customer") and Beta Services LLC ("Supplier").

1. Services. Supplier shall provide the services described in each Statement of Work.

2. Term. This Agreement commences on the Effective Date and continues for three (3) years unless terminated earlier.

3. Termination for Convenience. Customer may terminate this Agreement for convenience on ninety (90) days written notice.

4. Limitation of Liability. The aggregate liability of Supplier under this Agreement shall not exceed USD 2,000,000. Neither party shall be liable for indirect or consequential losses.

5. Assignment. Neither party may assign this Agreement without the prior written consent of the other party, including by way of change of control.

6. Governing Law. This Agreement is governed by the laws of the State of New York.
`;

async function main() {
  const [user] = await d.insert(users).values({ email: `smoke-${Date.now()}@example.com`, name: 'Smoke Test' }).returning();
  const [ws] = await d.insert(workspaces).values({ name: 'Smoke WS', settings: { ...DEFAULT_WORKSPACE_SETTINGS }, wrappedDataKey: db.newWrappedDataKey() }).returning();
  await d.insert(memberships).values({ workspaceId: ws.id, userId: user.id, role: 'owner' });
  await d.insert(memories).values({ workspaceId: ws.id, userId: user.id, category: 'style', content: 'Use British spelling.' });
  const [project] = await d.insert(projects).values({ workspaceId: ws.id, ownerId: user.id, name: 'Smoke project' }).returning();
  try {
    const file = await retrieval.saveUpload({ workspaceId: ws.id, userId: user.id, projectId: project.id, name: 'Acme-MSA.txt', mimeType: 'text/plain', buffer: Buffer.from(CONTRACT) });
    log('ingesting', file.id);
    await retrieval.ingestFile(file.id);
    await ai.summarizeFile(file.id);
    const [f2] = await d.select().from(db.files).where(eq(db.files.id, file.id));
    log('file', f2.status, '|', f2.docType, '|', f2.summary?.slice(0, 100));

    // ── Assist turn ──
    const [thread] = await d.insert(threads).values({ workspaceId: ws.id, ownerId: user.id }).returning();
    const content = 'What is the liability cap and can the customer terminate for convenience?';
    const [um] = await d.insert(messages).values({ threadId: thread.id, role: 'user', content }).returning();
    const events = [];
    const { messageId } = await ai.runAssistTurn({
      workspaceId: ws.id, userId: user.id, threadId: thread.id, userMessageId: um.id,
      input: { content, context: { sources: ['ecfr'], projectIds: [project.id], fileIds: [] }, mode: 'auto' },
      emit: (e) => events.push(e),
    });
    const counts = events.reduce((m, e) => ((m[e.type] = (m[e.type] ?? 0) + 1), m), {});
    log('assist events', JSON.stringify(counts));
    const err = events.find((e) => e.type === 'error'); if (err) log('ERROR EVENT', short(err));
    const [am] = await d.select().from(messages).where(eq(messages.id, messageId));
    log('assist message', am.outputKind, am.model, `tokens ${am.inputTokens}/${am.outputTokens}`);
    console.log(am.content.split('\n').map((l) => '    ' + l).join('\n'));
    log('citations', am.citations.map((c) => `${c.index}:${c.target.kind}:${c.verification}`).join(', '));

    // Draft turn
    const dEvents = [];
    const [um2] = await d.insert(messages).values({ threadId: thread.id, role: 'user', content: 'Draft a memo summarising the liability provisions' }).returning();
    const r2 = await ai.runAssistTurn({ workspaceId: ws.id, userId: user.id, threadId: thread.id, userMessageId: um2.id,
      input: { content: 'Draft a memo summarising the liability provisions', context: { sources: [], projectIds: [project.id], fileIds: [] }, mode: 'auto' }, emit: (e) => dEvents.push(e) });
    const [dm] = await d.select().from(messages).where(eq(messages.id, r2.messageId));
    log('draft turn', dm.outputKind, dm.draftTitle, `draft ${dm.draft?.length} chars, ${dm.citations.length} citations`);

    // Plan turn
    const pEvents = [];
    const [um3] = await d.insert(messages).values({ threadId: thread.id, role: 'user', content: 'Plan a due diligence review' }).returning();
    const r3 = await ai.runAssistTurn({ workspaceId: ws.id, userId: user.id, threadId: thread.id, userMessageId: um3.id,
      input: { content: 'Plan a due diligence review of the MSA', context: { sources: [], projectIds: [project.id], fileIds: [] }, mode: 'plan' }, emit: (e) => pEvents.push(e) });
    const [pm] = await d.select().from(messages).where(eq(messages.id, r3.messageId));
    log('plan turn', pm.outputKind, 'agentRun', pm.agentRunId, pEvents.filter((e) => e.type === 'plan.proposed').length, 'plan.proposed');

    log('title:', await ai.generateThreadTitle(content));
    log('improve:', (await ai.improvePrompt(ws.id, 'liability cap?')).split('\n')[0]);

    // ── Grid ──
    const cols = await ai.proposeGridColumns({ workspaceId: ws.id, projectId: project.id });
    log('proposed columns', cols.map((c) => `${c.title}:${c.type}`).join(', '));
    const [grid] = await d.insert(grids).values({ workspaceId: ws.id, projectId: project.id, ownerId: user.id, name: 'Smoke grid' }).returning();
    const colRows = await d.insert(gridColumns).values(cols.slice(0, 5).map((c, i) => ({ gridId: grid.id, ordinal: i, title: c.title, prompt: c.prompt, type: c.type, options: c.options ?? null }))).returning();
    const [row] = await d.insert(gridRows).values({ gridId: grid.id, fileId: file.id, ordinal: 0 }).returning();
    const cells = await d.insert(gridCells).values(colRows.map((c) => ({ gridId: grid.id, rowId: row.id, columnId: c.id }))).returning();
    for (const c of cells) {
      const r = await ai.runGridCell(c.id);
      const col = colRows.find((x) => x.id === c.columnId);
      log(`cell ${col.title} (${col.type}) =`, r.value, '|', r.verdict, '|', r.citations.length, 'cit');
    }
    const gEvents = [];
    await ai.askGrid({ gridId: grid.id, question: 'Which documents allow termination for convenience?', emit: (e) => gEvents.push(e) });
    log('askGrid', gEvents.filter((e) => e.type === 'text.delta').map((e) => e.text).join('').slice(0, 160).replace(/\n/g, ' '), '| citations', gEvents.filter((e) => e.type === 'citation').length);

    // ── Agent run (free-form) ──
    const [run] = await d.insert(agentRuns).values({ workspaceId: ws.id, userId: user.id, task: 'Assess the risk of the MSA liability and termination terms for the customer', context: { sources: ['ecfr'], projectIds: [project.id], fileIds: [] } }).returning();
    const aEvents = [];
    const emit = (e) => aEvents.push(e);
    await ai.planAgentRun(run.id, emit);
    await d.update(agentRuns).set({ status: 'running' }).where(eq(agentRuns.id, run.id));
    await ai.executeAgentRun(run.id, emit);
    let [done] = await d.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    log('agent run', done.status, done.plan.map((p) => `${p.kind}:${p.status}`).join(' '), `output ${done.output?.length} chars, ${done.outputCitations.length} citations`, done.error ?? '');

    // ── Workflow run with an input question + checkpoint, answered and resumed ──
    const wf = ai.SYSTEM_WORKFLOWS.find((w) => w.name === 'MSA Issues List');
    const [wfRow] = await d.insert(workflows).values({ workspaceId: ws.id, ownerId: user.id, name: wf.name + ' (smoke)', description: wf.description, category: wf.category, definition: wf.definition, published: true }).returning();
    const [wrun] = await d.insert(agentRuns).values({ workspaceId: ws.id, userId: user.id, workflowId: wfRow.id, task: wf.name, context: { sources: [], projectIds: [project.id], fileIds: [] } }).returning();
    const wEvents = [];
    await ai.planAgentRun(wrun.id, (e) => wEvents.push(e));
    await d.update(agentRuns).set({ status: 'running' }).where(eq(agentRuns.id, wrun.id));
    for (let round = 0; round < 5; round++) {
      await ai.executeAgentRun(wrun.id, (e) => wEvents.push(e));
      const [cur] = await d.select().from(agentRuns).where(eq(agentRuns.id, wrun.id));
      if (cur.status !== 'awaiting_input') break;
      log('workflow question:', cur.pendingQuestion.question.split('\n')[0]);
      const steps = await d.select().from(agentSteps).where(eq(agentSteps.runId, wrun.id));
      const answer = cur.pendingQuestion.options ? 'Continue' : 'We act for the customer (Acme); priority is a higher liability cap.';
      await d.insert(agentSteps).values({ runId: wrun.id, ordinal: steps.length + 100, kind: 'answer', label: answer, input: { questionId: cur.pendingQuestion.questionId }, output: { questionId: cur.pendingQuestion.questionId, answer } });
      await d.update(agentRuns).set({ pendingQuestion: null, status: 'running' }).where(eq(agentRuns.id, wrun.id));
    }
    [done] = await d.select().from(agentRuns).where(eq(agentRuns.id, wrun.id));
    log('workflow run', done.status, done.plan.map((p) => `${p.id}:${p.status}`).join(' '), `output ${done.output?.length} chars, ${done.outputCitations.length} citations`, done.error ?? '');

    const docx = await ai.markdownToDocx({ title: 'Smoke', markdown: done.output ?? am.content, citations: done.outputCitations, includeCitations: true });
    log('docx bytes', docx.length);
    const usage = await d.select().from(usageEvents).where(eq(usageEvents.workspaceId, ws.id));
    log('usage events', usage.length, [...new Set(usage.map((u) => u.feature))].join(','));
    const wfDraft = await ai.draftWorkflow('Review supplier contracts for GDPR data processing terms');
    log('draftWorkflow steps', wfDraft.steps.map((s) => s.type).join(','));
  } finally {
    if (!process.argv.includes('--keep')) {
      await d.delete(workspaces).where(eq(workspaces.id, ws.id));
      await d.delete(users).where(eq(users.id, user.id)).catch(() => undefined);
    }
    await closeDb();
    try { require('@edura/queue').redisConnection().disconnect(); } catch { /* ignore */ }
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
