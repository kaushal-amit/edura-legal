// Phase 11 — B3: in-app support. Members open requests (severity, category, description, attachments, optional
// affected item); requesters and workspace admins follow them; support operators (SUPPORT_OPERATOR_EMAILS) see every
// workspace's requests and reply. Updates notify the requester and the admins in-app (and by email, through the
// notification emails), and customer activity is emailed to the operators.
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Res, UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, desc, eq, files, getDb, inArray, sql, supportComments, supportRequests } from '@edura/db';
import {
  CreateSupportRequestSchema, SUPPORT_MAX_ATTACHMENT_BYTES, SUPPORT_MAX_ATTACHMENTS, SUPPORT_TARGETS, SupportCommentSchema, SupportListQuerySchema,
  UpdateSupportRequestSchema, SUPPORTED_EXTENSIONS,
  type SupportCommentDTO, type SupportOverviewDTO, type SupportRequestDetailDTO, type SupportRequestSummaryDTO, type SupportStatus,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { contentDisposition } from '../common/mappers.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { DiskUploads, uploadName } from '../common/uploads.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  insertSupportRequest, isOperator, loadSupportRequest, notifySupport, parseOrThrow, responseDue, saveSupportFiles, supportAttachments,
  supportDetail, supportSummaries, supportTierFor, type SupportRow,
} from './p11.service.js';

const UPLOAD = () => DiskUploads('files', SUPPORT_MAX_ATTACHMENTS, SUPPORT_MAX_ATTACHMENT_BYTES);
const ACTIVE: SupportStatus[] = ['open', 'in_progress', 'waiting_on_customer'];
const CLOSED: SupportStatus[] = ['resolved', 'closed'];

function checkUploads(list: Express.Multer.File[] | undefined, already = 0): Express.Multer.File[] {
  const out = list ?? [];
  if (out.length + already > SUPPORT_MAX_ATTACHMENTS) throw new BadRequestException(`Attach at most ${SUPPORT_MAX_ATTACHMENTS} files`);
  const allowed = new Set<string>([...(SUPPORTED_EXTENSIONS as readonly string[]), 'png', 'jpg', 'jpeg', 'gif', 'webp', 'log', 'har', 'json']);
  for (const f of out) {
    const name = uploadName(f);
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    if (!allowed.has(ext)) throw new BadRequestException(`${name}: this file type is not supported`);
  }
  return out;
}

@Controller('support')
export class SupportController {
  constructor(private readonly audit: AuditService) {}

  /** The workspace's support tier (from the plan), the target times, and whether the caller is an operator. */
  @Get('overview')
  async overview(@Auth() auth: AuthContext): Promise<SupportOverviewDTO> {
    const { tier, planName } = await supportTierFor(auth.workspace.id);
    const conds = [eq(supportRequests.workspaceId, auth.workspace.id), inArray(supportRequests.status, ACTIVE)];
    if (!isAdminRole(auth.role)) conds.push(eq(supportRequests.createdBy, auth.user.id));
    const [c] = await getDb().select({ n: sql<number>`count(*)::int` }).from(supportRequests).where(and(...conds));
    return { tier, planName, targets: SUPPORT_TARGETS[tier], statusPagePath: '/status', operator: isOperator(auth), openCount: Number(c?.n ?? 0) };
  }

  /** Own requests; admins can ask for the whole workspace (`scope=workspace`, the default for admins). */
  @Get('requests')
  async list(@Auth() auth: AuthContext, @ZQuery(SupportListQuerySchema) q: z.infer<typeof SupportListQuerySchema>): Promise<SupportRequestSummaryDTO[]> {
    const admin = isAdminRole(auth.role);
    const scope = q.scope ?? (admin ? 'workspace' : 'mine');
    if (scope === 'workspace' && !admin) throw new ForbiddenException('Only admins can see every support request of the workspace');
    const conds = [eq(supportRequests.workspaceId, auth.workspace.id)];
    if (scope === 'mine') conds.push(eq(supportRequests.createdBy, auth.user.id));
    if (q.status === 'active') conds.push(inArray(supportRequests.status, ACTIVE));
    else if (q.status) conds.push(eq(supportRequests.status, q.status));
    const rows = await getDb().select().from(supportRequests).where(and(...conds)).orderBy(desc(supportRequests.updatedAt)).limit(200);
    return supportSummaries(rows);
  }

