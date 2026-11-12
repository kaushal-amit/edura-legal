// Phase 8 — M: public API completeness. Review-table rows, cells, run and export; custom-agent and workflow runs;
// playbook review; usage and query-history endpoints. Same pattern as the Phase 6 controllers: the key's AuthContext
// goes to the internal controllers in-process (access rules, walls, DLP and audit all apply), v1 only validates and maps.
import { BadRequestException, ForbiddenException, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z as z4 } from 'zod/v4';
import {
  V1ReviewWithPlaybook, V1RunCustomAgent, V1RunGrid, V1RunWorkflow,
  type V1AgentRunDTO, type V1CustomAgentDTO, type V1GridCellDTO, type V1GridDTO, type V1GridRowDTO, type V1PlaybookDTO, type V1QueryHistoryItemDTO,
  type V1UsageDTO, type V1WorkflowDTO,
} from '@edura/shared';
import { and, desc, eq, getDb, lt, messages, sql, threads, usageEvents, gte } from '@edura/db';
import { usageCostSql } from '@edura/ai';
import { Auth, type AuthContext } from '../common/types.js';
import { CostService } from '../p8-m/cost.service.js';
import { Scope, type ApiKeyRequest } from './api-key.guard.js';
import { keySensitiveExports } from './keys.js';
import { roleHasSensitiveExports } from '../preview-p11/p11.service.js';
import { Internal, list, V1Controller } from './v1.common.js';
import { v1AgentRun, v1Grid } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

const EMPTY = { sources: [], projectIds: [], fileIds: [] };
const num = (v: string | undefined, def: number, min: number, max: number): number => {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException('Expected a number');
  return Math.min(max, Math.max(min, Math.floor(n)));
};

@V1Controller('')
export class V1GridsP8Controller {
  constructor(private readonly internal: Internal) {}

  @Get('grids/:id/rows')
  @Scope('grids')
  async rows(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ data: V1GridRowDTO[] }> {
    return list(v1Grid(await this.internal.grids.get(auth, id)).rows);
  }

  @Get('grids/:id/cells')
  @Scope('grids')
  async cells(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @Query('rowId') rowId?: string, @Query('columnId') columnId?: string, @Query('status') status?: string,
  ): Promise<{ data: V1GridCellDTO[] }> {
    const cells = v1Grid(await this.internal.grids.get(auth, id)).cells;
    return list(cells.filter((c) => (!rowId || c.rowId === rowId) && (!columnId || c.columnId === columnId) && (!status || c.status === status)));
  }

  @Post('grids/:id/run')
  @HttpCode(202)
  @Scope('grids')
  async run(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1RunGrid) body: z4.infer<typeof V1RunGrid>): Promise<V1GridDTO> {
    await this.internal.grids.run(auth, id, { cellIds: body.cellIds });
    return v1Grid(await this.internal.grids.get(auth, id));
  }

  /** Streams the file straight from the internal export (it sets the content type and disposition itself). */
  @Get('grids/:id/export')
  @Scope('grids')
  async export(
    @Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response,
    @Query('format') format?: string, @Query('snippets') snippets?: string,
  ): Promise<void> {
    await this.internal.grids.export(auth, id, res, format, snippets);
  }
}

@V1Controller('')
export class V1RunsP8Controller {
  constructor(private readonly internal: Internal) {}

  private async run(auth: AuthContext, id: string): Promise<V1AgentRunDTO> {
    return v1AgentRun(await this.internal.agents.get(auth, id));
  }

  @Get('agents/custom')
  @Scope('agents')
  async customAgents(@Auth() auth: AuthContext): Promise<{ data: V1CustomAgentDTO[] }> {
    const rows = await this.internal.customAgents.list(auth, 'runnable', undefined);
    return list(rows.filter((a) => !a.archived).map((a) => ({
      id: a.id, name: a.name, handle: a.handle, description: a.description, version: a.version,
      inputs: a.inputs.map((f) => ({ key: f.key, label: f.label, required: f.required })), updatedAt: a.updatedAt,
    })));
  }

  @Post('agents/custom/:id/runs')
  @HttpCode(201)
  @Scope('agents')
  async runCustom(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1RunCustomAgent) body: z4.infer<typeof V1RunCustomAgent>): Promise<V1AgentRunDTO> {
    const { runId } = await this.internal.customAgents.run(auth, id, { task: body.task, inputs: body.inputs, context: body.context ?? EMPTY, test: false });
    return this.run(auth, runId);
  }

  @Get('workflows')
  @Scope('agents')
  async workflows(@Auth() auth: AuthContext): Promise<{ data: V1WorkflowDTO[] }> {
    const rows = await this.internal.workflows.list(auth);
    return list(rows.map((w) => ({ id: w.id, name: w.name, description: w.description, category: w.category, version: w.version, updatedAt: w.updatedAt })));
  }

  @Post('workflows/:id/runs')
  @HttpCode(201)
  @Scope('agents')
  async runWorkflow(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1RunWorkflow) body: z4.infer<typeof V1RunWorkflow>): Promise<V1AgentRunDTO> {
    const { runId } = await this.internal.workflows.run(auth, id, { inputs: body.inputs, fileIds: body.fileIds, projectId: body.projectId });
    return this.run(auth, runId);
  }

  @Get('playbooks')
  @Scope('contracts')
  async playbooks(@Auth() auth: AuthContext): Promise<{ data: V1PlaybookDTO[] }> {
    const rows = await this.internal.playbooks.list(auth);
    return list(rows.map((p) => ({ id: p.id, name: p.name, description: p.description, contractType: p.contractType, partySide: p.partySide, ruleCount: p.ruleCount })));
  }

  @Post('playbooks/:id/review')
  @HttpCode(202)
  @Scope('contracts')
  async playbookReview(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1ReviewWithPlaybook) body: z4.infer<typeof V1ReviewWithPlaybook>): Promise<{ pending: number }> {
    return this.internal.contracts.review(auth, body.contractId, { playbookId: id });
  }
}

