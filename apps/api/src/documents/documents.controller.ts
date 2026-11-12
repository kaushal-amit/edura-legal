import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, NotFoundException, Param, Patch, Post,
  Query, Res, UnauthorizedException, UnprocessableEntityException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, desc, documentComments, documents, documentSnapshots, eq, getDb, ilike, matters, or, shares, users } from '@edura/db';
import {
  CreateDocumentCommentSchema, CreateDocumentSchema, CreateDocumentSnapshotSchema, DOCUMENT_IMPORT_MAX_BYTES, DocumentAiActionSchema,
  DocumentDraftSchema, DocumentListQuerySchema, documentUserColor, ShareSchema, UpdateDocumentCommentSchema, UpdateDocumentSchema,
  type DocNodeJSON, type DocumentAiResultDTO, type DocumentCommentDTO, type DocumentDetailDTO, type DocumentDraftDTO,
  type DocumentPermission, type DocumentSnapshotDetailDTO, type DocumentSnapshotDTO, type DocumentSummaryDTO, type DocumentTicketDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition, DOCX_MIME, slugify } from '../common/mappers.js';
import { wallScreenedIds } from '../common/screening.js';
import { AllowViewer, Auth, Public, type AuthContext } from '../common/types.js';
import { UploadSingle, uploadName } from '../common/uploads.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { commentAuthorFallback, DocumentsService, toCommentDTO, toSnapshotDTO, type DocumentRow } from './documents.service.js';
import { collabPublicUrl, isCollabServiceKey, readOnlyPermission, signTicket } from './ticket.js';
import { Feature } from '../common/features.js';

