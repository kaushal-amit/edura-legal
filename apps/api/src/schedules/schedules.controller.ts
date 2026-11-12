import {
  BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import { agentRuns, agentSchedules, and, desc, eq, getDb, inArray, workflows } from '@edura/db';
import {
  CreateAgentScheduleSchema, UpdateAgentScheduleSchema,
  type AgentRunStatus, type AgentScheduleDTO, type AgentSchedulePreviewDTO, type QueryContext,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { cronError, nextCronRuns } from './cron.js';
import { Feature } from '../common/features.js'; // Phase 11 — B3 (preview feature)

type ScheduleRow = typeof agentSchedules.$inferSelect;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (d: Date | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

function toScheduleDTO(r: ScheduleRow, workflowName: string | null, lastRunStatus: AgentRunStatus | null): AgentScheduleDTO {
  const meta = (r.metadata ?? {}) as { inputs?: Record<string, string> };
  return {
    id: r.id, userId: r.userId, name: r.name, task: r.task, context: r.context, workflowId: r.workflowId, workflowName,
    inputs: meta.inputs ?? {}, cron: r.cron, timezone: r.timezone, autoApprove: r.autoApprove, enabled: r.enabled,
    nextRunAt: iso(r.nextRunAt), lastRunAt: iso(r.lastRunAt), lastRunId: r.lastRunId, lastRunStatus,
    createdAt: iso(r.createdAt)!,
  };
}

function assertCron(cron: string, timezone: string): void {
  const err = cronError(cron, timezone);
  if (err) throw new BadRequestException(err);
}

@Feature('agent_schedules') // Phase 11 — B3: preview feature (terms accepted + switched on in Settings → Features)
@Controller('agent-schedules')
export class SchedulesController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async toDTOs(rows: ScheduleRow[]): Promise<AgentScheduleDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const wfIds = [...new Set(rows.map((r) => r.workflowId).filter((x): x is string => !!x))];
    const runIds = [...new Set(rows.map((r) => r.lastRunId).filter((x): x is string => !!x))];
    const wfs = wfIds.length ? await db.select({ id: workflows.id, name: workflows.name }).from(workflows).where(inArray(workflows.id, wfIds)) : [];
    const runs = runIds.length ? await db.select({ id: agentRuns.id, status: agentRuns.status }).from(agentRuns).where(inArray(agentRuns.id, runIds)) : [];
    const wfName = new Map(wfs.map((w) => [w.id, w.name]));
    const runStatus = new Map(runs.map((r) => [r.id, r.status]));
    return rows.map((r) => toScheduleDTO(r, r.workflowId ? wfName.get(r.workflowId) ?? null : null, r.lastRunId ? runStatus.get(r.lastRunId) ?? null : null));
  }

  /** Own schedule (admins may manage any schedule in the workspace). */
  private async load(auth: AuthContext, id: string): Promise<ScheduleRow> {
    if (!UUID_RE.test(id)) throw new NotFoundException('Schedule not found');
    const [row] = await getDb().select().from(agentSchedules)
      .where(and(eq(agentSchedules.id, id), eq(agentSchedules.workspaceId, auth.workspace.id)));
    if (!row || (row.userId !== auth.user.id && !isAdminRole(auth.role))) throw new NotFoundException('Schedule not found');
    return row;
  }

  private async assertRunnable(auth: AuthContext, context: QueryContext, workflowId: string | null | undefined): Promise<void> {
    await this.access.assertContext(auth, context);
    if (workflowId) await this.access.workflow(auth, workflowId, 'view');
  }

  /** The caller's schedules, newest first. */
  @Get()
  async list(@Auth() auth: AuthContext): Promise<AgentScheduleDTO[]> {
    const rows = await getDb().select().from(agentSchedules)
      .where(and(eq(agentSchedules.workspaceId, auth.workspace.id), eq(agentSchedules.userId, auth.user.id)))
      .orderBy(desc(agentSchedules.createdAt)).limit(200);
    return this.toDTOs(rows);
  }

  /** Next run times for the editor: `?cron=0 8 * * *&timezone=Europe/London`. */
  @Get('preview')
  preview(@Query('cron') cron = '', @Query('timezone') timezone = 'UTC'): AgentSchedulePreviewDTO {
    const err = cron.trim().split(/\s+/).length !== 5 ? 'Use a 5-field cron expression (minute hour day month weekday)' : cronError(cron, timezone);
    if (err) return { valid: false, error: err, next: [] };
    return { valid: true, error: null, next: nextCronRuns(cron, timezone, new Date(), 5).map((d) => d.toISOString()) };
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<AgentScheduleDTO> {
    return (await this.toDTOs([await this.load(auth, id)]))[0]!;
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateAgentScheduleSchema) body: z.infer<typeof CreateAgentScheduleSchema>): Promise<AgentScheduleDTO> {
    assertCron(body.cron, body.timezone);
    await this.assertRunnable(auth, body.context, body.workflowId);
    const nextRunAt = body.enabled ? nextCronRuns(body.cron, body.timezone)[0]! : null;
    const [row] = await getDb().insert(agentSchedules).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, name: body.name, task: body.task, context: body.context,
      workflowId: body.workflowId ?? null, cron: body.cron.trim().split(/\s+/).join(' '), timezone: body.timezone,
      autoApprove: body.autoApprove, enabled: body.enabled, nextRunAt, metadata: { inputs: body.inputs },
    }).returning();
    await this.audit.log(auth, 'schedule.create', { type: 'agent_schedule', id: row!.id }, {
      cron: row!.cron, timezone: row!.timezone, autoApprove: row!.autoApprove, workflowId: row!.workflowId,
    });
    return (await this.toDTOs([row!]))[0]!;
  }

  @Patch(':id')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateAgentScheduleSchema) body: z.infer<typeof UpdateAgentScheduleSchema>,
  ): Promise<AgentScheduleDTO> {
    const row = await this.load(auth, id);
    const cron = body.cron !== undefined ? body.cron.trim().split(/\s+/).join(' ') : row.cron;
    const timezone = body.timezone ?? row.timezone;
    const enabled = body.enabled ?? row.enabled;
    if (body.cron !== undefined || body.timezone !== undefined) assertCron(cron, timezone);
    if (body.context !== undefined || body.workflowId !== undefined) {
      await this.assertRunnable(auth, body.context ?? row.context, body.workflowId === undefined ? row.workflowId : body.workflowId);
    }
    const reschedule = body.cron !== undefined || body.timezone !== undefined || body.enabled !== undefined;
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    const [updated] = await getDb().update(agentSchedules).set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.task !== undefined ? { task: body.task } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
      ...(body.workflowId !== undefined ? { workflowId: body.workflowId } : {}),
      ...(body.autoApprove !== undefined ? { autoApprove: body.autoApprove } : {}),
      cron, timezone, enabled,
      ...(reschedule ? { nextRunAt: enabled ? nextCronRuns(cron, timezone)[0]! : null } : {}),
      ...(body.inputs !== undefined ? { metadata: { ...meta, inputs: body.inputs } } : {}),
    }).where(eq(agentSchedules.id, id)).returning();
    await this.audit.log(auth, 'schedule.update', { type: 'agent_schedule', id }, {
      fields: Object.keys(body).filter((k) => (body as Record<string, unknown>)[k] !== undefined), enabled,
    });
    return (await this.toDTOs([updated!]))[0]!;
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.load(auth, id);
    await getDb().delete(agentSchedules).where(eq(agentSchedules.id, id));
    await this.audit.log(auth, 'schedule.delete', { type: 'agent_schedule', id }, { name: row.name });
  }

  /** Start a run now (like POST /agents/runs); the regular schedule is unchanged. */
  @Post(':id/run-now')
  async runNow(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ runId: string }> {
    const row = await this.load(auth, id);
    if (row.userId !== auth.user.id) throw new BadRequestException('Only the schedule owner can run it');
    await this.assertRunnable(auth, row.context, row.workflowId);
    const started = await ai().startScheduledAgentRun(row, { now: new Date(), nextRunAt: row.nextRunAt, trigger: 'manual' });
    if (!started) throw new BadRequestException('This schedule cannot run: its owner can no longer run agents');
    await this.audit.log(auth, 'agent.plan', { type: 'agent_run', id: started.runId }, { scheduleId: id, trigger: 'manual' });
    return started;
  }
}
