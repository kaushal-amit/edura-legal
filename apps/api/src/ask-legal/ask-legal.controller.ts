// Phase 13 — L1: Ask Legal — the business user's routes (/ask in the web app). Requesters, and internal users when the
// legal team allows it, ask questions, use the NDA and contract-review templates, send questions to Legal and follow
// their requests. Viewers may use these routes (AllowViewer); guests never.
import {
  BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, askLegalQuestions, desc, eq, fileTexts, files, getDb, intakeRequests, isNull, projects } from '@edura/db';
import {
  AskContractReviewSchema, AskFeedbackSchema, AskNdaSchema, AskQuestionSchema, INTAKE_PUBLIC_MAX_FILE_BYTES, IntakeMessageSchema,
  SendToLegalSchema, type AskLegalPortalDTO, type AskLegalQuestionDTO, type AskLegalSourceTextDTO, type IntakeMessageDTO,
  type PublicIntakeRequestDTO,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, Public, type AuthContext } from '../common/types.js';
import { DiskUploads } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import {
  CLOSED_STATUSES, INTAKE_MAX_FILES, assertUploadsAllowed, findEnabledPortal, messageDTO, notifyUsers, parseOrThrow, postMessage,
  publicRequestDTO, publishIntake, queueIntake,
} from '../intake/intake.service.js';
import {
  approvedScope, contextLines, createIntakeFor, dlpQuestion, lawyerNote, limitUser, loadConfig, ownQuestion, portalDTO, questionDTO,
  requestRefs, requireAccess, runAnswer, type QuestionRow,
} from './ask-legal.service.js';

const SOURCE_TEXT_MAX = 60_000;

@Controller('ask-legal')
export class AskLegalController {
  constructor(private readonly audit: AuditService) {}

  /** Public: whether a workspace's intake portal links to Ask Legal (the portal page shows a sign-in link). */
  @Public()
  @Get('public/:slug')
  async publicInfo(@Param('slug') slug: string): Promise<{ enabled: boolean; title: string }> {
    const portal = await findEnabledPortal(slug);
    if (!portal) throw new NotFoundException('Not found');
    const { config } = await loadConfig(portal.workspaceId);
    return { enabled: config.enabled, title: config.enabled ? config.title : '' };
  }

  @Get('portal')
  async portal(@Auth() auth: AuthContext): Promise<AskLegalPortalDTO> {
    return portalDTO(auth);
  }

