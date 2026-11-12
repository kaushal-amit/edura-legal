import {
  BadRequestException, Controller, Delete, Get, HttpCode, Logger, NotFoundException, Param, Patch, Post, Query, Req, Res,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, count, desc, eq, files, getDb, ilike, inArray, messages, or, shares, threads,
} from '@edura/db';
import {
  CreateThreadSchema, renumberCitations, SendMessageP7Schema, ShareSchema,
  type FileDTO, type SendMessageP7Input, type StreamEvent, type ThreadDetailDTO, type ThreadSummaryDTO,
} from '@edura/shared';
import { assertClientMatterGate } from '../vault-p7/gate.js';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, retrieval } from '../common/lazy.js';
import { DOCX_MIME, contentDisposition, iso, slugify, toFileDTO, toMessageDTO } from '../common/mappers.js';
import { spaceGrantedIds, wallScreenedIds } from '../common/screening.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { UploadFiles, storeUploads } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';

const UpdateThreadSchema = z.object({ title: z.string().trim().min(1).max(200) });
const SaveDraftSchema = z.object({ draft: z.string().max(500_000) });
type ThreadRow = typeof threads.$inferSelect;

const summary = (t: ThreadRow, shared: boolean): ThreadSummaryDTO => ({
  id: t.id, title: t.title, updatedAt: iso(t.updatedAt), ownerId: t.ownerId, shared,
});

@Controller('threads')
export class ThreadsController {
  private readonly logger = new Logger('Threads');

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async detail(auth: AuthContext, id: string): Promise<ThreadDetailDTO> {
    const { thread, permission } = await this.access.thread(auth, id, 'view');
    const db = getDb();
    const [msgs, loose, sharedSet] = await Promise.all([
      db.select().from(messages).where(eq(messages.threadId, id)).orderBy(asc(messages.createdAt)),
      db.select().from(files).where(and(eq(files.threadId, id), eq(files.workspaceId, auth.workspace.id))).orderBy(asc(files.createdAt)),
      this.access.idsWithShares('thread', [id]),
    ]);
    return {
      ...summary(thread, sharedSet.has(id)),
      context: thread.context ?? null,
      messages: msgs.map(toMessageDTO),
      files: loose.map(toFileDTO),
      permission: permission === 'admin' ? 'owner' : permission,
    };
  }

