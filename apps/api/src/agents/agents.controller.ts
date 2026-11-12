import {
  BadRequestException, ConflictException, Controller, Get, HttpCode, Param, Post, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { agentRuns, agentSteps, and, asc, customAgents, desc, eq, getDb, sql } from '@edura/db';
import { cancelKey, channel, enqueueAgent, publish, redisConnection } from '@edura/queue';
import {
  AnswerQuestionSchema, ApprovePlanSchema, StartAgentSchema,
  type AgentRunDTO, type AgentRunDetailDTO, type AgentRunStatus, type PlanStep, type StreamEvent,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { DOCX_MIME, contentDisposition, slugify, toAgentRunDTO, toAgentStepDTO } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const TERMINAL: AgentRunStatus[] = ['completed', 'failed', 'cancelled'];

@Controller('agents/runs')
export class AgentsController {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  @Post()
  async start(@Auth() auth: AuthContext, @ZBody(StartAgentSchema) body: z.infer<typeof StartAgentSchema>): Promise<{ runId: string }> {
    await this.access.assertContext(auth, body.context);
    if (body.threadId) await this.access.thread(auth, body.threadId, 'edit');
    if (body.workflowId) await this.access.workflow(auth, body.workflowId, 'view');
    // "@handle …" runs that custom agent through the Agent Builder path, which filters the agent's knowledge
    // to what this user may read (the filter lives in the API process, so the worker must not convert it).
    const viaAgent = body.workflowId ? null : await this.startCustomAgent(auth, body);
    if (viaAgent) return viaAgent;
    const [run] = await getDb().insert(agentRuns).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, task: body.task, context: body.context,
      threadId: body.threadId ?? null, workflowId: body.workflowId ?? null, status: 'planning',
    }).returning({ id: agentRuns.id });
    await enqueueAgent({ runId: run!.id, action: 'plan' });
    await this.audit.log(auth, 'agent.plan', { type: 'agent_run', id: run!.id }, { workflowId: body.workflowId ?? null, threadId: body.threadId ?? null });
    return { runId: run!.id };
  }

  private async startCustomAgent(auth: AuthContext, body: z.infer<typeof StartAgentSchema>): Promise<{ runId: string } | null> {
    const m = /^@([a-z0-9][a-z0-9-]{1,39})(?![a-z0-9-])\s*/i.exec(body.task.trim());
    if (!m) return null;
    const [row] = await getDb().select().from(customAgents)
      .where(and(eq(customAgents.workspaceId, auth.workspace.id), eq(customAgents.handle, m[1]!.toLowerCase()), eq(customAgents.archived, false)))
      .limit(1);
    if (!row || !ai().customAgentRoleMayRun(auth.role)) return null;
    const access = await ai().customAgentAccessFor(row, auth.user.id, auth.role);
    if (!access || !ai().customAgentLevelAtLeast(access.level, 'run')) return null; // unknown or not runnable: a normal agent run
    const created = await ai().createCustomAgentRun({
      workspaceId: auth.workspace.id, userId: auth.user.id, row, access, task: body.task.trim().slice(m[0].length),
      inputs: {}, context: body.context, threadId: body.threadId ?? null, test: false,
    });
    await this.audit.log(auth, 'agent_builder.run', { type: 'custom_agent', id: row.id }, {
      runId: created.runId, version: created.version, via: 'agents-tab', droppedKnowledge: created.droppedKnowledge,
    });
    return { runId: created.runId };
  }

  /** The caller's own runs, newest first. */
  @Get()
  async list(@Auth() auth: AuthContext): Promise<AgentRunDTO[]> {
    const rows = await getDb().select().from(agentRuns)
      .where(and(eq(agentRuns.workspaceId, auth.workspace.id), eq(agentRuns.userId, auth.user.id),
        sql`${agentRuns.context}->>'simulationRunId' is null`)) // Phase 11 — B5: simulation (sandbox) runs live on the Test tab
      .orderBy(desc(agentRuns.createdAt)).limit(200);
    return rows.map(toAgentRunDTO);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<AgentRunDetailDTO> {
    const run = await this.access.agentRun(auth, id);
    const steps = await getDb().select().from(agentSteps).where(eq(agentSteps.runId, id)).orderBy(asc(agentSteps.ordinal), asc(agentSteps.createdAt));
    return { ...toAgentRunDTO(run), steps: steps.map(toAgentStepDTO) };
  }

  /** SSE from the run's Redis channel. Opens with the current status so late subscribers are in sync. */
  @Get(':id/stream')
  async stream(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.access.agentRun(auth, id);
    const isTerminal = (e: StreamEvent): boolean => e.type === 'agent.status' && TERMINAL.includes(e.status);
    const stream = await this.sse.relay(req, res, channel.agent(id), { closeWhen: isTerminal, recheck: (a) => this.access.agentRun(a, id).then(() => true) });
    if (stream.closed) return;
    // Read state after subscribing so no transition can fall between the two.
    const run = await this.access.agentRun(auth, id).catch(() => null);
    if (!run) { stream.close(); return; }
    stream.send({ type: 'agent.status', runId: id, status: run.status });
    if (run.status === 'awaiting_approval' && run.plan?.length) {
      stream.send({ type: 'plan.proposed', runId: id, steps: run.plan });
    }
    if (run.status === 'awaiting_input' && run.pendingQuestion) {
      stream.send({ type: 'agent.question', runId: id, ...run.pendingQuestion });
    }
    if (TERMINAL.includes(run.status)) stream.close();
  }

  /** Saves the (possibly edited) plan and starts execution. */
  @Post(':id/approve')
  @HttpCode(202)
  async approve(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ApprovePlanSchema) body: z.infer<typeof ApprovePlanSchema>,
  ): Promise<void> {
    const current = await this.access.agentRun(auth, id);
    // Phase 8 — F: optional steps keep their flag, and may be skipped at approval.
    const optional = new Set((current.plan ?? []).filter((p) => p.optional).map((p) => p.id));
    const notOptional = body.steps.filter((s) => s.skip && !optional.has(s.id));
    if (notOptional.length) throw new BadRequestException(`Only optional steps can be skipped (remove "${notOptional[0]!.title}" from the plan instead)`);
    if (body.steps.every((s) => s.skip)) throw new BadRequestException('Keep at least one step');
    const plan: PlanStep[] = body.steps.map((s) => ({
      id: s.id, title: s.title, kind: s.kind, status: s.skip ? 'skipped' : 'pending', ...(s.detail !== undefined ? { detail: s.detail } : {}),
      ...(optional.has(s.id) ? { optional: true } : {}),
    }));
    if (new Set(plan.map((s) => s.id)).size !== plan.length) throw new BadRequestException('Plan step ids must be unique');
    // Conditional update: only one approval can move the run out of awaiting_approval.
    const updated = await getDb().update(agentRuns)
      .set({ plan, status: 'running', updatedAt: new Date() })
      .where(and(eq(agentRuns.id, id), eq(agentRuns.status, 'awaiting_approval')))
      .returning({ id: agentRuns.id });
    if (updated.length === 0) throw new ConflictException('This run is not awaiting plan approval');
    await enqueueAgent({ runId: id, action: 'execute' });
    await publish(channel.agent(id), { type: 'agent.status', runId: id, status: 'running' }).catch(() => undefined);
    await this.audit.log(auth, 'agent.approve', { type: 'agent_run', id }, { steps: plan.length, skipped: plan.filter((s) => s.status === 'skipped').map((s) => s.id) });
  }

  /** Stores the user's answer to the pending question and resumes the run. */
  @Post(':id/answer')
  @HttpCode(202)
  async answer(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(AnswerQuestionSchema) body: z.infer<typeof AnswerQuestionSchema>,
  ): Promise<void> {
    const run = await this.access.agentRun(auth, id);
    if (run.status !== 'awaiting_input' || !run.pendingQuestion) throw new ConflictException('This run is not waiting for an answer');
    if (run.pendingQuestion.questionId !== body.questionId) throw new ConflictException('That question is no longer pending');
    const db = getDb();
    const question = run.pendingQuestion;
    const claimed = await db.update(agentRuns)
      .set({ pendingQuestion: null, status: 'running', updatedAt: new Date() })
      .where(and(eq(agentRuns.id, id), eq(agentRuns.status, 'awaiting_input')))
      .returning({ id: agentRuns.id });
    if (claimed.length === 0) throw new ConflictException('This run is not waiting for an answer');
    const [agg] = await db.select({ max: sql<number | null>`max(${agentSteps.ordinal})` }).from(agentSteps).where(eq(agentSteps.runId, id));
    await db.insert(agentSteps).values({
      runId: id, ordinal: (agg?.max ?? -1) + 1, kind: 'answer', label: 'Answer from user',
      input: { questionId: question.questionId, question: question.question },
      output: { questionId: question.questionId, answer: body.answer },
    });
    await enqueueAgent({ runId: id, action: 'resume' });
    await publish(channel.agent(id), { type: 'agent.status', runId: id, status: 'running' }).catch(() => undefined);
    await this.audit.log(auth, 'agent.approve', { type: 'agent_run', id }, { op: 'answer', questionId: body.questionId });
  }

  @Post(':id/cancel')
  @HttpCode(202)
  async cancel(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const run = await this.access.agentRun(auth, id);
    if (TERMINAL.includes(run.status)) return; // already finished; cancelling is a no-op
    await redisConnection().set(cancelKey(id), '1', 'EX', 24 * 60 * 60);
    await getDb().update(agentRuns)
      .set({ status: 'cancelled', pendingQuestion: null, updatedAt: new Date() })
      .where(eq(agentRuns.id, id));
    await publish(channel.agent(id), { type: 'agent.status', runId: id, status: 'cancelled' }).catch(() => undefined);
    await this.audit.log(auth, 'agent.complete', { type: 'agent_run', id }, { op: 'cancel', previousStatus: run.status });
  }

  @Get(':id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const run = await this.access.agentRun(auth, id);
    if (!run.output?.trim()) throw new ConflictException('This run has no output to export yet');
    const title = run.task.split('\n')[0]!.slice(0, 120) || 'Agent output';
    const buffer = await ai().markdownToDocx({
      title, markdown: await ai().dlpFilterExport(auth.workspace.id, auth.user.id, run.output, 'agent'), citations: run.outputCitations ?? [], includeCitations: true,
    });
    await this.audit.log(auth, 'agent.complete', { type: 'agent_run', id }, { op: 'export' });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(title, 'agent-output')}.docx`));
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }
}
