import { Get, HttpCode, HttpException, Logger, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z as z4 } from 'zod/v4';
import { and, count, eq, getDb, messages, threads } from '@edura/db';
import {
  V1Ask, V1CreateThread, type SendMessageInput, type StreamEvent, type V1AssistAnswerDTO, type V1StreamEvent, type V1ThreadDTO,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { toMessageDTO } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { Scope } from './api-key.guard.js';
import { errorType } from './v1-exception.filter.js';
import { Internal, V1Controller } from './v1.common.js';
import { v1Citation, v1Message } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

const EMPTY = { sources: [], projectIds: [], fileIds: [] };

@V1Controller('threads')
export class V1AssistController {
  private readonly logger = new Logger('PublicApi.Assist');

  constructor(
    private readonly internal: Internal,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async thread(auth: AuthContext, id: string): Promise<V1ThreadDTO> {
    const t = await this.internal.threads.get(auth, id);
    return { id: t.id, title: t.title, updatedAt: t.updatedAt, messages: t.messages.map(v1Message) };
  }

  @Post()
  @HttpCode(201)
  @Scope('assist')
  async create(@Auth() auth: AuthContext, @V1Body(V1CreateThread) body: z4.infer<typeof V1CreateThread>): Promise<V1ThreadDTO> {
    const t = await this.internal.threads.create(auth, { title: body.title });
    return this.thread(auth, t.id);
  }

  @Get(':id')
  @Scope('assist')
  get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<V1ThreadDTO> {
    return this.thread(auth, id);
  }

  /** Same flow as the web thread view (POST /api/threads/:id/messages), JSON or SSE. */
  @Post(':id/messages')
  @Scope('assist')
  async ask(
    @Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1Ask) body: z4.infer<typeof V1Ask>,
    @Req() req: Request, @Res() res: Response,
  ): Promise<void> {
    const input: SendMessageInput = {
      content: body.content, context: body.context ?? EMPTY, mode: body.mode, ...(body.modelTier ? { modelTier: body.modelTier } : {}),
    };
    const { thread } = await this.access.thread(auth, id, 'edit');
    await this.access.assertContext(auth, input.context);
    const db = getDb();
    const [prior] = await db.select({ n: count() }).from(messages).where(eq(messages.threadId, id));
    const [userMessage] = await db.insert(messages).values({ threadId: id, role: 'user', content: input.content, context: input.context }).returning();
    await db.update(threads).set({ context: input.context, updatedAt: new Date() }).where(eq(threads.id, id));
    await this.audit.log(auth, 'thread.message', { type: 'thread', id }, {
      messageId: userMessage!.id, mode: input.mode, modelTier: input.modelTier ?? null, via: 'api',
      sources: input.context.sources, projectIds: input.context.projectIds, fileCount: input.context.fileIds.length,
    });
    const titled = (prior?.n ?? 0) === 0 && thread.title === 'New thread'
      ? ai().generateThreadTitle(input.content)
        .then(async (title: string) => { const clean = title.trim().slice(0, 200); if (clean) await db.update(threads).set({ title: clean }).where(eq(threads.id, id)); })
        .catch((err: Error) => this.logger.warn(`title generation failed: ${err.message}`))
      : Promise.resolve();

    const loadMessage = async (messageId: string) => {
      const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.threadId, id))).limit(1);
      if (!m) throw new NotFoundException('The answer could not be found');
      return v1Message(toMessageDTO(m));
    };

    if (!body.stream) {
      let failure: string | null = null;
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      try {
        const { messageId } = await ai().runAssistTurn({
          workspaceId: auth.workspace.id, userId: auth.user.id, threadId: id, userMessageId: userMessage!.id, input,
          emit: (e: StreamEvent) => { if (e.type === 'error') failure = e.message; }, signal: controller.signal,
        });
        const message = await loadMessage(messageId);
        const out: V1AssistAnswerDTO = { threadId: id, message };
        res.status(200).json(out);
      } catch (err) {
        if (err instanceof HttpException || typeof (err as { status?: unknown }).status === 'number') throw err;
        this.logger.error(`assist turn failed: ${(err as Error).stack ?? err}`);
        throw new HttpException({ message: failure ?? 'The assistant could not complete this request. Please try again.' }, 502);
      } finally {
        await titled;
        await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, id)).catch(() => undefined);
      }
      return;
    }

    const stream = this.sse.open(req, res);
    const send = (e: V1StreamEvent) => stream.send(e as unknown as Record<string, unknown>);
    try {
      const { messageId } = await ai().runAssistTurn({
        workspaceId: auth.workspace.id, userId: auth.user.id, threadId: id, userMessageId: userMessage!.id, input, signal: stream.signal,
        emit: (e: StreamEvent) => {
          switch (e.type) {
            case 'message.start': send({ type: 'message.start', messageId: e.messageId }); break;
            case 'status': send({ type: 'status', label: e.label }); break;
            case 'text.delta': send({ type: 'text.delta', text: e.text }); break;
            case 'citation': send({ type: 'citation', citation: v1Citation(e.citation) }); break;
            case 'error': send({ type: 'error', error: { type: 'api_error', message: e.message } }); break;
            default: break; // tool calls, drafts and plans are internal detail
          }
        },
      });
      if (!stream.signal.aborted) send({ type: 'message.done', message: await loadMessage(messageId) });
    } catch (err) {
      if (!stream.signal.aborted) {
        const status = typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 500;
        if (status >= 500) this.logger.error(`assist turn failed: ${(err as Error).stack ?? err}`);
        send({ type: 'error', error: { type: errorType(status), message: status < 500 ? (err as Error).message : 'The assistant could not complete this request. Please try again.' } });
      }
    } finally {
      await titled;
      await db.update(threads).set({ updatedAt: new Date() }).where(eq(threads.id, id)).catch(() => undefined);
      stream.close();
    }
  }
}
