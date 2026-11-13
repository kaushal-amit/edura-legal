// Phase 3 — Intake: internal queue, requests, messages, triage / route / resolve, live events.
import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Req, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { DiskUploads } from '../common/uploads.js';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, desc, eq, files, getDb, ilike, inArray, intakeRequests, intakeRequestTypes, isNull, notInArray, or, sql } from '@edura/db';
import { emitDomainEvent, channel } from '@edura/queue';
import {
  ApproveAgentDraftSchema, CreateIntakeRequestSchema, INTAKE_PUBLIC_MAX_FILE_BYTES, IntakeMessageSchema, IntakeQuerySchema,
  ResolveIntakeRequestSchema, UpdateIntakeRequestSchema,
  type IntakeMemberDTO, type IntakeMessageDTO, type IntakeRequestDetailDTO, type IntakeRequestSummaryDTO, type IntakeSubmitResultDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { SseService } from '../common/sse.service.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZQuery } from '../common/zod.pipe.js';
import {
  agentDrafts, answersFor, CLOSED_STATUSES, meta, INTAKE_MAX_FILES, assertTeamUsers, assertUploadsAllowed, announceNewRequest, insertRequest, isTeam, likeOf, messageDTO,
  notifyUsers, parseJsonField, parseOrThrow, postMessage, publishIntake, queueIntake, requestDetail, requireRequest, requireTeam,
  saveIntakeFiles, summaries, teamMembers,
} from './intake.service.js';

const UPLOAD = () => DiskUploads('files', INTAKE_MAX_FILES, INTAKE_PUBLIC_MAX_FILE_BYTES); // Phase 11 — S1 (F5): streamed to disk

@Controller('intake')
export class IntakeController {
  constructor(
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  /** Team members who can be assigned or set as reviewers (names only). */
  @Get('assignees')
  async assignees(@Auth() auth: AuthContext): Promise<IntakeMemberDTO[]> {
    requireTeam(auth);
    return teamMembers(auth.workspace.id);
  }

  /** The queue. Team members see every request; viewers see the requests they submitted. */
  @Get('requests')
  async list(@Auth() auth: AuthContext, @ZQuery(IntakeQuerySchema) q: z.infer<typeof IntakeQuerySchema>): Promise<IntakeRequestSummaryDTO[]> {
    const conds = [eq(intakeRequests.workspaceId, auth.workspace.id)];
    if (!isTeam(auth)) conds.push(eq(intakeRequests.requesterUserId, auth.user.id));
    if (q.status) conds.push(eq(intakeRequests.status, q.status));
    if (q.priority) conds.push(eq(intakeRequests.priority, q.priority));
    if (q.typeId) conds.push(eq(intakeRequests.typeId, q.typeId));
    switch (q.view) {
      case 'triage':
        conds.push(inArray(intakeRequests.status, ['new', 'triage', 'waiting_on_requester']));
        break;
      case 'mine':
        conds.push(notInArray(intakeRequests.status, CLOSED_STATUSES));
        conds.push(or(eq(intakeRequests.assigneeId, auth.user.id), eq(intakeRequests.reviewerId, auth.user.id))!);
        break;
      case 'resolved':
        conds.push(inArray(intakeRequests.status, CLOSED_STATUSES));
        break;
      default:
        break;
    }
    if (q.assignee === 'me') conds.push(eq(intakeRequests.assigneeId, auth.user.id));
    else if (q.assignee === 'unassigned') conds.push(isNull(intakeRequests.assigneeId));
    else if (q.assignee) conds.push(eq(intakeRequests.assigneeId, assertUuid(q.assignee, 'Assignee')));
    if (q.q) {
      const pattern = likeOf(q.q);
      conds.push(or(ilike(intakeRequests.title, pattern), ilike(intakeRequests.reference, pattern), ilike(intakeRequests.requesterName, pattern))!);
    }
    const rows = await getDb().select().from(intakeRequests).where(and(...conds))
      .orderBy(desc(intakeRequests.createdAt)).limit(200);
    return summaries(rows);
  }

  /**
   * Member submission (multipart: the request fields, `answers` as JSON, and up to 10 files). Viewers may submit too:
   * a viewer is read-only elsewhere, but can ask for help and follow their own requests.
   */
  @Post('requests')
  @AllowViewer()
  @HttpCode(201)
  @UseInterceptors(UPLOAD())
  async create(
    @Auth() auth: AuthContext,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined,
    @Body() body: Record<string, unknown>,
  ): Promise<IntakeSubmitResultDTO> {
    const input = parseOrThrow(CreateIntakeRequestSchema, { ...body, answers: parseJsonField(body.answers, 'Answers') });
    const files = assertUploadsAllowed(uploaded, INTAKE_MAX_FILES);
    const [type] = await getDb().select().from(intakeRequestTypes)
      .where(and(eq(intakeRequestTypes.id, input.typeId), eq(intakeRequestTypes.workspaceId, auth.workspace.id))).limit(1);
    if (!type || !type.active) throw new BadRequestException('This request type is not available');
    const { answers, fields } = answersFor(type, input.answers);

    const row = await insertRequest({
      workspaceId: auth.workspace.id, typeId: type.id, title: input.title, description: input.description,
      answers, status: 'new', priority: 'normal', channel: 'web',
      requesterUserId: auth.user.id, requesterName: auth.user.name, requesterEmail: auth.user.email,
      metadata: input.neededBy ? { neededBy: input.neededBy } : {},
    });
    await saveIntakeFiles({ workspaceId: auth.workspace.id, uploaderId: auth.user.id, requestId: row.id, uploaded: files });
    await queueIntake(row.id, 'triage');
    await this.audit.log(auth, 'intake.submit', { type: 'intake_request', id: row.id }, { reference: row.reference, typeId: type.id, files: files.length, fields: fields.length });
    await announceNewRequest(row);
    return { id: row.id, reference: row.reference };
  }

  @Get('requests/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<IntakeRequestDetailDTO> {
    return requestDetail(auth, await requireRequest(auth, id));
  }

  /** Team only: status, priority, assignee, reviewer, type and due date. Resolving goes through /resolve. */
  @Patch('requests/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @Body() raw: Record<string, unknown>): Promise<IntakeRequestDetailDTO> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    const body = parseOrThrow(UpdateIntakeRequestSchema, raw);
    if (body.status === 'resolved') throw new BadRequestException('Use Resolve to finish a request with a resolution');
    const db = getDb();
    const patch: Partial<typeof intakeRequests.$inferInsert> = {};
    const changed: string[] = [];
    if (body.status !== undefined && body.status !== row.status) { patch.status = body.status; changed.push('status'); }
    if (body.priority !== undefined && body.priority !== row.priority) { patch.priority = body.priority; changed.push('priority'); }
    if (body.assigneeId !== undefined && body.assigneeId !== row.assigneeId) {
      await assertTeamUsers(auth.workspace.id, [body.assigneeId], 'Assignee');
      patch.assigneeId = body.assigneeId; changed.push('assignee');
    }
    if (body.reviewerId !== undefined && body.reviewerId !== row.reviewerId) {
      await assertTeamUsers(auth.workspace.id, [body.reviewerId], 'Reviewer');
      patch.reviewerId = body.reviewerId; changed.push('reviewer');
    }
    if (body.typeId !== undefined && body.typeId !== row.typeId) {
      if (body.typeId) {
        const [t] = await db.select({ id: intakeRequestTypes.id }).from(intakeRequestTypes)
          .where(and(eq(intakeRequestTypes.id, body.typeId), eq(intakeRequestTypes.workspaceId, auth.workspace.id))).limit(1);
        if (!t) throw new BadRequestException('Request type not found');
      }
      patch.typeId = body.typeId; changed.push('type');
    }
    if (body.dueAt !== undefined) { patch.dueAt = body.dueAt ? new Date(body.dueAt) : null; changed.push('due'); }
    if (changed.length) {
      patch.updatedAt = new Date();
      if (patch.status !== undefined && CLOSED_STATUSES.includes(row.status) && !CLOSED_STATUSES.includes(patch.status)) patch.resolvedAt = null;
      await db.update(intakeRequests).set(patch).where(eq(intakeRequests.id, row.id));
      if (patch.assigneeId && patch.assigneeId !== auth.user.id) {
        await notifyUsers({
          workspaceId: auth.workspace.id, userIds: [patch.assigneeId], kind: 'intake.assigned',
          title: `Request ${row.reference} is assigned to you`, body: row.title, link: `/intake/${row.id}`,
        });
      }
      if (patch.reviewerId && patch.reviewerId !== auth.user.id) {
        await notifyUsers({
          workspaceId: auth.workspace.id, userIds: [patch.reviewerId], kind: 'intake.review',
          title: `You are the reviewer for ${row.reference}`, body: row.title, link: `/intake/${row.id}`,
        });
      }
      if (changed.includes('assignee') || changed.includes('reviewer')) {
        await this.audit.log(auth, 'intake.assign', { type: 'intake_request', id }, { assigneeChanged: changed.includes('assignee'), reviewerChanged: changed.includes('reviewer') });
      }
      const other = changed.filter((c) => c !== 'assignee' && c !== 'reviewer');
      if (other.length) await this.audit.log(auth, 'intake.status', { type: 'intake_request', id }, { fields: other, status: patch.status ?? row.status });
      await publishIntake(auth.workspace.id, row.id, (patch.status ?? row.status));
    }
    const [fresh] = await db.select().from(intakeRequests).where(eq(intakeRequests.id, row.id)).limit(1);
    return requestDetail(auth, fresh!);
  }

  /**
   * Thread message. Team members may post internal notes. A requester (member or viewer) posts visible
   * replies only, and a reply on a request waiting for details sends it back to triage.
   */
  @Post('requests/:id/messages')
  @AllowViewer()
  @HttpCode(201)
  async message(@Auth() auth: AuthContext, @Param('id') id: string, @Body() raw: Record<string, unknown>): Promise<IntakeMessageDTO> {
    const row = await requireRequest(auth, id);
    const body = parseOrThrow(IntakeMessageSchema, raw);
    const team = isTeam(auth);
    if (!team && body.internal) throw new ForbiddenException('Requesters cannot post internal notes');
    if (!team && CLOSED_STATUSES.includes(row.status)) throw new BadRequestException('This request is closed');
    const fromRequester = !team;
    const m = await postMessage({
      requestId: row.id, authorUserId: auth.user.id, authorName: auth.user.name, fromRequester, fromAgent: false,
      internal: body.internal, body: body.body,
    });
    let status = row.status;
    if (fromRequester && row.status === 'waiting_on_requester') {
      status = 'triage';
      await getDb().update(intakeRequests).set({ status, updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
      await queueIntake(row.id, 'triage');
    } else {
      await getDb().update(intakeRequests).set({ updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
    }
    if (team && !body.internal) {
      await notifyUsers({
        workspaceId: auth.workspace.id, userIds: [row.requesterUserId], kind: 'intake.message',
        title: `New message on ${row.reference}`, body: body.body.slice(0, 200), link: `/intake/${row.id}`,
      });
    }
    if (fromRequester) {
      await notifyUsers({
        workspaceId: auth.workspace.id, userIds: [row.assigneeId, row.reviewerId], kind: 'intake.message',
        title: `${row.requesterName} replied on ${row.reference}`, body: body.body.slice(0, 200), link: `/intake/${row.id}`,
      });
    }
    await this.audit.log(auth, 'intake.message', { type: 'intake_request', id }, { internal: m.internal, fromRequester });
    await publishIntake(auth.workspace.id, row.id, status);
    return messageDTO(m);
  }

  /**
   * Phase 13 — L1: send an AI-written message to the requester once a lawyer approves it (optionally edited). The message
   * goes out under the lawyer's name; a "questions" draft also sets the request to "Waiting for requester".
   */
  @Post('requests/:id/agent-drafts/:draftId/approve')
  @HttpCode(201)
  async approveDraft(@Auth() auth: AuthContext, @Param('id') id: string, @Param('draftId') draftId: string, @Body() raw: Record<string, unknown>): Promise<IntakeRequestDetailDTO> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    const body = parseOrThrow(ApproveAgentDraftSchema, raw);
    const draft = agentDrafts(row).find((d) => d.id === draftId);
    if (!draft) throw new BadRequestException('This draft was already sent or discarded');
    if (CLOSED_STATUSES.includes(row.status)) throw new BadRequestException('This request is closed');
    const text = body.body ?? draft.body;
    await postMessage({ requestId: row.id, authorUserId: auth.user.id, authorName: auth.user.name, fromRequester: false, fromAgent: false, internal: false, body: text });
    const m = meta(row);
    const rest = agentDrafts(row).filter((d) => d.id !== draftId);
    const status = draft.kind === 'questions' ? 'waiting_on_requester' as const : row.status;
    await getDb().update(intakeRequests).set({ status, metadata: { ...m, agentDrafts: rest }, updatedAt: new Date() }).where(eq(intakeRequests.id, row.id));
    await notifyUsers({
      workspaceId: auth.workspace.id, userIds: [row.requesterUserId], kind: draft.kind === 'questions' ? 'intake.needs_info' : 'intake.message',
      title: draft.kind === 'questions' ? `${row.reference} needs more details` : `New message on ${row.reference}`, body: text.slice(0, 200), link: `/intake/${row.id}`,
    });
    await this.audit.log(auth, 'intake.message', { type: 'intake_request', id }, { internal: false, approvedDraft: draftId, edited: body.body !== undefined && body.body !== draft.body });
    await publishIntake(auth.workspace.id, row.id, status);
    const [fresh] = await getDb().select().from(intakeRequests).where(eq(intakeRequests.id, row.id)).limit(1);
    return requestDetail(auth, fresh!);
  }

  /** Phase 13 — L1: discard an AI-written draft; nothing reaches the requester. */
  @Post('requests/:id/agent-drafts/:draftId/discard')
  @HttpCode(200)
  async discardDraft(@Auth() auth: AuthContext, @Param('id') id: string, @Param('draftId') draftId: string): Promise<IntakeRequestDetailDTO> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    if (!agentDrafts(row).some((d) => d.id === draftId)) throw new BadRequestException('This draft was already sent or discarded');
    const m = meta(row);
    await getDb().update(intakeRequests).set({ metadata: { ...m, agentDrafts: agentDrafts(row).filter((d) => d.id !== draftId) }, updatedAt: new Date() })
      .where(eq(intakeRequests.id, row.id));
    await this.audit.log(auth, 'intake.status', { type: 'intake_request', id }, { discardedDraft: draftId });
    await publishIntake(auth.workspace.id, row.id, row.status);
    const [fresh] = await getDb().select().from(intakeRequests).where(eq(intakeRequests.id, row.id)).limit(1);
    return requestDetail(auth, fresh!);
  }

  /** Re-run AI triage (team only). */
  @Post('requests/:id/triage')
  @HttpCode(202)
  async triage(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    if (CLOSED_STATUSES.includes(row.status)) throw new BadRequestException('This request is closed');
    await queueIntake(row.id, 'triage');
    await this.audit.log(auth, 'intake.route', { type: 'intake_request', id }, { op: 'triage' });
    return { queued: true };
  }

  /** Run the routed action now: start the agent, create the contract, or assign to the lawyer (team only). */
  @Post('requests/:id/route')
  @HttpCode(202)
  async route(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ queued: true }> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    if (CLOSED_STATUSES.includes(row.status)) throw new BadRequestException('This request is closed');
    await queueIntake(row.id, 'run');
    await this.audit.log(auth, 'intake.route', { type: 'intake_request', id }, { op: 'run' });
    return { queued: true };
  }

  /** Final answer to the requester (team only). Members get a notification; portal requesters see it on their status page. */
  @Post('requests/:id/resolve')
  @HttpCode(200)
  async resolve(@Auth() auth: AuthContext, @Param('id') id: string, @Body() raw: Record<string, unknown>): Promise<IntakeRequestDetailDTO> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    const body = parseOrThrow(ResolveIntakeRequestSchema, raw);
    const now = new Date();
    await getDb().update(intakeRequests).set({
      status: 'resolved', resolution: body.resolution, resolvedAt: row.resolvedAt ?? now, updatedAt: now,
    }).where(eq(intakeRequests.id, row.id));
    await notifyUsers({
      workspaceId: auth.workspace.id, userIds: [row.requesterUserId], kind: 'intake.resolved',
      title: `${row.reference} has been resolved`, body: row.title, link: `/intake/${row.id}`,
    });
    await this.audit.log(auth, 'intake.resolve', { type: 'intake_request', id }, { reference: row.reference });
    await publishIntake(auth.workspace.id, row.id, 'resolved');
    await emitDomainEvent(auth.workspace.id, 'intake.request_resolved', { type: 'intake_request', id: row.id }, { reference: row.reference, title: row.title });
    const [fresh] = await getDb().select().from(intakeRequests).where(eq(intakeRequests.id, row.id)).limit(1);
    return requestDetail(auth, fresh!);
  }

  /** Team only: remove a resolved or closed request (its thread cascades; attachments go to the recycle bin). */
  @Delete('requests/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await requireRequest(auth, id);
    requireTeam(auth);
    if (!CLOSED_STATUSES.includes(row.status)) throw new ConflictException('Only resolved or closed requests can be deleted');
    const db = getDb();
    await db.update(files).set({ deletedAt: new Date() })
      .where(and(eq(files.workspaceId, auth.workspace.id), sql`${files.metadata}->>'intakeRequestId' = ${row.id}`, isNull(files.deletedAt)));
    await db.delete(intakeRequests).where(eq(intakeRequests.id, row.id));
    await this.audit.log(auth, 'intake.delete', { type: 'intake_request', id }, { reference: row.reference, status: row.status });
    await publishIntake(auth.workspace.id, row.id, row.status);
  }

  /** Live changes to the queue (SSE). Payloads carry ids and status only. */
  @Get('events')
  async events(@Auth() auth: AuthContext, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.sse.relay(req, res, channel.intake(auth.workspace.id), { recheck: async () => true }); // session re-check only
  }
}
