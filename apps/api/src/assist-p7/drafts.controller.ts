import {
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, asc, eq, folders, getDb, messages, threadDrafts, threads } from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  CreateThreadDraftSchema, SaveDraftToVaultSchema, UpdateThreadDraftSchema, type DraftEmail, type FileDTO, type ThreadDraftDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { DOCX_MIME, contentDisposition, iso, slugify, toFileDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type Row = typeof threadDrafts.$inferSelect;
const MAX_DRAFTS_PER_THREAD = 50;

/** A safe file name from a draft name (path and control characters removed). */
export function draftFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) || 'Draft';
}

/** Draft body for export: the email layout gets a header block (To / Cc / Subject) above the body. */
export function draftMarkdown(d: Pick<Row, 'layout' | 'body'> & { email: DraftEmail }): string {
  if (d.layout !== 'email') return d.body;
  const head = [
    d.email.to ? `**To:** ${d.email.to}` : null,
    d.email.cc ? `**Cc:** ${d.email.cc}` : null,
    `**Subject:** ${d.email.subject || '(no subject)'}`,
  ].filter(Boolean).join('  \n');
  return `${head}\n\n---\n\n${d.body}`;
}

/**
 * A9 — Drafts workspace: a thread holds several named drafts (document or email layout). Access follows the
 * thread: view to read and export, edit to create / change / delete. A draft can be saved to a Vault project as a
 * .docx; "Open as document" is done by the web app through the Phase 6 `/documents/import` route with this .docx.
 */
@Controller()
export class DraftsController {
  private readonly logger = new Logger('Drafts');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async gate(auth: AuthContext): Promise<void> {
    if (!(await ai().isAssistFeatureOn('drafts', auth.workspace.id, auth.user.id))) throw new ForbiddenException('Drafts are not enabled for your workspace');
  }

  private dto(r: Row): ThreadDraftDTO {
    const saved = (r.metadata as { savedFileIds?: string[] } | null)?.savedFileIds ?? [];
    return {
      id: r.id, threadId: r.threadId, name: r.name, layout: r.layout, body: r.body,
      email: { to: r.email?.to ?? '', cc: r.email?.cc ?? '', subject: r.email?.subject ?? '' },
      sourceMessageId: r.sourceMessageId, ownerId: r.ownerId, savedFileIds: saved, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    };
  }

