import {
  BadRequestException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { and, asc, contractFindings, contracts, eq, files, getDb, inArray, playbookRules, playbooks } from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  AcceptAndRerunSchema, FindingFollowUpSchema, PutReviewParamsSchema, readFindingP7, readReviewMode, readReviewParams, ruleStructure,
  StartReviewP7Schema,
  type ContractReviewP7DTO, type ReviewMode, type ReviewParams, type RuleTarget,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, slugify } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { ContractsService, toFindingDTO, type ContractRow } from './contracts.service.js';

/**
 * Phase 7 — D: review parameters (D1), review modes and per-rule follow-ups (D3) and the review memo (D4).
 * The review itself runs through the same queue and orchestrator as before (per-rule results stream on the
 * contract channel); parameters and mode live in contracts.metadata, follow-up targets in the finding's metadata.
 */
@Controller('contracts/:id/p7')
export class ContractReviewP7Controller {
  constructor(
    private readonly svc: ContractsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  private async currentVersionId(contractId: string): Promise<string | null> {
    return (await ai().latestContractVersion(contractId))?.id ?? null;
  }

  /** Precedent files must be readable by the caller (and are stored as given, in order). */
  private async checkPrecedents(auth: AuthContext, ids: string[]): Promise<void> {
    for (const id of new Set(ids)) await this.access.file(auth, id, 'view');
  }

  private async saveParams(auth: AuthContext, c: ContractRow, params: ReviewParams | undefined, mode: ReviewMode | undefined): Promise<void> {
    if (params) await this.checkPrecedents(auth, params.precedentFileIds);
    const [fresh] = await getDb().select({ metadata: contracts.metadata }).from(contracts).where(eq(contracts.id, c.id));
    const meta = { ...((fresh?.metadata ?? c.metadata ?? {}) as Record<string, unknown>) };
    if (params) meta.reviewParams = params;
    if (mode) meta.reviewMode = mode;
    await getDb().update(contracts).set({ metadata: meta, updatedAt: new Date() }).where(eq(contracts.id, c.id));
    await this.audit.log(auth, 'contract.review_params', { type: 'contract', id: c.id }, {
      ...(params ? { strictness: params.strictness, paper: params.paper, round: params.round, precedents: params.precedentFileIds.length } : {}),
      ...(mode ? { mode } : {}),
    });
  }

  private async dto(contractId: string): Promise<ContractReviewP7DTO> {
    const db = getDb();
    const [c] = await db.select().from(contracts).where(eq(contracts.id, contractId));
    if (!c) throw new NotFoundException('Contract not found');
    const meta = (c.metadata ?? {}) as Record<string, unknown>;
    const params = readReviewParams(meta.reviewParams);
    const versionId = await this.currentVersionId(contractId);
    const findings = versionId
      ? await db.select({ id: contractFindings.id, metadata: contractFindings.metadata }).from(contractFindings)
        .where(and(eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, versionId)))
      : [];
    const rules = c.playbookId
      ? await db.select().from(playbookRules).where(eq(playbookRules.playbookId, c.playbookId)).orderBy(asc(playbookRules.ordinal))
      : [];
    const precedentFiles = params.precedentFileIds.length
      ? await db.select({ id: files.id, name: files.name }).from(files).where(inArray(files.id, params.precedentFileIds))
      : [];
    return {
      contractId, mode: readReviewMode(meta.reviewMode), params, configured: !!meta.reviewParams, precedentFiles,
      findings: Object.fromEntries(findings.map((f) => [f.id, readFindingP7(f.id, f.metadata)])),
      rules: Object.fromEntries(rules.map((r) => [r.id, { title: r.title, standardPosition: r.standardPosition, ...ruleStructure(r) }])),
    };
  }

  @Get()
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ContractReviewP7DTO> {
    await this.svc.contract(auth, id, 'view');
    return this.dto(id);
  }