  /** Ask a question. Routing rules first, then an answer only from approved knowledge (or "not covered"). */
  @Post('questions')
  @AllowViewer()
  @HttpCode(201)
  async ask(@Auth() auth: AuthContext, @ZBody(AskQuestionSchema) body: z.infer<typeof AskQuestionSchema>): Promise<AskLegalQuestionDTO> {
    const cfg = await requireAccess(auth);
    await limitUser(auth, cfg);
    const a = ai();
    const dlp = await dlpQuestion(auth, this.audit, body.question);
    const topic = a.classifyAskLegalTopic(dlp.text);
    const db = getDb();
    if (dlp.blocked) {
      const [row] = await db.insert(askLegalQuestions).values({
        workspaceId: auth.workspace.id, userId: auth.user.id, template: 'policy', status: 'blocked', question: dlp.text, context: body.context, topic, reason: 'dlp',
      }).returning();
      await this.audit.log(auth, 'ask_legal.ask', { type: 'ask_legal_question', id: row!.id }, { status: 'blocked', topic, dlp: dlp.counts });
      return questionDTO(row!, cfg, null);
    }
    const result = await runAnswer(auth, cfg, dlp.text, body.context);
    const [row] = await db.insert(askLegalQuestions).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, template: 'policy', status: result.status, question: dlp.text, context: body.context, topic,
      answer: result.answer, draft: result.draft, citations: result.citations, coverage: result.coverage, confidence: result.confidence,
      reason: result.reason, matchedRule: result.matchedRule, evidence: result.evidence,
    }).returning();
    await this.audit.log(auth, 'ask_legal.ask', { type: 'ask_legal_question', id: row!.id }, {
      status: result.status, topic, reason: result.reason, rule: result.matchedRule?.name ?? null, citations: result.citations.length,
      coverage: result.coverage, confidence: result.confidence, files: result.evidence.fileIds, playbooks: result.evidence.playbookIds,
      approvedProjects: result.evidence.approvedProjectIds.length,
    });
    return questionDTO(row!, cfg, null);
  }

  /** The business user's own questions and template requests, newest first, with the status of anything sent to Legal. */
  @Get('questions')
  async mine(@Auth() auth: AuthContext): Promise<AskLegalQuestionDTO[]> {
    const { config } = await loadConfig(auth.workspace.id);
    const rows = await getDb().select().from(askLegalQuestions)
      .where(and(eq(askLegalQuestions.workspaceId, auth.workspace.id), eq(askLegalQuestions.userId, auth.user.id)))
      .orderBy(desc(askLegalQuestions.createdAt)).limit(100);
    const refs = await requestRefs(auth.workspace.id, rows.map((r) => r.intakeRequestId));
    return rows.map((r) => questionDTO(r, config, r.intakeRequestId ? refs.get(r.intakeRequestId) ?? null : null));
  }

  @Get('questions/:id')
  async one(@Auth() auth: AuthContext, @Param('id') id: string): Promise<AskLegalQuestionDTO> {
    const row = await ownQuestion(auth, id);
    const { config } = await loadConfig(auth.workspace.id);
    const refs = await requestRefs(auth.workspace.id, [row.intakeRequestId]);
    return questionDTO(row, config, row.intakeRequestId ? refs.get(row.intakeRequestId) ?? null : null);
  }

  /** "Send to Legal": an intake request pre-filled with the question, context fields and (internal) draft answer. */
  @Post('questions/:id/send')
  @AllowViewer()
  @HttpCode(201)
  async send(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SendToLegalSchema) body: z.infer<typeof SendToLegalSchema>): Promise<AskLegalQuestionDTO> {
    const cfg = await requireAccess(auth);
    const row = await ownQuestion(auth, id);
    if (row.intakeRequestId) throw new BadRequestException('This question has already been sent to Legal');
    if (row.status === 'blocked') throw new BadRequestException('Remove the sensitive data and ask again');
    if (row.template !== 'policy') throw new BadRequestException('This request is already with Legal');
    const context = { ...(row.context ?? {}), ...(body.context ?? {}) };
    if (body.context) await getDb().update(askLegalQuestions).set({ context }).where(eq(askLegalQuestions.id, row.id));
    const note = body.note ? (await dlpQuestion(auth, this.audit, body.note)) : null;
    if (note?.blocked) throw new BadRequestException('Your note contains data your workspace does not allow. Remove it and try again.');
    const draft = row.status === 'answered' ? row.answer : row.draft;
    const description = [
      row.question,
      note?.text ? `\nNote from the requester:\n${note.text}` : '',
      contextLines(context).length ? `\nContext:\n${contextLines(context).join('\n')}` : '',
      row.status === 'answered' ? '\nAsk Legal answered this from approved knowledge; the requester asked for a lawyer to check.' : '',
    ].filter(Boolean).join('\n');
    const req = await createIntakeFor(auth, this.audit, {
      template: 'policy', title: row.question.replace(/\s+/g, ' ').slice(0, 120), description,
      answers: { topic: row.topic === 'other' ? row.question.slice(0, 120) : row.topic, countries: context.country ?? '' },
      question: { ...row, context }, draft, internalNote: lawyerNote(row, draft, row.citations ?? []),
    });
    await this.audit.log(auth, 'ask_legal.send', { type: 'ask_legal_question', id: row.id }, { requestId: req.id, reference: req.reference, status: row.status });
    const [fresh] = await getDb().select().from(askLegalQuestions).where(eq(askLegalQuestions.id, row.id)).limit(1);
    const refs = await requestRefs(auth.workspace.id, [req.id]);
    return questionDTO(fresh!, cfg, refs.get(req.id) ?? null);
  }

  @Post('questions/:id/feedback')
  @AllowViewer()
  @HttpCode(200)
  async feedback(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(AskFeedbackSchema) body: z.infer<typeof AskFeedbackSchema>): Promise<AskLegalQuestionDTO> {
    const row = await ownQuestion(auth, id);
    const { config } = await loadConfig(auth.workspace.id);
    const comment = body.comment ? (await dlpQuestion(auth, this.audit, body.comment)).text : '';
    const [fresh] = await getDb().update(askLegalQuestions)
      .set({ helpful: body.helpful, feedbackComment: comment.slice(0, 1000), feedbackAt: new Date(), updatedAt: new Date() })
      .where(eq(askLegalQuestions.id, row.id)).returning();
    await this.audit.log(auth, 'ask_legal.feedback', { type: 'ask_legal_question', id: row.id }, { helpful: body.helpful, comment: !!comment });
    const refs = await requestRefs(auth.workspace.id, [row.intakeRequestId]);
    return questionDTO(fresh!, config, row.intakeRequestId ? refs.get(row.intakeRequestId) ?? null : null);
  }

  /** The text of a cited policy document — only for files inside the approved knowledge (walls apply). */
  @Get('sources/:fileId')
  async source(@Auth() auth: AuthContext, @Param('fileId') fileId: string): Promise<AskLegalSourceTextDTO> {
    const cfg = await requireAccess(auth);
    if (!/^[0-9a-f-]{36}$/i.test(fileId)) throw new NotFoundException('Source not found');
    const scope = await approvedScope(auth, cfg);
    const db = getDb();
    const [f] = await db.select({ id: files.id, name: files.name, projectId: files.projectId, projectName: projects.name }).from(files)
      .innerJoin(projects, eq(projects.id, files.projectId))
      .where(and(eq(files.id, fileId), eq(files.workspaceId, auth.workspace.id), isNull(files.deletedAt))).limit(1);
    if (!f || !f.projectId || !scope.projectIds.includes(f.projectId)) throw new NotFoundException('Source not found');
    const [t] = await db.select({ text: fileTexts.text }).from(fileTexts).where(eq(fileTexts.fileId, f.id)).limit(1);
    const text = t?.text ?? '';
    await this.audit.log(auth, 'ask_legal.source_view', { type: 'file', id: f.id }, { projectId: f.projectId });
    return {
      fileId: f.id, name: f.name, projectName: f.projectName, kind: (scope.kindOf.get(f.projectId) ?? 'policy') as AskLegalSourceTextDTO['kind'],
      text: text.slice(0, SOURCE_TEXT_MAX), truncated: text.length > SOURCE_TEXT_MAX,
    };
  }

  // ───────────── templates ─────────────

  /** "Request an NDA": generated from the approved template; non-standard requests go to Legal for approval. */
  @Post('nda')
  @AllowViewer()
  @HttpCode(201)
  async nda(@Auth() auth: AuthContext, @ZBody(AskNdaSchema) body: z.infer<typeof AskNdaSchema>): Promise<AskLegalQuestionDTO> {
    const cfg = await requireAccess(auth);
    if (!cfg.nda.enabled) throw new NotFoundException('The NDA template is not available');
    await limitUser(auth, cfg);
    const a = ai();
    const free = `${body.counterparty}\n${body.purpose}\n${body.changes}`;
    const dlp = await dlpQuestion(auth, this.audit, free);
    if (dlp.blocked) throw new BadRequestException('Your request contains data your workspace does not allow. Remove it and try again.');
    const check = a.checkNdaRequest(body, cfg.nda);
    const match = a.matchAskLegalRule(cfg.routingRules, `${body.purpose}\n${body.changes}`, { ...(body.context ?? {}), counterparty: body.counterparty });
    const issues = [...check.issues, ...(match ? ['routing_rule'] : [])];
    const markdown = a.renderNda({ template: cfg.nda.body, title: cfg.nda.title, company: auth.workspace.name, input: body });
    const question = `NDA with ${body.counterparty}: ${body.purpose}`.slice(0, 2000);
    const standard = issues.length === 0;
    const db = getDb();
    const [row] = await db.insert(askLegalQuestions).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, template: 'nda', status: standard ? 'answered' : 'routed', question,
      context: { ...(body.context ?? {}), counterparty: body.counterparty }, topic: 'nda', reason: standard ? null : 'nda_non_standard',
      matchedRule: match ? { id: match.rule.id, name: match.rule.name, kind: match.rule.kind, message: match.rule.message } : null,
      metadata: { nda: { ...body, context: undefined }, markdown, issues },
    }).returning();
    let fresh: QuestionRow = row!;
    if (!standard) {
      const docx = await a.markdownToDocx({ title: cfg.nda.title, markdown, citations: [], includeCitations: false });
      const reasons = issues.map((i) => `- ${NDA_ISSUE_TEXT[i] ?? i}`).join('\n');
      await createIntakeFor(auth, this.audit, {
        template: 'nda', title: `NDA with ${body.counterparty}`,
        description: [
          `Purpose: ${body.purpose}`, `Mutual: ${body.mutual ? 'yes' : 'no (one-way)'}`, `Term: ${body.termYears} years`, `Governing law: ${body.governingLaw}`,
          body.counterpartyAddress ? `Counterparty address: ${body.counterpartyAddress}` : '', body.changes ? `\nRequested changes:\n${body.changes}` : '',
          `\nWhy this needs approval:\n${reasons}`,
        ].filter(Boolean).join('\n'),
        answers: { counterparty: body.counterparty, purpose: body.purpose },
        question: row!, draft: null,
        internalNote: `Sent from Ask Legal (Request an NDA). The draft attached was generated from the approved NDA template${cfg.nda.playbookId ? ' (playbook on file)' : ''}; it departs from the standard positions:\n${reasons}`,
        attachments: [{ name: `NDA draft - ${body.counterparty.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)}.docx`, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx }],
      });
      [fresh] = await db.select().from(askLegalQuestions).where(eq(askLegalQuestions.id, row!.id)).limit(1) as QuestionRow[];
    }
    await this.audit.log(auth, 'ask_legal.nda', { type: 'ask_legal_question', id: row!.id }, { standard, issues, requestId: fresh.intakeRequestId });
    await this.audit.log(auth, 'ask_legal.ask', { type: 'ask_legal_question', id: row!.id }, { status: fresh.status, topic: 'nda', template: 'nda' });
    const refs = await requestRefs(auth.workspace.id, [fresh.intakeRequestId]);
    return questionDTO(fresh, cfg, fresh.intakeRequestId ? refs.get(fresh.intakeRequestId) ?? null : null);
  }

  /** The NDA generated for a standard request (Word). */
  @Get('questions/:id/document')
  async document(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const row = await ownQuestion(auth, id);
    const m = (row.metadata ?? {}) as Record<string, unknown>;
    if (row.template !== 'nda' || row.status !== 'answered' || typeof m.markdown !== 'string') throw new NotFoundException('No document for this request');
    const { config } = await loadConfig(auth.workspace.id);
    const buffer = await ai().markdownToDocx({ title: config.nda.title, markdown: m.markdown, citations: [], includeCitations: false });
    const counterparty = String((m.nda as Record<string, unknown> | undefined)?.counterparty ?? 'counterparty').replace(/[^\w .-]+/g, ' ').trim().slice(0, 60) || 'counterparty';
    await this.audit.log(auth, 'ask_legal.nda', { type: 'ask_legal_question', id: row.id }, { op: 'download' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="NDA - ${counterparty}.docx"`);
    res.send(buffer);
  }

  /** "Contract review request": upload plus key facts → an intake request for Legal. */
  @Post('contract-review')
  @AllowViewer()
  @HttpCode(201)
  @UseInterceptors(DiskUploads('files', INTAKE_MAX_FILES, INTAKE_PUBLIC_MAX_FILE_BYTES))
  async contractReview(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() raw: Record<string, unknown>,
  ): Promise<AskLegalQuestionDTO> {
    const cfg = await requireAccess(auth);
    if (!cfg.contractReview) throw new NotFoundException('Contract review requests are not available');
    await limitUser(auth, cfg);
    const body = parseOrThrow(AskContractReviewSchema, raw);
    const list = assertUploadsAllowed(uploaded, INTAKE_MAX_FILES);
    if (!list.length) throw new BadRequestException('Attach the contract to review');
    const dlp = await dlpQuestion(auth, this.audit, body.summary);
    if (dlp.blocked) throw new BadRequestException('Your request contains data your workspace does not allow. Remove it and try again.');
    const a = ai();
    const context = { counterparty: body.counterparty, department: body.department || undefined, contractValue: body.contractValue ?? null, neededBy: body.neededBy || undefined };
    const match = a.matchAskLegalRule(cfg.routingRules, dlp.text, context);
    const question = `${body.contractType} with ${body.counterparty}: ${dlp.text}`.slice(0, 2000);
    const [row] = await getDb().insert(askLegalQuestions).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, template: 'contract_review', status: 'routed', question, context,
      topic: a.classifyAskLegalTopic(`${body.contractType} ${dlp.text}`) === 'other' ? 'contracts' : a.classifyAskLegalTopic(`${body.contractType} ${dlp.text}`),
      reason: 'contract_review', matchedRule: match ? { id: match.rule.id, name: match.rule.name, kind: match.rule.kind, message: match.rule.message } : null,
      metadata: { contractType: body.contractType, files: list.length },
    }).returning();
    const req = await createIntakeFor(auth, this.audit, {
      template: 'contract_review', title: `${body.contractType} with ${body.counterparty}`,
      description: [dlp.text, `\nContract type: ${body.contractType}`, ...contextLines(context)].join('\n'),
      answers: { vendor: body.counterparty }, question: row!, draft: null,
      internalNote: `Sent from Ask Legal (Contract review request).${match ? ` Routing rule: ${match.rule.name}.` : ''}`,
      uploaded: list,
    });
    await this.audit.log(auth, 'ask_legal.contract_review', { type: 'ask_legal_question', id: row!.id }, { requestId: req.id, files: list.length, rule: match?.rule.name ?? null });
    await this.audit.log(auth, 'ask_legal.ask', { type: 'ask_legal_question', id: row!.id }, { status: 'routed', template: 'contract_review' });
    const [fresh] = await getDb().select().from(askLegalQuestions).where(eq(askLegalQuestions.id, row!.id)).limit(1);
    const refs = await requestRefs(auth.workspace.id, [req.id]);
    return questionDTO(fresh!, cfg, refs.get(req.id) ?? null);
  }

  // ───────────── the requester's view of their requests ─────────────

  @Get('requests/:id')
  async request(@Auth() auth: AuthContext, @Param('id') id: string): Promise<PublicIntakeRequestDTO & { id: string }> {
    const row = await this.ownRequest(auth, id);
    return { ...(await publicRequestDTO(row)), id: row.id };
  }

  @Post('requests/:id/messages')
  @AllowViewer()
  @HttpCode(201)
  async reply(@Auth() auth: AuthContext, @Param('id') id: string, @Body() raw: Record<string, unknown>): Promise<IntakeMessageDTO> {
    const row = await this.ownRequest(auth, id);
    const body = parseOrThrow(IntakeMessageSchema, { ...raw, internal: false });
    if (CLOSED_STATUSES.includes(row.status)) throw new BadRequestException('This request is closed');
    const dlp = await dlpQuestion(auth, this.audit, body.body);
    if (dlp.blocked) throw new BadRequestException('Your message contains data your workspace does not allow. Remove it and try again.');
    const m = await postMessage({ requestId: row.id, authorUserId: auth.user.id, authorName: auth.user.name, fromRequester: true, fromAgent: false, internal: false, body: dlp.text });
    let status = row.status;
    if (row.status === 'waiting_on_requester') {
      status = 'triage';
      await getDb().update(intakeRequests).set({ status, updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
      try { await queueIntake(row.id, 'triage'); } catch { /* the team still sees the reply */ }
    } else {
      await getDb().update(intakeRequests).set({ updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
    }
    await notifyUsers({
      workspaceId: auth.workspace.id, userIds: [row.assigneeId, row.reviewerId], kind: 'intake.message',
      title: `${row.requesterName} replied on ${row.reference}`, body: dlp.text.slice(0, 200), link: `/intake/${row.id}`,
    });
    await this.audit.log(auth, 'intake.message', { type: 'intake_request', id: row.id }, { internal: false, fromRequester: true, source: 'ask_legal' });
    await publishIntake(auth.workspace.id, row.id, status);
    return messageDTO(m);
  }

  private async ownRequest(auth: AuthContext, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Request not found');
    const [row] = await getDb().select().from(intakeRequests)
      .where(and(eq(intakeRequests.id, id), eq(intakeRequests.workspaceId, auth.workspace.id), eq(intakeRequests.requesterUserId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Request not found');
    return row;
  }
}

const NDA_ISSUE_TEXT: Record<string, string> = {
  governing_law: 'Governing law is not one of the approved laws',
  term: 'The term is longer than the approved maximum',
  one_way: 'One-way NDAs need Legal approval',
  changes: 'The requester asked for changes to the standard template',
  routing_rule: 'A routing rule matched the purpose or requested changes',
};