  @Post('requests')
  @HttpCode(201)
  @AllowViewer()
  @UseInterceptors(UPLOAD())
  async create(@Auth() auth: AuthContext, @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Body() raw: Record<string, unknown>): Promise<SupportRequestDetailDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot open support requests');
    const input = parseOrThrow(CreateSupportRequestSchema, raw);
    const atts = checkUploads(uploaded);
    const { tier } = await supportTierFor(auth.workspace.id);
    const now = new Date();
    const row = await insertSupportRequest({
      workspaceId: auth.workspace.id, createdBy: auth.user.id, subject: input.subject, description: input.description,
      severity: input.severity, category: input.category, status: 'open',
      objectType: input.objectType ?? null, objectId: input.objectId ?? null, objectLink: input.objectLink ?? null,
      supportTier: tier, responseDueAt: responseDue(tier, input.severity, now), createdAt: now, updatedAt: now,
    });
    const saved = await saveSupportFiles({ workspaceId: auth.workspace.id, uploaderId: auth.user.id, requestId: row.id, uploaded: atts });
    await this.audit.log(auth, 'support.create', { type: 'support_request', id: row.id }, { reference: row.reference, severity: row.severity, category: row.category, files: saved });
    await notifySupport(row, {
      actorId: auth.user.id, kind: 'support.created', title: `${row.reference} opened: ${row.subject}`,
      body: `${auth.user.name} opened a ${row.severity} support request (${row.category}).`, toOperators: true,
    });
    return supportDetail(auth, row);
  }

  @Get('requests/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SupportRequestDetailDTO> {
    return supportDetail(auth, await loadSupportRequest(auth, id));
  }

  /**
   * Status and severity. Workspace admins and operators may change either; the requester may resolve, close or reopen
   * their own request.
   */
  @Patch('requests/:id')
  @AllowViewer()
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateSupportRequestSchema) body: z.infer<typeof UpdateSupportRequestSchema>): Promise<SupportRequestDetailDTO> {
    const row = await loadSupportRequest(auth, id);
    const operator = isOperator(auth);
    const admin = row.workspaceId === auth.workspace.id && isAdminRole(auth.role);
    const requester = row.workspaceId === auth.workspace.id && row.createdBy === auth.user.id;
    if (!operator && !admin) {
      if (!requester) throw new ForbiddenException('You cannot change this request');
      if (body.severity !== undefined) throw new ForbiddenException('Only an admin or the support team can change the severity');
      if (body.status && !['resolved', 'closed', 'open'].includes(body.status)) throw new ForbiddenException('You can resolve, close or reopen your request');
    }
    const patch: Partial<typeof supportRequests.$inferInsert> = { updatedAt: new Date() };
    const changed: string[] = [];
    if (body.status && body.status !== row.status) {
      patch.status = body.status; changed.push('status');
      patch.resolvedAt = CLOSED.includes(body.status) ? new Date() : null;
    }
    if (body.severity && body.severity !== row.severity) {
      patch.severity = body.severity; changed.push('severity');
      if (!row.firstResponseAt) patch.responseDueAt = responseDue(row.supportTier as never, body.severity, row.createdAt);
    }
    if (!changed.length) return supportDetail(auth, row);
    const [fresh] = await getDb().update(supportRequests).set(patch).where(eq(supportRequests.id, row.id)).returning();
    await this.audit.log({ ...auth, workspace: operator && row.workspaceId !== auth.workspace.id ? { ...auth.workspace, id: row.workspaceId } : auth.workspace }, 'support.update',
      { type: 'support_request', id: row.id }, { fields: changed, status: fresh!.status, severity: fresh!.severity, byOperator: operator });
    await notifySupport(fresh!, {
      actorId: auth.user.id, kind: 'support.status', title: `${row.reference} is now ${fresh!.status.replace(/_/g, ' ')}`,
      body: changed.includes('severity') ? `Severity ${fresh!.severity}. ${row.subject}` : row.subject, toOperators: !operator,
    });
    return supportDetail(auth, fresh!);
  }

  @Post('requests/:id/comments')
  @HttpCode(201)
  @AllowViewer()
  async comment(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SupportCommentSchema) body: z.infer<typeof SupportCommentSchema>): Promise<SupportCommentDTO> {
    const row = await loadSupportRequest(auth, id);
    const operator = isOperator(auth);
    const db = getDb();
    const [c] = await db.insert(supportComments).values({
      requestId: row.id, authorId: auth.user.id, authorName: operator ? `${auth.user.name} (Support)` : auth.user.name, fromSupport: operator, body: body.body,
    }).returning();
    const patch: Partial<typeof supportRequests.$inferInsert> = { updatedAt: new Date() };
    if (operator) {
      if (!row.firstResponseAt) patch.firstResponseAt = new Date();
      if (row.status === 'open') patch.status = 'in_progress';
    } else if (row.status === 'waiting_on_customer' || CLOSED.includes(row.status as SupportStatus)) {
      patch.status = 'open'; patch.resolvedAt = null; // the customer replied: back to the support queue
    }
    const [fresh] = await db.update(supportRequests).set(patch).where(eq(supportRequests.id, row.id)).returning();
    await this.audit.log({ ...auth, workspace: { ...auth.workspace, id: row.workspaceId } }, 'support.comment', { type: 'support_request', id: row.id }, { byOperator: operator });
    await notifySupport(fresh!, {
      actorId: auth.user.id, kind: operator ? 'support.reply' : 'support.comment',
      title: operator ? `Support replied on ${row.reference}` : `${auth.user.name} commented on ${row.reference}`,
      body: body.body.slice(0, 300), toOperators: !operator,
    });
    return { id: c!.id, author: { id: auth.user.id, name: auth.user.name, email: auth.user.email }, authorName: c!.authorName, fromSupport: c!.fromSupport, body: c!.body, createdAt: c!.createdAt.toISOString() };
  }

  @Post('requests/:id/attachments')
  @HttpCode(201)
  @AllowViewer()
  @UseInterceptors(UPLOAD())
  async attach(@Auth() auth: AuthContext, @Param('id') id: string, @UploadedFiles() uploaded: Express.Multer.File[] | undefined): Promise<SupportRequestDetailDTO> {
    const row = await loadSupportRequest(auth, id);
    if (row.workspaceId !== auth.workspace.id) throw new ForbiddenException('Attach files from the customer workspace');
    const have = await supportAttachments(row.workspaceId, row.id);
    const atts = checkUploads(uploaded, have.length);
    if (!atts.length) throw new BadRequestException('Attach at least one file');
    await saveSupportFiles({ workspaceId: row.workspaceId, uploaderId: auth.user.id, requestId: row.id, uploaded: atts });
    await getDb().update(supportRequests).set({ updatedAt: new Date() }).where(eq(supportRequests.id, row.id));
    return supportDetail(auth, row);
  }

  @Get('requests/:id/attachments/:fileId')
  async download(@Auth() auth: AuthContext, @Param('id') id: string, @Param('fileId') fileId: string, @Res() res: Response): Promise<void> {
    const row = await loadSupportRequest(auth, id);
    assertUuid(fileId, 'Attachment');
    const [f] = await getDb().select({ id: files.id, name: files.name }).from(files)
      .where(and(eq(files.id, fileId), eq(files.workspaceId, row.workspaceId), sql`${files.metadata}->>'supportRequestId' = ${row.id}`)).limit(1);
    if (!f) throw new NotFoundException('Attachment not found');
    const content = await retrieval().readFileContent(f.id);
    await this.audit.log({ ...auth, workspace: { ...auth.workspace, id: row.workspaceId } }, 'support.attachment_download', { type: 'support_request', id: row.id }, { fileId: f.id });
    res.setHeader('Content-Type', content.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(content.name || f.name));
    res.setHeader('Content-Length', String(content.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(content.buffer);
  }

  // ───────────────────────── operator view ─────────────────────────

  /** Every workspace's requests (support operators only), active first then newest. */
  @Get('operator/requests')
  async operatorList(@Auth() auth: AuthContext, @ZQuery(SupportListQuerySchema) q: z.infer<typeof SupportListQuerySchema>): Promise<SupportRequestSummaryDTO[]> {
    if (!isOperator(auth)) throw new NotFoundException();
    const conds = [];
    if (q.status === 'active' || !q.status) conds.push(inArray(supportRequests.status, ACTIVE));
    else conds.push(eq(supportRequests.status, q.status));
    const rows: SupportRow[] = await getDb().select().from(supportRequests).where(and(...conds))
      .orderBy(sql`case ${supportRequests.severity} when 'S1' then 1 when 'S2' then 2 when 'S3' then 3 else 4 end`, desc(supportRequests.createdAt)).limit(500);
    return supportSummaries(rows);
  }
}
