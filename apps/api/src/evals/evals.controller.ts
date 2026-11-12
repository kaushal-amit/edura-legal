import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { channel, enqueueEval } from '@edura/queue';
import {
  EvalDashboardQuerySchema, EvalEstimateQuerySchema, EvalRunsQuerySchema, EvalStartSchema,
  type EvalDashboardDTO, type EvalEstimateDTO, type EvalRunDetailDTO, type EvalRunDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { SseService } from '../common/sse.service.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';

/** Quality & evals: admin-only. Runs cost real money, so starting one needs the estimate the user confirmed. */
@Controller('evals')
@Roles('owner', 'admin')
export class EvalsController {
  constructor(private readonly audit: AuditService, private readonly sse: SseService) {}

  @Get('sets')
  async sets(@Auth() auth: AuthContext) {
    return ai().listEvalSetsView(auth.workspace.id);
  }

  @Get('sets/:setId/estimate')
  async estimate(
    @Auth() auth: AuthContext, @Param('setId') setId: string, @ZQuery(EvalEstimateQuerySchema) q: z.infer<typeof EvalEstimateQuerySchema>,
  ): Promise<EvalEstimateDTO> {
    const est = await ai().estimateEvalRun({ workspaceId: auth.workspace.id, setId: assertUuid(setId, 'Eval set'), mode: q.mode });
    if (!est) throw new NotFoundException('Eval set not found');
    return est;
  }

  @Post('runs')
  @HttpCode(201)
  async start(@Auth() auth: AuthContext, @ZBody(EvalStartSchema) body: z.infer<typeof EvalStartSchema>): Promise<EvalRunDetailDTO> {
    const res = await ai().startEvalRun({
      workspaceId: auth.workspace.id, userId: auth.user.id, setId: body.setId, mode: body.mode, confirmEstimateUsd: body.confirmEstimateUsd,
    });
    if (res.kind === 'not_found') throw new NotFoundException('Eval set not found');
    if (res.kind === 'estimate_changed') {
      throw new ConflictException({
        message: 'The estimate changed since you confirmed it. Review the new estimate and confirm again.',
        details: { estimateUsd: res.estimateUsd },
      });
    }
    if (res.kind === 'busy') throw new ConflictException({ message: 'A run of this set is already in progress.' });
    await enqueueEval({ action: 'run', runId: res.runId });
    await this.audit.log(auth, 'eval.run', { type: 'eval_run', id: res.runId }, { setId: body.setId, mode: body.mode, estimateUsd: res.estimateUsd });
    const detail = await ai().getEvalRunDetail(auth.workspace.id, res.runId);
    if (!detail) throw new NotFoundException('Run not found');
    return detail;
  }

  @Get('runs')
  async runs(@Auth() auth: AuthContext, @ZQuery(EvalRunsQuerySchema) q: z.infer<typeof EvalRunsQuerySchema>): Promise<EvalRunDTO[]> {
    return ai().listEvalRuns(auth.workspace.id, { setId: q.setId ? assertUuid(q.setId, 'Eval set') : undefined, limit: q.limit });
  }

  @Get('runs/:id')
  async run(@Auth() auth: AuthContext, @Param('id') id: string): Promise<EvalRunDetailDTO> {
    const detail = await ai().getEvalRunDetail(auth.workspace.id, assertUuid(id, 'Run'));
    if (!detail) throw new NotFoundException('Run not found');
    return detail;
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  async cancel(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ ok: true }> {
    const runId = assertUuid(id, 'Run');
    const res = await ai().cancelEvalRun(auth.workspace.id, runId);
    if (res === 'not_found') throw new NotFoundException('Run not found');
    if (res === 'finished') throw new BadRequestException('This run has already finished');
    await this.audit.log(auth, 'eval.cancel', { type: 'eval_run', id: runId });
    return { ok: true };
  }

  @Get('runs/:id/events')
  async events(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const runId = assertUuid(id, 'Run');
    const detail = await ai().getEvalRunDetail(auth.workspace.id, runId);
    if (!detail) throw new NotFoundException('Run not found');
    await this.sse.relay(req, res, channel.evalRun(runId), { recheck: async (a) => !!(await ai().getEvalRunDetail(a.workspace.id, runId)) });
  }

  @Get('dashboard')
  async dashboard(@Auth() auth: AuthContext, @ZQuery(EvalDashboardQuerySchema) q: z.infer<typeof EvalDashboardQuerySchema>): Promise<EvalDashboardDTO> {
    return ai().evalDashboard(auth.workspace.id, q.days);
  }
}