  @Put()
  async put(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(PutReviewParamsSchema) body: z.infer<typeof PutReviewParamsSchema>): Promise<ContractReviewP7DTO> {
    const { contract } = await this.svc.contract(auth, id, 'edit');
    await this.saveParams(auth, contract, body.params, body.mode);
    return this.dto(id);
  }

  /** Saves parameters / mode, then starts a full review of every rule (results stream per rule). */
  @Post('review')
  @HttpCode(202)
  async review(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(StartReviewP7Schema) body: z.infer<typeof StartReviewP7Schema>): Promise<{ pending: number }> {
    const { contract } = await this.svc.contract(auth, id, 'edit');
    const playbookId = body.playbookId ? (await this.svc.assertPlaybookUsable(auth, body.playbookId))! : undefined;
    await this.saveParams(auth, contract, body.params, body.mode);
    return this.svc.startReview(auth, id, { playbookId });
  }

  /** Change the position a rule is assessed against (or add an instruction) and re-run only that rule. */
  @Post('findings/:fid/follow-up')
  @HttpCode(202)
  async followUp(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('fid') fid: string,
    @ZBody(FindingFollowUpSchema) body: z.infer<typeof FindingFollowUpSchema>,
  ): Promise<{ pending: number }> {
    await this.svc.contract(auth, id, 'edit');
    assertUuid(fid, 'Finding');
    const db = getDb();
    const versionId = await this.currentVersionId(id);
    const [f] = await db.select().from(contractFindings)
      .where(and(eq(contractFindings.id, fid), eq(contractFindings.contractId, id))).limit(1);
    if (!f || f.versionId !== versionId) throw new NotFoundException('Finding not found in the current version');
    if (f.status === 'pending' || f.status === 'running') throw new BadRequestException('This rule is being reviewed already');
    let target: RuleTarget;
    if (body.target === 'standard') target = { kind: 'standard', fallbackIndex: null, text: '' };
    else if (body.target === 'custom') target = { kind: 'custom', fallbackIndex: null, text: body.customPosition! };
    else {
      const [rule] = f.ruleId ? await db.select().from(playbookRules).where(eq(playbookRules.id, f.ruleId)) : [];
      if (!rule) throw new BadRequestException('The playbook rule for this finding was deleted');
      const fb = ruleStructure(rule).fallbacks[body.fallbackIndex!];
      if (!fb) throw new BadRequestException('That fallback does not exist on the rule');
      target = { kind: 'fallback', fallbackIndex: body.fallbackIndex!, text: fb.position };
    }
    const meta = { ...((f.metadata ?? {}) as Record<string, unknown>) };
    if (target.kind === 'standard' && !body.instruction) delete meta.p7Override;
    else meta.p7Override = { ...target, instruction: body.instruction ?? '' };
    await db.update(contractFindings).set({ metadata: meta }).where(eq(contractFindings.id, fid));
    const out = await this.svc.startReview(auth, id, { findingIds: [fid] });
    await this.audit.log(auth, 'contract.follow_up', { type: 'contract', id }, { findingId: fid, rule: f.ruleTitle, target: target.kind, instruction: !!body.instruction });
    return out;
  }

