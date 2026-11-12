import { BadRequestException, Controller, Get, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, citeChecks, desc, eq, getDb, messages, researchRuns, sql } from '@edura/db';
import { channel } from '@edura/queue';
import {
  CITATOR_AI_NOTE, CITATOR_DEFAULT_CITING_CAP, CITATOR_MAX_CASES, CITATOR_TOKEN_NOTE, CITE_CHECK_SOURCE_KINDS, CreateCiteCheckSchema,
  type CitatorConfigDTO, type CiteCheckDTO, type CiteCheckSummaryDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { sources } from '../common/lazy.js';
import { SseService } from '../common/sse.service.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { CitatorService, toCiteCheckDTO, toCiteCheckSummary } from './citator.service.js';

const MAX_LIST = 200;

@Controller('citator')
export class CitatorController {
  constructor(
    private readonly svc: CitatorService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  @Get('config')
  config(): CitatorConfigDTO {
    return {
      courtListenerConfigured: sources().getSource('courtlistener').configured(),
      citingCap: CITATOR_DEFAULT_CITING_CAP, maxCases: CITATOR_MAX_CASES, tokenNote: CITATOR_TOKEN_NOTE, aiNote: CITATOR_AI_NOTE,
    };
  }

  @Get('checks')
  async list(@Auth() auth: AuthContext, @Query('sourceKind') sourceKind?: string, @Query('sourceId') sourceId?: string): Promise<CiteCheckSummaryDTO[]> {
    const conds = [eq(citeChecks.workspaceId, auth.workspace.id), eq(citeChecks.userId, auth.user.id)];
    if (sourceKind) {
      if (!(CITE_CHECK_SOURCE_KINDS as readonly string[]).includes(sourceKind)) throw new BadRequestException('Unknown sourceKind');
      conds.push(eq(citeChecks.sourceKind, sourceKind as (typeof CITE_CHECK_SOURCE_KINDS)[number]));
    }
    if (sourceId) conds.push(eq(citeChecks.sourceId, assertUuid(sourceId, 'Source')));
    const rows = await getDb().select().from(citeChecks).where(and(...conds)).orderBy(desc(citeChecks.createdAt)).limit(MAX_LIST);
    return rows.map(toCiteCheckSummary);
  }

  /** Start a cite check on pasted text, a Vault file, an Assist message or a research report. Read-only for the source, so viewers may run it. */
  @Post('checks')
  @AllowViewer()
  async create(@Auth() auth: AuthContext, @ZBody(CreateCiteCheckSchema) body: z.infer<typeof CreateCiteCheckSchema>): Promise<CiteCheckDTO> {
    const db = getDb();
    let title = body.title?.trim() ?? '';
    const metadata: Record<string, unknown> = { citingCap: CITATOR_DEFAULT_CITING_CAP };
    if (body.sourceKind === 'text') {
      const text = body.text!.trim();
      metadata.text = text;
      title ||= text.replace(/\s+/g, ' ').slice(0, 80);
    } else if (body.sourceKind === 'file') {
      const { file } = await this.access.file(auth, body.sourceId!, 'view');
      if (file.status !== 'ready') throw new BadRequestException(`${file.name} is not ready yet (status: ${file.status})`);
      title ||= file.name;
    } else if (body.sourceKind === 'message') {
      const [m] = await db.select({ id: messages.id, threadId: messages.threadId, role: messages.role, draftTitle: messages.draftTitle }).from(messages)
        .where(eq(messages.id, body.sourceId!)).limit(1);
      if (!m) throw new NotFoundException('Message not found');
      await this.access.thread(auth, m.threadId, 'view'); // workspace-scoped: 404 for other workspaces
      title ||= m.draftTitle ?? (m.role === 'assistant' ? 'Assist answer' : 'Assist message');
    } else {
      const [r] = await db.select().from(researchRuns)
        .where(and(eq(researchRuns.id, body.sourceId!), eq(researchRuns.workspaceId, auth.workspace.id), eq(researchRuns.userId, auth.user.id))).limit(1);
      if (!r) throw new NotFoundException('Research run not found');
      if (!r.report) throw new BadRequestException('The research report is not ready yet');
      title ||= `Report: ${String((r.metadata as Record<string, unknown>)?.title || r.question).slice(0, 120)}`;
    }
    const [row] = await db.insert(citeChecks).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, sourceKind: body.sourceKind, sourceId: body.sourceKind === 'text' ? null : body.sourceId!,
      title: title.slice(0, 200), status: 'queued', metadata,
    }).returning();
    if (body.sourceKind === 'research') {
      await db.update(researchRuns).set({ metadata: sql`${researchRuns.metadata} || ${JSON.stringify({ citeCheckId: row!.id })}::jsonb` })
        .where(eq(researchRuns.id, body.sourceId!));
    }
    await this.svc.dispatch({ checkId: row!.id });
    await this.audit.log(auth, 'citecheck.run', { type: 'cite_check', id: row!.id }, {
      sourceKind: body.sourceKind, sourceId: body.sourceId ?? null, chars: body.text?.length ?? null,
    });
    return toCiteCheckDTO(row!);
  }

  @Get('checks/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<CiteCheckDTO> {
    return toCiteCheckDTO(await this.svc.check(auth, id));
  }

  @Get('checks/:id/events')
  async events(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.svc.check(auth, id);
    await this.sse.relay(req, res, channel.citecheck(id), { recheck: (a) => this.svc.check(a, id).then(() => true) });
  }
}
