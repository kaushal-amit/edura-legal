import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post,
  Query, Req, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, contractFindings, contracts, contractVersions, desc, eq, files, getDb, inArray, isNull, lte, obligations, playbooks,
} from '@edura/db';
import { channel, enqueueContract, publish } from '@edura/queue';
import {
  computeContractHistory, OBLIGATION_STATUSES, RunContractReviewSchema, UpdateContractFindingSchema, UpdateContractSchema,
  UpdateObligationSchema,
  type ContractDetailDTO, type ContractHistoryDTO, type ContractSummaryDTO, type ObligationDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { contentDisposition, slugify } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { UploadFiles, storeUploads } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService, toFindingDTO, type ContractRow } from './contracts.service.js';

const MAX_LIST = 500;
const ObligationsQuerySchema = z.object({
  status: z.enum(OBLIGATION_STATUSES).optional(),
  due_before: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  contractId: z.string().uuid().optional(),
});

/** Multipart text fields arrive as strings; treat '', 'null' and 'undefined' as absent. */
function field(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t !== 'null' && t !== 'undefined' ? t : undefined;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

@Controller()
export class ContractsController {
  private readonly logger = new Logger('Contracts');

  constructor(
    private readonly svc: ContractsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async reload(id: string, permission: Awaited<ReturnType<ContractsService['contract']>>['permission']): Promise<ContractDetailDTO> {
    const [c] = await getDb().select().from(contracts).where(eq(contracts.id, id));
    if (!c) throw new NotFoundException('Contract not found');
    return this.svc.detail(c, permission);
  }

  /** Resolve project / matter targets for a new contract (matter's project is used when no project is given). */
  private async targets(auth: AuthContext, projectId?: string, matterId?: string): Promise<{ projectId: string | null; matterId: string | null }> {
    let project = projectId ?? null;
    if (project) await this.access.project(auth, project, 'edit');
    let matter: string | null = null;
    if (matterId) {
      const m = await this.svc.assertMatter(auth, matterId, 'edit');
      matter = m.id;
      if (!project && m.projectId) {
        const ok = await this.access.project(auth, m.projectId, 'edit').then(() => true).catch(() => false);
        if (ok) project = m.projectId;
      }
    }
    return { projectId: project, matterId: matter };
  }

  /** Title, counterparty, type and playbook suggestion from the uploaded bytes (fast tier). Never throws. */
  private async detect(auth: AuthContext, f: Express.Multer.File, fileName: string, ext: string) {
    const fallback = { title: fileName.replace(/\.[a-z0-9]+$/i, ''), counterparty: '', contractType: '', playbookId: null as string | null, detectedBy: 'filename' as const };
    try {
      const parsed = await withTimeout(retrieval().parseDocument(f.buffer, ext), 20_000);
      if (!parsed.text.trim()) return fallback;
      const rows = await getDb().select().from(playbooks).where(eq(playbooks.workspaceId, auth.workspace.id));
      const visible = rows.filter((p) => this.svc.canSeePlaybook(auth, p));
      return await withTimeout(ai().detectContractIntake({
        workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers,
        fileName, text: parsed.text,
        playbooks: visible.map((p) => ({ id: p.id, name: p.name, contractType: p.contractType, description: p.description })),
      }), 30_000);
    } catch (e) {
      this.logger.warn(`intake detection failed: ${(e as Error).message}`);
      return fallback;
    }
  }

  private async startReview(auth: AuthContext, contractId: string, opts: { findingIds?: string[]; playbookId?: string }): Promise<number> {
    let pending: number;
    try {
      pending = (await ai().prepareContractReview(contractId, opts)).pending;
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    await enqueueContract({ contractId, action: 'review', ...(opts.findingIds?.length ? { findingIds: opts.findingIds } : {}) });
    await publish(channel.contract(contractId), { type: 'contract.status', contractId, status: 'reviewing' }).catch(() => undefined);
    await this.audit.log(auth, 'contract.review', { type: 'contract', id: contractId }, { findings: pending, partial: !!opts.findingIds?.length });
    return pending;
  }

  // ───────────────────────── Contracts ─────────────────────────

  @Get('contracts')
  async list(
    @Auth() auth: AuthContext,
    @Query('status') status?: string, @Query('playbookId') playbookId?: string, @Query('matterId') matterId?: string,
    @Query('projectId') projectId?: string, @Query('q') q?: string,
  ): Promise<ContractSummaryDTO[]> {
    const conds = [eq(contracts.workspaceId, auth.workspace.id)];
    if (status) conds.push(eq(contracts.status, status as ContractRow['status']));
    if (playbookId) conds.push(eq(contracts.playbookId, assertUuid(playbookId, 'Playbook')));
    if (matterId) conds.push(eq(contracts.matterId, assertUuid(matterId, 'Matter')));
    if (projectId) conds.push(eq(contracts.projectId, assertUuid(projectId, 'Project')));
    let rows = await getDb().select().from(contracts).where(and(...conds)).orderBy(desc(contracts.updatedAt)).limit(MAX_LIST);
    if (q?.trim()) {
      const needle = q.trim().toLowerCase();
      rows = rows.filter((c) => `${c.title} ${c.counterparty} ${c.contractType}`.toLowerCase().includes(needle));
    }
    return this.svc.summaries(await this.svc.visibleContracts(auth, rows));
  }

  /** multipart: `files` (one contract) + optional playbookId, projectId, matterId, title, autoReview ('true'). */
  @Post('contracts')
  @UseInterceptors(UploadFiles())
  async create(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<ContractDetailDTO> {
    if (!uploaded?.length) throw new BadRequestException("Upload the contract file (multipart field 'files')");
    if (uploaded.length > 1) throw new BadRequestException('Upload one contract at a time');
    const t = await this.targets(auth, field(body.projectId), field(body.matterId));
    const explicitPlaybook = await this.svc.assertPlaybookUsable(auth, field(body.playbookId));
    const [file] = await storeUploads(auth, uploaded, { projectId: t.projectId });
    const detected = await this.detect(auth, uploaded[0]!, file!.name, file!.ext);
    const playbookId = explicitPlaybook ?? detected.playbookId;
    const db = getDb();
    const [c] = await db.insert(contracts).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, fileId: file!.id, projectId: t.projectId, matterId: t.matterId,
      playbookId, title: (field(body.title) ?? detected.title).slice(0, 300) || file!.name,
      counterparty: detected.counterparty, contractType: detected.contractType, status: 'intake',
      metadata: { suggestedPlaybookId: detected.playbookId, detectedBy: detected.detectedBy },
    }).returning();
    await db.insert(contractVersions).values({ contractId: c!.id, fileId: file!.id, versionNumber: 1, note: 'Initial upload', createdBy: auth.user.id });
    await this.audit.log(auth, 'contract.create', { type: 'contract', id: c!.id }, {
      fileId: file!.id, name: file!.name, playbookId, projectId: t.projectId, matterId: t.matterId,
    });
    if (field(body.autoReview) === 'true' && playbookId) await this.startReview(auth, c!.id, {});
    return this.reload(c!.id, 'owner');
  }

  @Get('contracts/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ContractDetailDTO> {
    const { contract, permission } = await this.svc.contract(auth, id, 'view');
    return this.svc.detail(contract, permission);
  }

  @Patch('contracts/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateContractSchema) body: z.infer<typeof UpdateContractSchema>): Promise<ContractDetailDTO> {
    const { contract, permission } = await this.svc.contract(auth, id, 'edit');
    const patch: Partial<ContractRow> = { updatedAt: new Date() };
    if (body.title !== undefined) patch.title = body.title;
    if (body.counterparty !== undefined) patch.counterparty = body.counterparty;
    if (body.contractType !== undefined) patch.contractType = body.contractType;
    if (body.status !== undefined) patch.status = body.status;
    if (body.playbookId !== undefined) patch.playbookId = await this.svc.assertPlaybookUsable(auth, body.playbookId);
    if (body.projectId !== undefined) {
      if (body.projectId) await this.access.project(auth, body.projectId, 'edit');
      patch.projectId = body.projectId;
    }
    if (body.matterId !== undefined) patch.matterId = body.matterId ? (await this.svc.assertMatter(auth, body.matterId, 'edit')).id : null;
    await getDb().update(contracts).set(patch).where(eq(contracts.id, contract.id));
    await this.audit.log(auth, 'contract.review', { type: 'contract', id }, { update: Object.keys(body) });
    return this.reload(id, permission);
  }

  @Delete('contracts/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { contract } = await this.svc.contract(auth, id, 'owner');
    const db = getDb();
    const versionFiles = await db.select({ id: files.id }).from(contractVersions)
      .innerJoin(files, eq(files.id, contractVersions.fileId))
      .where(and(eq(contractVersions.contractId, id), isNull(files.projectId), isNull(files.threadId)));
    await db.delete(contracts).where(eq(contracts.id, id));
    // Loose contract uploads belong to the contract; files in a project stay in the Vault.
    for (const f of versionFiles) await retrieval().deleteFile(f.id).catch((e: Error) => this.logger.warn(`delete file ${f.id}: ${e.message}`));
    await this.audit.log(auth, 'contract.delete', { type: 'contract', id }, { title: contract.title, filesDeleted: versionFiles.length });
  }

  @Post('contracts/:id/review')
  @HttpCode(202)
  async review(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(RunContractReviewSchema) body: z.infer<typeof RunContractReviewSchema>): Promise<{ pending: number }> {
    await this.svc.contract(auth, id, 'edit');
    const playbookId = body.playbookId ? (await this.svc.assertPlaybookUsable(auth, body.playbookId))! : undefined;
    return { pending: await this.startReview(auth, id, { findingIds: body.findingIds, playbookId }) };
  }

  @Get('contracts/:id/stream')
  async stream(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.svc.contract(auth, id, 'view');
    await this.sse.relay(req, res, channel.contract(id));
  }

  @Patch('contracts/:id/findings/:fid')
  async updateFinding(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('fid') fid: string,
    @ZBody(UpdateContractFindingSchema) body: z.infer<typeof UpdateContractFindingSchema>,
  ) {
    await this.svc.contract(auth, id, 'edit');
    assertUuid(fid, 'Finding');
    const db = getDb();
    const [f] = await db.select().from(contractFindings).where(and(eq(contractFindings.id, fid), eq(contractFindings.contractId, id))).limit(1);
    if (!f) throw new NotFoundException('Finding not found');
    if (!['done', 'accepted', 'rejected'].includes(f.status)) throw new BadRequestException('This finding has not been reviewed yet');
    const meta = { ...(f.metadata ?? {}) } as Record<string, unknown>;
    let redline = f.suggestedRedline;
    if (body.suggestedRedline !== undefined) {
      const edited = body.suggestedRedline.trim();
      if (edited !== (f.suggestedRedline ?? '').trim()) {
        if (typeof meta.originalRedline !== 'string' && f.suggestedRedline) meta.originalRedline = f.suggestedRedline;
        redline = edited || null;
      }
    }
    // Editing the redline means accepting it with the edited text.
    const status = body.suggestedRedline !== undefined && body.status !== 'rejected' ? 'accepted' : body.status;
    if (status === 'accepted' && !redline?.trim()) throw new BadRequestException('There is no redline to accept for this finding');
    const [saved] = await db.update(contractFindings).set({
      status, suggestedRedline: redline, editedBy: auth.user.id, metadata: meta, updatedAt: new Date(),
    }).where(eq(contractFindings.id, fid)).returning();
    await db.update(contracts).set({ updatedAt: new Date() }).where(eq(contracts.id, id));
    const dto = toFindingDTO(saved!);
    await publish(channel.contract(id), { type: 'contract.finding', contractId: id, finding: dto }).catch(() => undefined);
    await this.audit.log(auth, 'contract.finding_update', { type: 'contract', id }, {
      findingId: fid, rule: f.ruleTitle, status, edited: body.suggestedRedline !== undefined,
    });
    return dto;
  }

  /** Upload a new version (e.g. counterparty markup): version n+1, then re-run the review on it. */
  @Post('contracts/:id/versions')
  @UseInterceptors(UploadFiles())
  async newVersion(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Body() body: Record<string, unknown>,
  ): Promise<ContractDetailDTO> {
    const { contract, permission } = await this.svc.contract(auth, id, 'edit');
    if (!uploaded?.length) throw new BadRequestException("Upload the new version (multipart field 'files')");
    if (uploaded.length > 1) throw new BadRequestException('Upload one version at a time');
    let projectId = contract.projectId;
    if (projectId) {
      const ok = await this.access.project(auth, projectId, 'edit').then(() => true).catch(() => false);
      if (!ok) projectId = null;
    }
    const [file] = await storeUploads(auth, uploaded, { projectId });
    const db = getDb();
    const [last] = await db.select({ n: contractVersions.versionNumber }).from(contractVersions)
      .where(eq(contractVersions.contractId, id)).orderBy(desc(contractVersions.versionNumber)).limit(1);
    const versionNumber = (last?.n ?? 0) + 1;
    try {
      await db.insert(contractVersions).values({
        contractId: id, fileId: file!.id, versionNumber, note: (field(body.note) ?? '').slice(0, 2000), createdBy: auth.user.id,
      });
    } catch {
      throw new BadRequestException('Another version was uploaded at the same time; please retry');
    }
    await db.update(contracts).set({ fileId: file!.id, updatedAt: new Date() }).where(eq(contracts.id, id));
    await this.audit.log(auth, 'contract.version', { type: 'contract', id }, { versionNumber, fileId: file!.id, name: file!.name });
    if (contract.playbookId && field(body.review) !== 'false') await this.startReview(auth, id, {});
    return this.reload(id, permission);
  }

  @Get('contracts/:id/history')
  async history(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ContractHistoryDTO> {
    await this.svc.contract(auth, id, 'view');
    const [versions, findings] = await Promise.all([this.svc.versions(id), this.svc.allFindings(id)]);
    return computeContractHistory(versions, findings);
  }

  @Post('contracts/:id/obligations')
  @HttpCode(202)
  async extractObligations(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    await this.svc.contract(auth, id, 'edit');
    await enqueueContract({ contractId: id, action: 'obligations' });
    await this.audit.log(auth, 'contract.review', { type: 'contract', id }, { obligations: true });
    return { queued: true };
  }

  @Get('contracts/:id/obligations')
  async contractObligations(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ObligationDTO[]> {
    const { contract } = await this.svc.contract(auth, id, 'view');
    const rows = await getDb().select().from(obligations).where(eq(obligations.contractId, id));
    return rows.map((o) => this.obligationDTO(o, contract.title)).sort(byDue);
  }

  /** Redlined .docx with real Word tracked changes for the accepted findings of the current version. */
  @Get('contracts/:id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response, @Query('format') format?: string): Promise<void> {
    const { contract } = await this.svc.contract(auth, id, 'view');
    if ((format ?? 'docx').toLowerCase() !== 'docx') throw new BadRequestException("format must be 'docx'");
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    const version = await ai().latestContractVersion(id);
    const fileId = version?.fileId ?? contract.fileId;
    const ft = await retrieval().getFileText(fileId);
    if (!ft?.text) throw new BadRequestException('The contract text is not available yet (the file is still being processed)');
    const accepted = await getDb().select().from(contractFindings).where(and(
      eq(contractFindings.contractId, id), eq(contractFindings.status, 'accepted'),
      ...(version ? [eq(contractFindings.versionId, version.id)] : []),
    ));
    const changes = accepted.filter((f) => f.suggestedRedline?.trim()).map((f) => ({
      original: f.clauseText, replacement: f.suggestedRedline!, label: f.ruleTitle,
    }));
    // A .docx original keeps its formatting: the tracked changes are applied inside the original package.
    // Anything else (PDF, plain text) or a docx we cannot read/patch falls back to a rebuild from the text.
    let out: Awaited<ReturnType<ReturnType<typeof ai>['buildContractRedlineDocx']>> | null = null;
    let source: 'original' | 'text' = 'text';
    const [file] = await getDb().select({ name: files.name, mimeType: files.mimeType, ext: files.ext }).from(files).where(eq(files.id, fileId)).limit(1);
    const isDocx = !!file && (file.ext?.toLowerCase().replace(/^\./, '') === 'docx' || /\.docx$/i.test(file.name)
      || file.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    if (isDocx) {
      try {
        const original = await retrieval().readFileContent(fileId);
        out = await ai().applyContractRedlineToDocx({ original: original.buffer, changes, author: 'Edura' });
        source = 'original';
      } catch (e) {
        this.logger.warn(`Redline in the original .docx failed for contract ${id}; rebuilding from text: ${(e as Error).message}`);
      }
    }
    out ??= await ai().buildContractRedlineDocx({ title: contract.title, text: ft.text, changes, author: 'Edura' });
    await this.audit.log(auth, 'contract.export', { type: 'contract', id }, {
      format: 'docx', versionNumber: version?.versionNumber ?? 1, applied: out.applied, unmatched: out.unmatched, source,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(contract.title, 'contract')}-redline-v${version?.versionNumber ?? 1}.docx`));
    res.setHeader('Content-Length', String(out.buffer.length));
    res.setHeader('X-Edura-Redline-Applied', String(out.applied));
    res.setHeader('X-Edura-Redline-Unmatched', String(out.unmatched.length));
    res.setHeader('X-Edura-Redline-Source', source);
    res.setHeader('Access-Control-Expose-Headers', 'X-Edura-Redline-Applied, X-Edura-Redline-Unmatched, X-Edura-Redline-Source, Content-Disposition');
    res.end(out.buffer);
  }

  // ───────────────────────── Obligations register ─────────────────────────

  private obligationDTO(o: typeof obligations.$inferSelect, contractTitle: string): ObligationDTO {
    return {
      id: o.id, contractId: o.contractId, contractTitle, party: o.party, description: o.description, category: o.category,
      dueDate: o.dueDate, timing: o.timing, status: o.status, citations: o.citations ?? [], createdAt: o.createdAt.toISOString(),
    };
  }

  @Get('obligations')
  async register(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<ObligationDTO[]> {
    const parsed = ObligationsQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException('Invalid filters: status=open|done|waived, due_before=YYYY-MM-DD');
    const q = parsed.data;
    const db = getDb();
    const conds = [eq(obligations.workspaceId, auth.workspace.id)];
    if (q.status) conds.push(eq(obligations.status, q.status));
    if (q.due_before) conds.push(lte(obligations.dueDate, q.due_before));
    if (q.contractId) conds.push(eq(obligations.contractId, q.contractId));
    const rows = await db.select().from(obligations).where(and(...conds)).limit(5000);
    if (!rows.length) return [];
    const cs = await db.select().from(contracts).where(inArray(contracts.id, [...new Set(rows.map((r) => r.contractId))]));
    const visible = new Map((await this.svc.visibleContracts(auth, cs)).map((v) => [v.contract.id, v.contract.title]));
    return rows.filter((o) => visible.has(o.contractId)).map((o) => this.obligationDTO(o, visible.get(o.contractId)!)).sort(byDue);
  }

  @Patch('obligations/:id')
  async updateObligation(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateObligationSchema) body: z.infer<typeof UpdateObligationSchema>): Promise<ObligationDTO> {
    assertUuid(id, 'Obligation');
    const db = getDb();
    const [o] = await db.select().from(obligations).where(and(eq(obligations.id, id), eq(obligations.workspaceId, auth.workspace.id))).limit(1);
    if (!o) throw new NotFoundException('Obligation not found');
    const { contract } = await this.svc.contract(auth, o.contractId, 'edit').catch((e) => {
      if (e instanceof NotFoundException) throw new NotFoundException('Obligation not found');
      throw e;
    });
    const [saved] = await db.update(obligations).set({ status: body.status }).where(eq(obligations.id, id)).returning();
    await this.audit.log(auth, 'contract.finding_update', { type: 'contract', id: o.contractId }, { obligationId: id, status: body.status });
    return this.obligationDTO(saved!, contract.title);
  }
}

function byDue(a: ObligationDTO, b: ObligationDTO): number {
  if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
  if (a.dueDate) return -1;
  if (b.dueDate) return 1;
  return a.createdAt.localeCompare(b.createdAt);
}
