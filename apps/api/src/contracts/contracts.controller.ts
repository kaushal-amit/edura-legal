import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, Logger, NotFoundException, Param, Patch, Post,
  Query, Req, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, contractFindings, contracts, contractVersions, desc, eq, files, getDb, ilike, inArray, isNull, lte, obligations, or, playbooks,
} from '@edura/db';
import { channel, enqueueContract, publish } from '@edura/queue';
import {
  computeContractHistory, MarkExecutedSchema, REDLINE_NEEDS_DOCX_CODE, type RedlineNeedsDocxDetails, OBLIGATION_STATUSES, RunContractReviewSchema, UpdateContractFindingSchema, UpdateContractSchema,
  UpdateObligationSchema,
  type ContractDetailDTO, type ContractHistoryDTO, type ContractSummaryDTO, type ObligationDTO,
  REDLINE_EMPTY_CODE, REDLINE_INCLUDE, type RedlineEmptyDetails, type RedlineInclude, type RedlinePreviewDTO,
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
import { partyFromFields } from '../party-p14/party-fields.js'; // Phase 14 — P1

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

/** Originals whose text is the whole document, so a text-based .docx redline loses nothing. */
const TEXT_ORIGINALS = new Set(['txt', 'md', 'rtf', 'html', 'htm']);

/** Phase 14 — F1: body of POST contracts/from-file. */
const FromFileSchema = z.object({ fileId: z.string().uuid(), playbookId: z.string().uuid().optional(), autoReview: z.boolean().optional() });

/** Phase 14 — F1: `include` query value (accepted findings only by default). */
function parseInclude(v: string | undefined): RedlineInclude {
  const t = (v ?? 'accepted').toLowerCase();
  if (!(REDLINE_INCLUDE as readonly string[]).includes(t)) throw new BadRequestException("include must be 'accepted' or 'suggested'");
  return t as RedlineInclude;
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

  // ───────────────────────── Contracts ─────────────────────────

  @Get('contracts')
  async list(
    @Auth() auth: AuthContext,
    @Query('status') status?: string, @Query('playbookId') playbookId?: string, @Query('matterId') matterId?: string,
    @Query('projectId') projectId?: string, @Query('q') q?: string,
    @Query('limit') limitQ?: string, @Query('cursor') cursor?: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<ContractSummaryDTO[]> {
    const conds = [eq(contracts.workspaceId, auth.workspace.id)];
    if (status) conds.push(eq(contracts.status, status as ContractRow['status']));
    if (playbookId) conds.push(eq(contracts.playbookId, assertUuid(playbookId, 'Playbook')));
    if (matterId) conds.push(eq(contracts.matterId, assertUuid(matterId, 'Matter')));
    if (projectId) conds.push(eq(contracts.projectId, assertUuid(projectId, 'Project')));
    if (q?.trim()) {
      const like = `%${q.trim().replace(/[%_\\]/g, (ch) => '\\' + ch)}%`;
      conds.push(or(ilike(contracts.title, like), ilike(contracts.counterparty, like), ilike(contracts.contractType, like))!);
    }
    // Phase 11 — J (F11): visibility in SQL (the limit counts contracts the caller can see), batched permission
    // lookups instead of several queries per row, keyset paging (`cursor` = the previous `X-Next-Cursor`).
    const n = Number(limitQ);
    const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_LIST) : MAX_LIST;
    const { items, nextCursor } = await this.svc.visiblePage(auth, and(...conds), limit, cursor);
    if (nextCursor) res?.setHeader('X-Next-Cursor', nextCursor);
    return this.svc.summaries(items);
  }

  /** multipart: `files` (one contract) + optional playbookId, projectId, matterId, title, autoReview ('true'). */
  @Post('contracts')
  @UseInterceptors(UploadFiles(1)) // Phase 11 — S1 (F5): one file; a second part is refused while streaming
  async create(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<ContractDetailDTO> {
    if (!uploaded?.length) throw new BadRequestException("Upload the contract file (multipart field 'files')");
    if (uploaded.length > 1) throw new BadRequestException('Upload one contract at a time');
    
    const created = await this.svc.createFromUpload(auth, uploaded[0]!, {
      playbookId: field(body.playbookId), projectId: field(body.projectId), matterId: field(body.matterId),
      title: field(body.title), autoReview: field(body.autoReview) === 'true',
      party: partyFromFields(field(body.ourParty), field(body.ourRole), field(body.ourRoleOther)), // Phase 14 — P1
    });
    return this.reload(created.contractId, 'owner');
  }

  /**
   * Phase 14 — F1: "Run playbook" next step on a file already in Edura (a cited or just-uploaded document): opens the
   * contract review for it, reusing an existing review of the same file, and starts the review when a playbook fits.
   */
  @Post('contracts/from-file')
  async createFromFile(@Auth() auth: AuthContext, @ZBody(FromFileSchema) body: z.infer<typeof FromFileSchema>): Promise<ContractDetailDTO> {
    const { file } = await this.access.file(auth, body.fileId, 'view');
    const [existing] = await getDb().select().from(contracts)
      .where(and(eq(contracts.workspaceId, auth.workspace.id), eq(contracts.fileId, file.id), eq(contracts.ownerId, auth.user.id)))
      .orderBy(desc(contracts.createdAt)).limit(1);
    if (existing) return this.svc.detail(existing, 'owner');
    const created = await this.svc.createFromUpload(auth, { fileId: file.id }, {
      playbookId: body.playbookId, projectId: file.projectId ?? undefined, autoReview: body.autoReview ?? true, source: 'next_step',
    });
    return this.reload(created.contractId, 'owner');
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
    if (body.status === 'signed' && contract.status !== 'signed') {
      await this.svc.recordExecution(auth, contract, new Date());
    }
    return this.reload(id, permission);
  }

  /** Marks the contract executed (signed): its positions join the precedent bank. Same effect as PATCH status=signed. */
  @Post('contracts/:id/executed')
  @HttpCode(202)
  async markExecuted(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(MarkExecutedSchema) body: z.infer<typeof MarkExecutedSchema>): Promise<ContractDetailDTO> {
    const { contract, permission } = await this.svc.contract(auth, id, 'edit');
    let executedAt = new Date();
    if (body.executedAt) {
      const t = Date.parse(body.executedAt);
      if (Number.isNaN(t)) throw new BadRequestException('executedAt must be an ISO date');
      executedAt = new Date(t);
    }
    await getDb().update(contracts).set({ status: 'signed', updatedAt: new Date() }).where(eq(contracts.id, contract.id));
    await this.svc.recordExecution(auth, { ...contract, status: 'signed' }, executedAt);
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
    return { pending: (await this.svc.startReview(auth, id, { findingIds: body.findingIds, playbookId })).pending };
  }

  @Get('contracts/:id/stream')
  async stream(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.svc.contract(auth, id, 'view');
    await this.sse.relay(req, res, channel.contract(id), { recheck: (a) => this.svc.contract(a, id, 'view').then(() => true) });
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
    if (contract.playbookId && field(body.review) !== 'false') await this.svc.startReview(auth, id, {});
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

  /**
   * Phase 14 — F1: everything an export needs, worked out once for the preview and the download. A walkthrough
   * exported a redline with 0 tracked changes and no warning because no finding had been accepted; the preview
   * now shows the count first, and an empty export needs an explicit confirmation (`allowEmpty=1`).
   */
  private async prepareRedline(auth: AuthContext, id: string, include: RedlineInclude) {
    const { contract } = await this.svc.contract(auth, id, 'view');
    const version = await ai().latestContractVersion(id);
    const fileId = version?.fileId ?? contract.fileId;
    const ft = await retrieval().getFileText(fileId);
    if (!ft?.text) throw new BadRequestException('The contract text is not available yet (the file is still being processed)');
    const rows = await getDb().select().from(contractFindings).where(and(
      eq(contractFindings.contractId, id),
      ...(version ? [eq(contractFindings.versionId, version.id)] : []),
    ));
    const withRedline = rows.filter((f) => f.suggestedRedline?.trim());
    const accepted = withRedline.filter((f) => f.status === 'accepted');
    // Open suggestions: reviewed, carrying a redline, and neither accepted nor rejected yet.
    const open = withRedline.filter((f) => f.status === 'done' && f.label !== 'aligned');
    const chosen = include === 'suggested' ? [...accepted, ...open] : accepted;
    const changes = chosen.map((f) => ({ id: f.id, original: f.clauseText, replacement: f.suggestedRedline!, label: f.ruleTitle }));
    const [file] = await getDb().select({ name: files.name, mimeType: files.mimeType, ext: files.ext }).from(files).where(eq(files.id, fileId)).limit(1);
    const isDocx = !!file && (file.ext?.toLowerCase().replace(/^\./, '') === 'docx' || /\.docx$/i.test(file.name)
      || file.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    // Phase 8 — I (Q12): a redline is built from Word tracked changes. A PDF (or another layout format) cannot be
    // redlined in place, so the user must opt in to "convert to Word and redline": a text-based .docx made from the
    // extracted text (the original's layout, images and fonts are not kept). Plain-text originals convert losslessly.
    const origExt = (file?.ext ?? /\.([A-Za-z0-9]+)$/.exec(file?.name ?? '')?.[1] ?? '').toLowerCase().replace(/^\./, '');
    const needsConversion = !!file && !isDocx && !TEXT_ORIGINALS.has(origExt);
    return {
      contract, version, fileId, text: ft.text, changes, include, isDocx, needsConversion, origExt,
      acceptedCount: accepted.length, suggestedCount: open.length,
      rejectedCount: rows.filter((f) => f.status === 'rejected').length,
    };
  }

  /** Applies the changes inside the original .docx when there is one, otherwise rebuilds a .docx from the text. */
  private async buildRedline(p: Awaited<ReturnType<ContractsController['prepareRedline']>>) {
    let out: Awaited<ReturnType<ReturnType<typeof ai>['buildContractRedlineDocx']>> | null = null;
    let source: 'original' | 'text' = 'text';
    if (p.isDocx) {
      try {
        const original = await retrieval().readFileContent(p.fileId);
        out = await ai().applyContractRedlineToDocx({ original: original.buffer, changes: p.changes, author: 'Edura' });
        source = 'original';
      } catch (e) {
        this.logger.warn(`Redline in the original .docx failed for contract ${p.contract.id}; rebuilding from text: ${(e as Error).message}`);
      }
    }
    out ??= await ai().buildContractRedlineDocx({ title: p.contract.title, text: p.text, changes: p.changes, author: 'Edura' });
    const unplaced = (out.unplaced ?? []).map((u) => ({ findingId: u.id ?? null, ruleTitle: u.label, reason: u.reason }));
    return { out, source, unplaced };
  }

  /** Phase 14 — F1: what the redline export will contain (tracked changes, and edits that cannot be placed). */
  @Get('contracts/:id/export/preview')
  async exportPreview(@Auth() auth: AuthContext, @Param('id') id: string, @Query('include') include?: string): Promise<RedlinePreviewDTO> {
    const p = await this.prepareRedline(auth, id, parseInclude(include));
    const { out, unplaced } = await this.buildRedline(p);
    return {
      include: p.include, acceptedCount: p.acceptedCount, suggestedCount: p.suggestedCount, rejectedCount: p.rejectedCount,
      trackedChanges: out.applied, unplaced, needsConversion: p.needsConversion, originalFormat: p.origExt || null,
    };
  }

  /**
   * Redlined .docx with real Word tracked changes for the accepted findings of the current version
   * (`include=suggested` adds every open suggestion). An export with no tracked changes is refused with 409
   * `redline_empty` unless `allowEmpty=1` confirms that a clean copy is wanted.
   */
  @Get('contracts/:id/export')
  async export(
    @Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response, @Query('format') format?: string, @Query('convert') convert?: string,
    @Query('include') include?: string, @Query('allowEmpty') allowEmpty?: string,
  ): Promise<void> {
    if ((format ?? 'docx').toLowerCase() !== 'docx') throw new BadRequestException("format must be 'docx'");
    const p = await this.prepareRedline(auth, id, parseInclude(include));
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    const converting = ['docx', 'word', '1', 'true'].includes((convert ?? '').toLowerCase());
    if (p.needsConversion && !converting) {
      const details: RedlineNeedsDocxDetails = { code: REDLINE_NEEDS_DOCX_CODE, originalFormat: p.origExt || 'unknown' };
      throw new HttpException({
        details,
        message: `A redline needs Word. This contract is a .${p.origExt || 'non-Word'} file, which cannot hold tracked changes. Convert it to Word first: the redline is then made on a text copy (layout, images and fonts are not kept), or upload the .docx original instead.`,
      }, 409);
    }
    const { out, source, unplaced } = await this.buildRedline(p);
    if (!out.applied && !['1', 'true', 'yes'].includes((allowEmpty ?? '').toLowerCase())) {
      const details: RedlineEmptyDetails = { code: REDLINE_EMPTY_CODE, acceptedCount: p.acceptedCount, suggestedCount: p.suggestedCount, unplaced };
      throw new HttpException({
        details,
        message: p.acceptedCount
          ? `None of the ${p.acceptedCount} accepted edits could be placed in the document, so the redline would have no tracked changes.`
          : `No suggested redlines are accepted (${p.suggestedCount} open), so the redline would have no tracked changes. Accept edits, export the open suggestions, or confirm a clean copy.`,
      }, 409);
    }
    const versionNumber = p.version?.versionNumber ?? 1;
    if (p.needsConversion) await this.audit.log(auth, 'contract.convert_docx', { type: 'contract', id }, { from: p.origExt, versionNumber });
    await this.audit.log(auth, 'contract.export', { type: 'contract', id }, {
      format: 'docx', versionNumber, applied: out.applied, unmatched: out.unmatched, source, include: p.include,
      unplaced: unplaced.map((u) => ({ findingId: u.findingId, reason: u.reason })),
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(p.contract.title, 'contract')}-redline-v${versionNumber}.docx`));
    res.setHeader('Content-Length', String(out.buffer.length));
    res.setHeader('X-Edura-Redline-Applied', String(out.applied));
    res.setHeader('X-Edura-Redline-Unmatched', String(out.unmatched.length));
    res.setHeader('X-Edura-Redline-Source', source);
    res.setHeader('X-Edura-Redline-Include', p.include);
    if (p.needsConversion) res.setHeader('X-Edura-Redline-Converted-From', p.origExt);
    res.setHeader('Access-Control-Expose-Headers', 'X-Edura-Redline-Applied, X-Edura-Redline-Unmatched, X-Edura-Redline-Source, X-Edura-Redline-Include, X-Edura-Redline-Converted-From, Content-Disposition');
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