  @Get()
  async list(@Auth() auth: AuthContext, @Query('q') q?: string): Promise<ThreadSummaryDTO[]> {
    // Phase 2: include threads granted through approved space shares; hide walled threads.
    const sharedIds = [...new Set([...await this.access.sharedIds(auth, 'thread'), ...(await spaceGrantedIds(auth, 'thread')).keys()])];
    const walled = await wallScreenedIds(auth, 'thread');
    const mine = sharedIds.length
      ? or(eq(threads.ownerId, auth.user.id), inArray(threads.id, sharedIds))
      : eq(threads.ownerId, auth.user.id);
    const term = typeof q === 'string' ? q.trim() : '';
    const rows = await getDb().select().from(threads)
      .where(and(
        eq(threads.workspaceId, auth.workspace.id),
        mine,
        term ? ilike(threads.title, `%${term.replace(/[\\%_]/g, '\\$&')}%`) : undefined,
      ))
      .orderBy(desc(threads.updatedAt))
      .limit(500);
    const sharedSet = await this.access.idsWithShares('thread', rows.map((r) => r.id));
    return rows.filter((r) => !walled.has(r.id)).map((r) => summary(r, sharedSet.has(r.id)));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateThreadSchema) body: z.infer<typeof CreateThreadSchema>): Promise<ThreadDetailDTO> {
    const title = body.title?.trim();
    const [thread] = await getDb().insert(threads)
      .values({ workspaceId: auth.workspace.id, ownerId: auth.user.id, ...(title ? { title } : {}) })
      .returning();
    await this.audit.log(auth, 'thread.create', { type: 'thread', id: thread!.id });
    return this.detail(auth, thread!.id);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ThreadDetailDTO> {
    return this.detail(auth, id);
  }

  @Patch(':id')
  async rename(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateThreadSchema) body: z.infer<typeof UpdateThreadSchema>,
  ): Promise<ThreadSummaryDTO> {
    await this.access.thread(auth, id, 'edit');
    const [row] = await getDb().update(threads).set({ title: body.title, updatedAt: new Date() })
      .where(eq(threads.id, id)).returning();
    await this.audit.log(auth, 'thread.create', { type: 'thread', id }, { op: 'rename', title: body.title });
    const sharedSet = await this.access.idsWithShares('thread', [id]);
    return summary(row!, sharedSet.has(id));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    await this.access.thread(auth, id, 'owner');
    const db = getDb();
    const loose = await db.select({ id: files.id }).from(files).where(eq(files.threadId, id));
    for (const f of loose) {
      await retrieval().deleteFile(f.id).catch((err: Error) => this.logger.warn(`delete file ${f.id}: ${err.message}`));
    }
    await db.delete(shares).where(and(eq(shares.resourceType, 'thread'), eq(shares.resourceId, id)));
    await db.delete(threads).where(eq(threads.id, id));
    await this.audit.log(auth, 'thread.delete', { type: 'thread', id });
  }

  /** Save the user's edits to an assistant draft (markdown with [[c:n]] markers); export then uses it. */
  @Patch(':id/messages/:messageId/draft')
  @HttpCode(204)
  async saveDraft(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('messageId') messageId: string,
    @ZBody(SaveDraftSchema) body: z.infer<typeof SaveDraftSchema>,
  ): Promise<void> {
    await this.access.thread(auth, id, 'edit');
    assertUuid(messageId);
    const db = getDb();
    const [row] = await db.update(messages).set({ draft: body.draft })
      .where(and(eq(messages.id, messageId), eq(messages.threadId, id), eq(messages.role, 'assistant')))
      .returning({ id: messages.id });
    if (!row) throw new NotFoundException('Draft not found');
    await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, id));
    await this.audit.log(auth, 'thread.message', { type: 'thread', id }, { op: 'draft_edit', messageId });
  }

  /** SSE: persists the user message, runs the assist turn, titles the thread on its first turn. */
  @Post(':id/messages')
  async send(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(SendMessageP7Schema) input: SendMessageP7Input,
    @Req() req: Request, @Res() res: Response,
  ): Promise<void> {
    const { thread } = await this.access.thread(auth, id, 'edit');
    await assertClientMatterGate(auth, id); // Phase 7: client-matter number / client AI policy, before the first query
    await this.access.assertContext(auth, input.context);
    // Phase 7 (A6): web search can be switched off by the workspace's feature controls.
    if (input.context.sources.includes('web') && !(await ai().isAssistFeatureOn('web_search', auth.workspace.id, auth.user.id))) {
      throw new BadRequestException('Web search is not enabled for your workspace');
    }
    const db = getDb();
    const [prior] = await db.select({ n: count() }).from(messages).where(eq(messages.threadId, id));
    const isFirstTurn = (prior?.n ?? 0) === 0;

    const [userMessage] = await db.insert(messages)
      .values({ threadId: id, role: 'user', content: input.content, context: input.context })
      .returning();
    await db.update(threads).set({ context: input.context, updatedAt: new Date() }).where(eq(threads.id, id));
    await this.audit.log(auth, 'thread.message', { type: 'thread', id }, {
      messageId: userMessage!.id, mode: input.mode, modelTier: input.modelTier ?? null,
      sources: input.context.sources, projectIds: input.context.projectIds, fileCount: input.context.fileIds.length,
      // Phase 7: Assist options (writing style, chosen model, saved filters, help mode).
      ...(input.assist ? { assist: input.assist } : {}),
    });

    const stream = this.sse.open(req, res);
    const emit = (e: StreamEvent): void => stream.send(e);

    // Title the thread from its first message, without holding up the answer.
    const titled = isFirstTurn && thread.title === 'New thread'
      ? ai().generateThreadTitle(input.content)
          .then(async (title: string) => {
            const clean = title.trim().slice(0, 200);
            if (clean) await db.update(threads).set({ title: clean }).where(eq(threads.id, id));
          })
          .catch((err: Error) => this.logger.warn(`title generation failed: ${err.message}`))
      : Promise.resolve();

    try {
      await ai().runAssistTurn({
        workspaceId: auth.workspace.id, userId: auth.user.id, threadId: id,
        userMessageId: userMessage!.id, input, emit, signal: stream.signal,
        confirmConnectorCalls: true, // Phase 8 — S: confirm-required connector tools pause for a confirm card
      });
    } catch (err) {
      if (!stream.signal.aborted) {
        this.logger.error(`assist turn failed: ${(err as Error).stack ?? err}`);
        stream.send({ type: 'error', message: 'The assistant could not complete this request. Please try again.' });
      }
    } finally {
      await titled;
      await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, id)).catch(() => undefined);
      stream.close();
    }
  }

  @Post(':id/files')
  @UseInterceptors(UploadFiles())
  async upload(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[],
  ): Promise<FileDTO[]> {
    await this.access.thread(auth, id, 'edit');
    const saved = await storeUploads(auth, uploaded, { threadId: id });
    for (const f of saved) {
      await this.audit.log(auth, 'file.upload', { type: 'file', id: f.id }, { name: f.name, sizeBytes: f.sizeBytes, threadId: id });
    }
    return saved.map(toFileDTO);
  }

  /** .docx of an assistant message (latest by default); the draft body is used when there is one. */
  @Get(':id/export')
  async export(
    @Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response,
    @Query('messageId') messageId?: string, @Query('citations') citations?: string,
  ): Promise<void> {
    const { thread } = await this.access.thread(auth, id, 'view');
    const db = getDb();
    const where = messageId
      ? and(eq(messages.threadId, id), eq(messages.id, assertUuid(messageId, 'Message')))
      : and(eq(messages.threadId, id), eq(messages.role, 'assistant'));
    const [message] = await db.select().from(messages).where(where).orderBy(desc(messages.createdAt)).limit(1);
    if (!message) throw new NotFoundException('No message to export');

    const includeCitations = citations === '1' || citations === 'true';
    const title = message.draftTitle?.trim() || thread.title;
    // Same 1..n numbering (first appearance) as the chips in the app.
    const numbered = renumberCitations([message.content, message.draft ?? ''], message.citations ?? []);
    const body = message.draft?.trim() ? numbered.texts[1]! : numbered.texts[0]!;
    const buffer = await ai().markdownToDocx({
      title, markdown: await ai().dlpFilterExport(auth.workspace.id, auth.user.id, body, 'thread'),
      citations: numbered.citations, includeCitations,
    });
    await this.audit.log(auth, 'thread.export', { type: 'thread', id }, { messageId: message.id, includeCitations });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(title, 'thread')}.docx`));
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }

  @Post(':id/share')
  @HttpCode(204)
  async share(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ShareSchema) body: z.infer<typeof ShareSchema>,
  ): Promise<void> {
    await this.access.thread(auth, id, 'owner');
    const target = await this.access.share(auth, 'thread', id, body.email, body.permission);
    await this.audit.log(auth, 'thread.share', { type: 'thread', id }, { sharedWith: target.id, permission: body.permission });
  }
}