const MAX_LIST = 500;
const RES = 'document';
const like = (q: string) => `%${q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

@Feature('documents')
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly svc: DocumentsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  /** Project / matter links: the caller must be able to read the target. */
  private async targets(auth: AuthContext, projectId?: string | null, matterId?: string | null): Promise<{ projectId: string | null; matterId: string | null }> {
    if (projectId) await this.access.project(auth, projectId, 'view');
    if (matterId) {
      assertUuid(matterId, 'Matter');
      const [m] = await getDb().select().from(matters).where(and(eq(matters.id, matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
      if (!m) throw new NotFoundException('Matter not found');
      await this.access.resource(auth, 'matter', m.id, m.ownerId, 'view', 'Matter');
    }
    return { projectId: projectId ?? null, matterId: matterId ?? null };
  }

  private async reload(id: string, permission: DocumentPermission): Promise<DocumentDetailDTO> {
    const [d] = await getDb().select().from(documents).where(eq(documents.id, id));
    if (!d) throw new NotFoundException('Document not found');
    return this.svc.detail(d, permission);
  }

  // ───────────────────────── Documents ─────────────────────────

  @Get()
  async list(@Auth() auth: AuthContext, @ZQuery(DocumentListQuerySchema) q: z.infer<typeof DocumentListQuerySchema>): Promise<DocumentSummaryDTO[]> {
    const conds = [eq(documents.workspaceId, auth.workspace.id)];
    if (q.projectId) conds.push(eq(documents.projectId, q.projectId));
    if (q.matterId) conds.push(eq(documents.matterId, q.matterId));
    if (q.q?.trim()) conds.push(or(ilike(documents.title, like(q.q)), ilike(documents.contentText, like(q.q)))!);
    const screened = await wallScreenedIds(auth, 'document');
    const rows = (await getDb().select().from(documents).where(and(...conds)).orderBy(desc(documents.updatedAt)).limit(MAX_LIST))
      .filter((d) => !screened.has(d.id));
    return this.svc.summaries(await this.svc.visible(auth, rows));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateDocumentSchema) body: z.infer<typeof CreateDocumentSchema>): Promise<DocumentDetailDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create documents');
    const t = await this.targets(auth, body.projectId, body.matterId);
    const empty = ai().yDocFromContent([{ type: 'paragraph' }]);
    const [d] = await getDb().insert(documents).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, title: body.title, projectId: t.projectId, matterId: t.matterId,
      ydoc: ai().encodeYDoc(empty), contentText: '', version: 1,
    }).returning();
    await this.audit.log(auth, 'document.create', { type: RES, id: d!.id }, { projectId: t.projectId, matterId: t.matterId });
    return this.svc.detail(d!, 'owner');
  }

  /** Word import: a new document with tracked changes as suggestions and Word comments as threads. */
  @Post('import')
  @UseInterceptors(UploadSingle(DOCUMENT_IMPORT_MAX_BYTES))
  async import(
    @Auth() auth: AuthContext, @UploadedFile() file: Express.Multer.File | undefined,
    @Body() form: Record<string, string | undefined>,
  ): Promise<DocumentDetailDTO> {
    if (auth.role === 'guest') throw new ForbiddenException('Guests cannot create documents');
    if (!file) throw new BadRequestException("No file uploaded (multipart field 'file')");
    const name = uploadName(file);
    if (!/\.docx$/i.test(name)) throw new BadRequestException('Only Word (.docx) files can be imported');
    const t = await this.targets(auth, form.projectId || null, form.matterId || null);
    let imported: Awaited<ReturnType<ReturnType<typeof ai>['importDocumentDocx']>>;
    try {
      imported = await ai().importDocumentDocx(file.buffer, name);
    } catch (e) {
      throw new UnprocessableEntityException((e as Error).message || 'The document could not be read');
    }
    const title = (form.title?.trim() || imported.title).slice(0, 300);
    const db = getDb();
    const d = await db.transaction(async (tx) => {
      const [row] = await tx.insert(documents).values({
        workspaceId: auth.workspace.id, ownerId: auth.user.id, title, projectId: t.projectId, matterId: t.matterId,
        ydoc: imported.state, contentText: imported.text, version: 1, metadata: { importedFrom: name, suggestions: imported.suggestions },
      }).returning();
      // Word comments: roots first (with anchors), then replies pointing at their root.
      const idByKey = new Map<string, string>();
      const keys = new Set(imported.comments.map((c) => c.key));
      const isRoot = (c: (typeof imported.comments)[number]) => !c.parentKey || !keys.has(c.parentKey);
      for (const c of [...imported.comments.filter(isRoot), ...imported.comments.filter((x) => !isRoot(x))]) {
        const threadId = isRoot(c) ? null : idByKey.get(c.parentKey!) ?? null;
        const [cr] = await tx.insert(documentComments).values({
          documentId: row!.id, threadId, authorId: null, body: c.body.slice(0, 10_000),
          anchorStart: threadId ? null : c.anchorStart, anchorEnd: threadId ? null : c.anchorEnd, quote: threadId ? '' : c.quote,
          resolved: c.resolved, metadata: { importedAuthor: c.author, importedDate: c.date },
        }).returning({ id: documentComments.id });
        idByKey.set(c.key, cr!.id);
      }
      return row!;
    });
    await this.audit.log(auth, 'document.import', { type: RES, id: d.id }, { fileName: name, comments: imported.comments.length, suggestions: imported.suggestions });
    await this.svc.emitUpdated(d, d.version, 'import', true);
    return this.svc.detail(d, 'owner');
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DocumentDetailDTO> {
    const { doc, permission } = await this.svc.document(auth, id, 'view');
    return this.svc.detail(doc, permission);
  }

  /** The current content as ProseMirror JSON plus the text projection. */
  @Get(':id/content')
  async content(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ content: DocNodeJSON; text: string; version: number }> {
    const { doc } = await this.svc.document(auth, id, 'view');
    return { ...this.svc.contentOf(doc.ydoc), version: doc.version };
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateDocumentSchema) body: z.infer<typeof UpdateDocumentSchema>): Promise<DocumentDetailDTO> {
    const { doc, permission } = await this.svc.document(auth, id, 'edit');
    const patch: Partial<DocumentRow> = { updatedAt: new Date() };
    if (body.title !== undefined) patch.title = body.title;
    if (body.projectId !== undefined || body.matterId !== undefined) {
      // Re-linking changes who inherits access: owner (or admin) only.
      if (permission !== 'owner' && permission !== 'admin') throw new ForbiddenException('Only the owner can change what a document is linked to');
      const t = await this.targets(auth, body.projectId === undefined ? doc.projectId : body.projectId, body.matterId === undefined ? doc.matterId : body.matterId);
      patch.projectId = t.projectId;
      patch.matterId = t.matterId;
    }
    await getDb().update(documents).set(patch).where(eq(documents.id, id));
    await this.audit.log(auth, 'document.update', { type: RES, id }, { fields: Object.keys(body) });
    if (patch.projectId !== undefined) await this.svc.publishCollab({ type: 'reauth', documentId: id });
    return this.reload(id, permission as DocumentPermission);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { doc } = await this.svc.document(auth, id, 'owner');
    await getDb().delete(documents).where(eq(documents.id, id));
    await getDb().delete(shares).where(and(eq(shares.resourceType, 'document'), eq(shares.resourceId, id)));
    await this.svc.publishCollab({ type: 'deleted', documentId: id });
    await this.audit.log(auth, 'document.delete', { type: RES, id }, { title: doc.title });
  }

  @Post(':id/share')
  @HttpCode(204)
  async share(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ShareSchema) body: z.infer<typeof ShareSchema>): Promise<void> {
    await this.svc.document(auth, id, 'owner');
    const target = await this.access.share(auth, 'document', id, body.email, body.permission);
    await this.svc.publishCollab({ type: 'reauth', documentId: id });
    await this.audit.log(auth, 'document.share', { type: RES, id }, { sharedWith: target.id, permission: body.permission });
  }

  @Delete(':id/shares/:userId')
  @HttpCode(204)
  async unshare(@Auth() auth: AuthContext, @Param('id') id: string, @Param('userId') userId: string): Promise<void> {
    await this.svc.document(auth, id, 'owner');
    assertUuid(userId, 'Share');
    await getDb().delete(shares).where(and(eq(shares.resourceType, 'document'), eq(shares.resourceId, id), eq(shares.userId, userId)));
    await this.svc.publishCollab({ type: 'reauth', documentId: id });
    await this.audit.log(auth, 'document.share', { type: RES, id }, { revoked: userId });
  }

  // ───────────────────────── Collaboration ─────────────────────────

  /** A short-lived ticket for the collaboration server (read-only for view access). */
  @Post(':id/ticket')
  @AllowViewer()
  async ticket(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DocumentTicketDTO> {
    const { doc, permission: p } = await this.svc.document(auth, id, 'view');
    const permission: DocumentPermission = auth.role === 'viewer' ? 'view' : p as DocumentPermission;
    const { ticket, exp } = signTicket({ d: doc.id, u: auth.user.id, w: auth.workspace.id, s: auth.sessionId, p: permission });
    return {
      ticket, url: collabPublicUrl(), name: doc.id, permission, readOnly: readOnlyPermission(permission),
      expiresAt: new Date(exp * 1000).toISOString(),
      user: { id: auth.user.id, name: auth.user.name || auth.user.email, color: documentUserColor(auth.user.id) },
    };
  }

  /**
   * Called by the collaboration server (service key from SESSION_SECRET) on connect and periodically: the
   * current permission of the ticket's session on the document, or 403.
   */
  @Public()
  @Post('collab/authorize')
  @HttpCode(200)
  async collabAuthorize(
    @Headers('x-edura-collab-key') key: string | undefined,
    @Body() body: { documentId?: unknown; userId?: unknown; workspaceId?: unknown; sessionId?: unknown },
  ): Promise<{ permission: DocumentPermission; readOnly: boolean; user: { id: string; name: string } }> {
    if (!isCollabServiceKey(key)) throw new UnauthorizedException('Not authenticated');
    const f = (v: unknown) => (typeof v === 'string' && v.length <= 128 ? v : null);
    const documentId = f(body?.documentId); const userId = f(body?.userId); const workspaceId = f(body?.workspaceId); const sessionId = f(body?.sessionId);
    if (!documentId || !userId || !workspaceId || !sessionId) throw new BadRequestException('documentId, userId, workspaceId and sessionId are required');
    assertUuid(documentId, 'Document');
    const r = await this.svc.collabPermission({ documentId, userId, workspaceId, sessionId });
    if (!r) throw new ForbiddenException('No access to this document');
    const permission = r.permission as DocumentPermission;
    return { permission, readOnly: readOnlyPermission(permission), user: { id: r.auth.user.id, name: r.auth.user.name || r.auth.user.email } };
  }

  // ───────────────────────── Snapshots ─────────────────────────

  @Get(':id/snapshots')
  async listSnapshots(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DocumentSnapshotDTO[]> {
    await this.svc.document(auth, id, 'view');
    return this.svc.snapshots(id);
  }

  @Post(':id/snapshots')
  async createSnapshot(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateDocumentSnapshotSchema) body: z.infer<typeof CreateDocumentSnapshotSchema>): Promise<DocumentSnapshotDTO> {
    const { doc } = await this.svc.document(auth, id, 'edit');
    const next = (await this.svc.snapshots(id)).length + 1;
    const row = await this.svc.createSnapshot(auth, doc, body.label || `Version ${next}`);
    await this.audit.log(auth, 'document.update', { type: RES, id }, { snapshot: row.id, label: row.label });
    await this.svc.emitUpdated(doc, doc.version, 'snapshot', true);
    await this.svc.publishCollab({ type: 'stateless', documentId: id, payload: { type: 'snapshots' } });
    return toSnapshotDTO(row, auth.user.name, await this.svc.snapshotNumber(id, row.id));
  }

  @Get(':id/snapshots/:snapshotId')
  async getSnapshot(@Auth() auth: AuthContext, @Param('id') id: string, @Param('snapshotId') snapshotId: string): Promise<DocumentSnapshotDetailDTO> {
    await this.svc.document(auth, id, 'view');
    assertUuid(snapshotId, 'Snapshot');
    const [row] = await getDb().select({ s: documentSnapshots, name: users.name }).from(documentSnapshots)
      .leftJoin(users, eq(users.id, documentSnapshots.createdBy))
      .where(and(eq(documentSnapshots.id, snapshotId), eq(documentSnapshots.documentId, id))).limit(1);
    if (!row) throw new NotFoundException('Snapshot not found');
    return { ...toSnapshotDTO(row.s, row.name, await this.svc.snapshotNumber(id, row.s.id)), ...this.svc.contentOf(row.s.state) };
  }

  /**
   * Restore as a new version: the current state is snapshotted ("Before restore …"), then the snapshot's content
   * replaces the body as a new change (history is kept, nothing is rewound), live editors receive it at once.
   */
  @Post(':id/snapshots/:snapshotId/restore')
  async restore(@Auth() auth: AuthContext, @Param('id') id: string, @Param('snapshotId') snapshotId: string): Promise<DocumentDetailDTO> {
    const { doc, permission } = await this.svc.document(auth, id, 'edit');
    assertUuid(snapshotId, 'Snapshot');
    const [snap] = await getDb().select().from(documentSnapshots)
      .where(and(eq(documentSnapshots.id, snapshotId), eq(documentSnapshots.documentId, id))).limit(1);
    if (!snap) throw new NotFoundException('Snapshot not found');
    const label = snap.label || snap.createdAt.toISOString().slice(0, 16).replace('T', ' ');
    await this.svc.createSnapshot(auth, doc, `Before restore of "${label}"`.slice(0, 200));
    const content = this.svc.contentOf(snap.state).content.content ?? [];
    const { version } = await this.svc.mutate(id, (y) => { ai().replaceContent(y, content); });
    await this.audit.log(auth, 'document.restore', { type: RES, id }, { snapshot: snapshotId, version });
    await this.svc.emitUpdated(doc, version, 'restore', true);
    await this.svc.publishCollab({ type: 'stateless', documentId: id, payload: { type: 'snapshots' } });
    return this.reload(id, permission as DocumentPermission);
  }

  // ───────────────────────── Comments ─────────────────────────

  @Get(':id/comments')
  async listComments(@Auth() auth: AuthContext, @Param('id') id: string): Promise<DocumentCommentDTO[]> {
    await this.svc.document(auth, id, 'view');
    return this.svc.comments(id);
  }

  /** Anyone who can read the document may comment (viewers included). */
  @Post(':id/comments')
  @AllowViewer()
  async createComment(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateDocumentCommentSchema) body: z.infer<typeof CreateDocumentCommentSchema>): Promise<DocumentCommentDTO> {
    await this.svc.document(auth, id, 'view');
    const db = getDb();
    let threadId: string | null = null;
    if (body.threadId) {
      const [root] = await db.select().from(documentComments)
        .where(and(eq(documentComments.id, body.threadId), eq(documentComments.documentId, id))).limit(1);
      if (!root) throw new NotFoundException('Comment thread not found');
      threadId = root.threadId ?? root.id;
    } else if (!body.anchorStart || !body.anchorEnd) {
      throw new BadRequestException('A new comment thread needs an anchor (anchorStart and anchorEnd)');
    }
    const decode = (s?: string) => (s ? Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : null);
    const [row] = await db.insert(documentComments).values({
      documentId: id, threadId, authorId: auth.user.id, body: body.body,
      anchorStart: threadId ? null : decode(body.anchorStart), anchorEnd: threadId ? null : decode(body.anchorEnd),
      quote: threadId ? '' : body.quote,
    }).returning();
    if (threadId) await db.update(documentComments).set({ updatedAt: new Date() }).where(eq(documentComments.id, threadId));
    await this.audit.log(auth, 'document.comment', { type: RES, id }, { comment: row!.id, reply: !!threadId });
    await this.svc.publishCollab({ type: 'stateless', documentId: id, payload: { type: 'comments' } });
    return toCommentDTO(row!, auth.user.name);
  }

  /** Body: the author only. Resolve / reopen: the author or anyone with edit access. */
  @Patch(':id/comments/:commentId')
  @AllowViewer()
  async updateComment(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('commentId') commentId: string,
    @ZBody(UpdateDocumentCommentSchema) body: z.infer<typeof UpdateDocumentCommentSchema>,
  ): Promise<DocumentCommentDTO> {
    const { permission } = await this.svc.document(auth, id, 'view');
    assertUuid(commentId, 'Comment');
    const [c] = await getDb().select().from(documentComments)
      .where(and(eq(documentComments.id, commentId), eq(documentComments.documentId, id))).limit(1);
    if (!c) throw new NotFoundException('Comment not found');
    const mine = c.authorId === auth.user.id;
    const canEdit = permission !== 'view';
    if (body.body !== undefined && !mine) throw new ForbiddenException('Only the author can edit a comment');
    if (body.resolved !== undefined && !mine && !canEdit) throw new ForbiddenException('You cannot resolve this comment');
    if (body.resolved !== undefined && c.threadId) throw new BadRequestException('Resolve the thread, not a reply');
    const [row] = await getDb().update(documentComments).set({
      ...(body.body !== undefined ? { body: body.body } : {}),
      ...(body.resolved !== undefined ? { resolved: body.resolved } : {}),
      updatedAt: new Date(),
    }).where(eq(documentComments.id, commentId)).returning();
    await this.audit.log(auth, 'document.comment', { type: RES, id }, { comment: commentId, ...(body.resolved !== undefined ? { resolved: body.resolved } : { edited: true }) });
    await this.svc.publishCollab({ type: 'stateless', documentId: id, payload: { type: 'comments' } });
    const [author] = row!.authorId ? await getDb().select({ name: users.name }).from(users).where(eq(users.id, row!.authorId)).limit(1) : [];
    return toCommentDTO(row!, author?.name ?? commentAuthorFallback(row!));
  }

  @Delete(':id/comments/:commentId')
  @AllowViewer()
  @HttpCode(204)
  async deleteComment(@Auth() auth: AuthContext, @Param('id') id: string, @Param('commentId') commentId: string): Promise<void> {
    const { permission } = await this.svc.document(auth, id, 'view');
    assertUuid(commentId, 'Comment');
    const [c] = await getDb().select().from(documentComments)
      .where(and(eq(documentComments.id, commentId), eq(documentComments.documentId, id))).limit(1);
    if (!c) throw new NotFoundException('Comment not found');
    if (c.authorId !== auth.user.id && permission !== 'owner' && permission !== 'admin') throw new ForbiddenException('Only the author or the document owner can delete a comment');
    await getDb().delete(documentComments).where(or(eq(documentComments.id, commentId), eq(documentComments.threadId, commentId)));
    await this.audit.log(auth, 'document.comment', { type: RES, id }, { comment: commentId, deleted: true });
    await this.svc.publishCollab({ type: 'stateless', documentId: id, payload: { type: 'comments' } });
  }

  // ───────────────────────── Export ─────────────────────────

  @Get(':id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Query('comments') withComments: string | undefined, @Res() res: Response): Promise<void> {
    const { doc } = await this.svc.document(auth, id, 'view');
    const include = withComments !== '0' && withComments !== 'false';
    const rows = include
      ? await getDb().select({ c: documentComments, name: users.name }).from(documentComments)
        .leftJoin(users, eq(users.id, documentComments.authorId)).where(eq(documentComments.documentId, id)).orderBy(documentComments.createdAt)
      : [];
    const buf = await ai().exportDocumentDocx({
      title: doc.title, state: doc.ydoc,
      comments: rows.map(({ c, name }) => ({
        id: c.id, threadId: c.threadId, authorName: name ?? String((c.metadata as Record<string, unknown>)?.importedAuthor ?? 'Edura'),
        body: c.body, resolved: c.resolved, createdAt: c.createdAt, anchorStart: c.anchorStart, anchorEnd: c.anchorEnd,
      })),
    });
    await this.audit.log(auth, 'document.export', { type: RES, id }, { format: 'docx', comments: rows.length });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(doc.title, 'document')}.docx`));
    res.send(buf);
  }

  // ───────────────────────── AI ─────────────────────────

  /** Rewrite / shorten need edit access (the result goes into the document); explain needs view. */
  @Post(':id/ai')
  @AllowViewer()
  async aiAction(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(DocumentAiActionSchema) body: z.infer<typeof DocumentAiActionSchema>): Promise<DocumentAiResultDTO> {
    const need = body.action === 'explain' ? 'view' : 'edit';
    if (need === 'edit' && auth.role === 'viewer') throw new ForbiddenException('Viewers have read-only access');
    const { doc } = await this.svc.document(auth, id, need);
    const out = await ai().runDocumentAiAction({
      workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers,
      action: body.action, text: body.text, instructions: body.instructions, documentTitle: doc.title,
      context: doc.contentText.slice(0, 6000),
    });
    await this.audit.log(auth, 'document.ai', { type: RES, id }, { action: body.action, chars: body.text.length });
    return { action: body.action, text: out.text };
  }

  /** A cited draft from Vault sources the caller can read (defaults to the document's project). */
  @Post(':id/draft')
  async draft(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(DocumentDraftSchema) body: z.infer<typeof DocumentDraftSchema>): Promise<DocumentDraftDTO> {
    const { doc } = await this.svc.document(auth, id, 'edit');
    const projectIds = body.projectIds?.length ? body.projectIds : (!body.fileIds?.length && doc.projectId ? [doc.projectId] : []);
    const fileIds = body.fileIds ?? [];
    if (!projectIds.length && !fileIds.length) throw new BadRequestException('Choose a Vault project or files to draft from');
    for (const p of projectIds) await this.access.project(auth, p, 'view');
    await this.access.assertFiles(auth, fileIds);
    const out = await ai().draftDocumentSection({
      workspaceId: auth.workspace.id, userId: auth.user.id, allowed: auth.workspace.settings?.allowedModelTiers,
      prompt: body.prompt, projectIds, fileIds, documentTitle: doc.title, documentText: doc.contentText,
    });
    await this.audit.log(auth, 'document.ai', { type: RES, id }, { action: 'draft', projects: projectIds.length, files: fileIds.length, citations: out.citations.length });
    return { content: out.content, markdown: out.markdown, citations: out.citations };
  }
}