@V1Controller('')
export class V1UsageController {
  constructor(private readonly cost: CostService) {}

  @Get('usage')
  @Scope('usage:read')
  async usage(@Auth() auth: AuthContext, @Req() req: ApiKeyRequest, @Query('days') daysRaw?: string): Promise<V1UsageDTO> {
    if (auth.role !== 'owner' && auth.role !== 'admin') throw new ForbiddenException('Usage reports need a key created by a workspace owner or admin');
    // Phase 11: workspace usage with matter names is a sensitive export (role capability + per-key grant), like the audit API.
    if (!(await roleHasSensitiveExports(auth.workspace.id, auth.role))) throw new ForbiddenException("The key owner's role does not hold the sensitive-exports capability");
    if (!req.apiKey || !keySensitiveExports(req.apiKey)) throw new ForbiddenException('This API key does not have the sensitive-exports capability (grant it in Settings → API keys)');
    const days = num(daysRaw, 30, 1, 365);
    const since = new Date(Date.now() - days * 86_400_000);
    const db = getDb();
    const cost = usageCostSql();
    const scope = and(eq(usageEvents.workspaceId, auth.workspace.id), gte(usageEvents.createdAt, since));
    const day = sql<string>`to_char((${usageEvents.createdAt} at time zone 'UTC')::date, 'YYYY-MM-DD')`;
    const [[t], byFeature, byDay, matterReport] = await Promise.all([
      db.select({
        calls: sql<number>`count(*)::int`, inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)::float8`,
        outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)::float8`, cost, activeUsers: sql<number>`count(distinct ${usageEvents.userId})::int`,
      }).from(usageEvents).where(scope),
      db.select({ feature: usageEvents.feature, calls: sql<number>`count(*)::int`, cost }).from(usageEvents).where(scope).groupBy(usageEvents.feature).orderBy(desc(cost)),
      db.select({ day, calls: sql<number>`count(*)::int`, cost }).from(usageEvents).where(scope).groupBy(day).orderBy(day),
      this.cost.byMatter(auth.workspace.id, days),
    ]);
    return {
      days,
      totals: { calls: Number(t?.calls ?? 0), inputTokens: Number(t?.inputTokens ?? 0), outputTokens: Number(t?.outputTokens ?? 0), costUsd: Number(t?.cost ?? 0), activeUsers: Number(t?.activeUsers ?? 0) },
      byFeature: byFeature.map((r) => ({ feature: r.feature, calls: Number(r.calls), costUsd: Number(r.cost) })),
      byDay: byDay.map((r) => ({ day: r.day, calls: Number(r.calls), costUsd: Number(r.cost) })),
      byMatter: matterReport.rows.map((r) => ({ matterId: r.matterId, clientMatterId: r.clientMatterId, label: r.label, calls: r.calls, costUsd: r.costUsd })),
    };
  }

  /** The key owner's own Assist questions (never other people's), newest first. */
  @Get('query-history')
  @Scope('history:read')
  async history(@Auth() auth: AuthContext, @Query('limit') limitRaw?: string, @Query('before') before?: string): Promise<{ data: V1QueryHistoryItemDTO[] }> {
    const limit = num(limitRaw, 50, 1, 100);
    let beforeDate: Date | null = null;
    if (before) {
      beforeDate = new Date(before);
      if (Number.isNaN(beforeDate.getTime())) throw new BadRequestException('before must be an ISO time');
    }
    const rows = await getDb().select({ id: messages.id, threadId: messages.threadId, title: threads.title, content: messages.content, createdAt: messages.createdAt })
      .from(messages).innerJoin(threads, eq(threads.id, messages.threadId))
      .where(and(
        eq(threads.workspaceId, auth.workspace.id), eq(threads.ownerId, auth.user.id), eq(messages.role, 'user'),
        ...(beforeDate ? [lt(messages.createdAt, beforeDate)] : []),
      ))
      .orderBy(desc(messages.createdAt)).limit(limit);
    return list(rows.map((r) => ({ messageId: r.id, threadId: r.threadId, threadTitle: r.title, query: r.content.slice(0, 20_000), createdAt: r.createdAt.toISOString() })));
  }
}