  private async load(auth: AuthContext, id: string, need: 'view' | 'edit'): Promise<Row> {
    assertUuid(id, 'Draft');
    const [row] = await getDb().select().from(threadDrafts)
      .where(and(eq(threadDrafts.id, id), eq(threadDrafts.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Draft not found');
    // 404 (not 403) when the thread itself is invisible.
    const viaThread = await this.access.thread(auth, row.threadId, 'view').catch(() => null);
    if (!viaThread) throw new NotFoundException('Draft not found');
    if (need === 'edit') await this.access.thread(auth, row.threadId, 'edit');
    return row;
  }

  @Get('threads/:id/drafts')
  async list(@Auth() auth: AuthContext, @Param('id') threadId: string): Promise<ThreadDraftDTO[]> {
    await this.gate(auth);
    await this.access.thread(auth, threadId, 'view');
    const rows = await getDb().select().from(threadDrafts).where(eq(threadDrafts.threadId, threadId)).orderBy(asc(threadDrafts.createdAt));
    return rows.map((r) => this.dto(r));
  }

  @Post('threads/:id/drafts')
  async create(
    @Auth() auth: AuthContext, @Param('id') threadId: string, @ZBody(CreateThreadDraftSchema) body: z.infer<typeof CreateThreadDraftSchema>,
  ): Promise<ThreadDraftDTO> {
    await this.gate(auth);
    await this.access.thread(auth, threadId, 'edit');
    const db = getDb();
    const existing = await db.select({ id: threadDrafts.id }).from(threadDrafts).where(eq(threadDrafts.threadId, threadId));
    if (existing.length >= MAX_DRAFTS_PER_THREAD) throw new BadRequestException(`A thread can hold at most ${MAX_DRAFTS_PER_THREAD} drafts`);
    let text = body.body;
    if (body.fromMessageId) {
      const [m] = await db.select().from(messages)
        .where(and(eq(messages.id, body.fromMessageId), eq(messages.threadId, threadId), eq(messages.role, 'assistant'))).limit(1);
      if (!m) throw new NotFoundException('Message not found in this thread');
      if (!text.trim()) text = m.draft?.trim() ? m.draft : m.content;
    }
    const [row] = await db.insert(threadDrafts).values({
      workspaceId: auth.workspace.id, threadId, ownerId: auth.user.id, name: body.name, layout: body.layout, body: text,
      email: body.email ?? { to: '', cc: '', subject: body.layout === 'email' ? body.name : '' },
      sourceMessageId: body.fromMessageId ?? null,
    }).returning();
    await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, threadId));
    await this.audit.log(auth, 'assist.draft_create', { type: 'thread', id: threadId }, { draftId: row!.id, layout: body.layout });
    return this.dto(row!);
  }

  @Get('drafts/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ThreadDraftDTO> {
    await this.gate(auth);
    return this.dto(await this.load(auth, id, 'view'));
  }

  @Patch('drafts/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateThreadDraftSchema) body: z.infer<typeof UpdateThreadDraftSchema>): Promise<ThreadDraftDTO> {
    await this.gate(auth);
    const row = await this.load(auth, id, 'edit');
    const [updated] = await getDb().update(threadDrafts).set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.layout !== undefined ? { layout: body.layout } : {}),
      ...(body.body !== undefined ? { body: body.body } : {}),
      ...(body.email !== undefined ? { email: body.email } : {}),
      updatedAt: new Date(),
    }).where(eq(threadDrafts.id, row.id)).returning();
    await this.audit.log(auth, 'assist.draft_update', { type: 'thread', id: row.threadId }, { draftId: row.id, fields: Object.keys(body) });
    return this.dto(updated!);
  }

  @Delete('drafts/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await this.gate(auth);
    const row = await this.load(auth, id, 'edit');
    await getDb().delete(threadDrafts).where(eq(threadDrafts.id, row.id));
    await this.audit.log(auth, 'assist.draft_delete', { type: 'thread', id: row.threadId }, { draftId: row.id });
  }

  private async docx(auth: AuthContext, row: Row): Promise<Buffer> {
    const markdown = await ai().dlpFilterExport(auth.workspace.id, auth.user.id, draftMarkdown(this.dto(row)), 'thread');
    return ai().markdownToDocx({ title: row.layout === 'email' ? (row.email?.subject || row.name) : row.name, markdown, citations: [], includeCitations: false });
  }

  /** .docx download (also used by the web app to open the draft as a collaborative document). */
  @Get('drafts/:id/docx')
  async download(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    await this.gate(auth);
    const row = await this.load(auth, id, 'view');
    if (auth.workspace.settings?.blockDownloadsForViewers && auth.role === 'viewer') throw new ForbiddenException('Downloads are disabled for viewers');
    const buffer = await this.docx(auth, row);
    await this.audit.log(auth, 'thread.export', { type: 'thread', id: row.threadId }, { draftId: row.id });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(row.name, 'draft')}.docx`));
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }

  @Post('drafts/:id/save-to-vault')
  async saveToVault(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SaveDraftToVaultSchema) body: z.infer<typeof SaveDraftToVaultSchema>): Promise<FileDTO> {
    await this.gate(auth);
    const row = await this.load(auth, id, 'view');
    await this.access.project(auth, body.projectId, 'edit');
    if (body.folderId) {
      const [f] = await getDb().select({ id: folders.id }).from(folders).where(and(eq(folders.id, body.folderId), eq(folders.projectId, body.projectId))).limit(1);
      if (!f) throw new NotFoundException('Folder not found in this project');
    }
    const saved = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId: body.projectId, folderId: body.folderId ?? null, threadId: null,
      name: `${draftFileName(row.name)}.docx`, mimeType: DOCX_MIME, buffer: await this.docx(auth, row),
    });
    await enqueueIngest({ fileId: saved.id }).catch((err: Error) => this.logger.error(`enqueue ingest ${saved.id}: ${err.message}`));
    const meta = (row.metadata ?? {}) as { savedFileIds?: string[] };
    await getDb().update(threadDrafts).set({ metadata: { ...meta, savedFileIds: [...(meta.savedFileIds ?? []), saved.id] } }).where(eq(threadDrafts.id, row.id));
    await this.audit.log(auth, 'assist.draft_save', { type: 'thread', id: row.threadId }, { draftId: row.id, projectId: body.projectId, fileId: saved.id });
    return toFileDTO(saved);
  }
}