  /** Accept some suggested redlines, then re-run the remaining rules in the light of the agreed changes. */
  @Post('accept-rerun')
  @HttpCode(202)
  async acceptRerun(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AcceptAndRerunSchema) body: z.infer<typeof AcceptAndRerunSchema>): Promise<{ accepted: number; pending: number }> {
    await this.svc.contract(auth, id, 'edit');
    const db = getDb();
    const versionId = await this.currentVersionId(id);
    if (!versionId) throw new BadRequestException('The contract has no version');
    const rows = await db.select().from(contractFindings).where(and(eq(contractFindings.contractId, id), eq(contractFindings.versionId, versionId)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (rows.some((r) => r.status === 'pending' || r.status === 'running')) throw new BadRequestException('Wait for the review to finish first');
    const accept = [...new Set(body.acceptFindingIds)];
    for (const fid of accept) {
      const f = byId.get(fid);
      if (!f) throw new NotFoundException('Finding not found in the current version');
      if (!f.suggestedRedline?.trim()) throw new BadRequestException(`"${f.ruleTitle}" has no redline to accept`);
    }
    for (const fid of accept) {
      const [saved] = await db.update(contractFindings).set({ status: 'accepted', editedBy: auth.user.id, updatedAt: new Date() })
        .where(eq(contractFindings.id, fid)).returning();
      if (saved) await publish(channel.contract(id), { type: 'contract.finding', contractId: id, finding: toFindingDTO(saved) }).catch(() => undefined);
    }
    const acceptedSet = new Set([...accept, ...rows.filter((r) => r.status === 'accepted').map((r) => r.id)]);
    const rerun = body.rerunFindingIds
      ? [...new Set(body.rerunFindingIds)].filter((fid) => {
        if (!byId.has(fid)) throw new NotFoundException('Finding not found in the current version');
        return !acceptedSet.has(fid);
      })
      : rows.filter((r) => !acceptedSet.has(r.id) && r.status !== 'rejected' && r.label !== 'aligned').map((r) => r.id);
    await this.audit.log(auth, 'contract.follow_up', { type: 'contract', id }, { accepted: accept.length, rerun: rerun.length });
    if (!rerun.length) return { accepted: accept.length, pending: 0 };
    return { accepted: accept.length, pending: (await this.svc.startReview(auth, id, { findingIds: rerun })).pending };
  }

  /** The review memo (.docx): classification, position and redline per rule, with footnoted citations. */
  @Get('memo')
  async memo(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const { contract } = await this.svc.contract(auth, id, 'view');
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) {
      throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    }
    const db = getDb();
    const version = await ai().latestContractVersion(id);
    const rows = version
      ? await db.select().from(contractFindings).where(and(eq(contractFindings.contractId, id), eq(contractFindings.versionId, version.id)))
      : [];
    if (!rows.length) throw new BadRequestException('Run the review before exporting a memo');
    const [pb] = contract.playbookId ? await db.select({ name: playbooks.name }).from(playbooks).where(eq(playbooks.id, contract.playbookId)) : [];
    const meta = (contract.metadata ?? {}) as Record<string, unknown>;
    const findings = rows.map((r) => ({ row: r, dto: toFindingDTO(r), p7: readFindingP7(r.id, r.metadata) }))
      .sort((a, b) => a.dto.ordinal - b.dto.ordinal || a.dto.ruleTitle.localeCompare(b.dto.ruleTitle));
    const out = await ai().buildReviewMemoDocx({
      title: contract.title, counterparty: contract.counterparty, playbookName: pb?.name ?? null, versionNumber: version?.versionNumber ?? 1,
      params: readReviewParams(meta.reviewParams), mode: readReviewMode(meta.reviewMode),
      riskLevel: typeof meta.riskLevel === 'string' ? meta.riskLevel : null,
      summary: contract.summary, summaryCitations: Array.isArray(meta.summaryCitations) ? meta.summaryCitations as never : [],
      findings: findings.map(({ dto, p7 }) => ({
        ruleTitle: dto.ruleTitle, severity: dto.severity, label: dto.label, status: dto.status, matched: p7.matched, target: p7.target,
        clauseText: dto.clauseText, explanation: dto.explanation, suggestedRedline: dto.suggestedRedline, citations: dto.citations, error: dto.error,
      })),
      preparedBy: auth.user.name,
    });
    await this.audit.log(auth, 'contract.memo_export', { type: 'contract', id }, { versionNumber: version?.versionNumber ?? 1, rules: rows.length, citations: out.citations.length });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(contract.title, 'contract')}-review-memo-v${version?.versionNumber ?? 1}.docx`));
    res.setHeader('Content-Length', String(out.buffer.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.end(out.buffer);
  }
}
