import { ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { and, asc, eq, getDb, groups, memories, memoryGroupPolicies, memorySuggestions, messages } from '@edura/db';
import {
  AnalyzeTurnSchema, DEFAULT_WORKSPACE_SETTINGS, MemoryPolicyUpdateSchema, MemorySuggestionAcceptSchema,
  type MemoryDTO, type MemoryPolicyDTO, type MemorySuggestionDTO, type MessageMemoryDTO,
} from '@edura/shared';
import { assertUuid, AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { toMemoryDTO } from '../common/mappers.js';
import { Auth, isAdminRole, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

/**
 * Phase 7 F5: "Remember this?" cards, memory citations on messages, and admin on/off per user group.
 * The suggestion itself is produced after an Assist turn by `ai().analyzeAssistTurnMemory` (called from the Assist loop,
 * or from POST /analyze for clients that want to trigger it explicitly).
 */
@Controller('memory-p7')
export class MemoryP7Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private settings(auth: AuthContext) {
    return { ...DEFAULT_WORKSPACE_SETTINGS, ...(auth.workspace.settings ?? {}) };
  }

  private suggestionDTO(r: typeof memorySuggestions.$inferSelect): MemorySuggestionDTO {
    return {
      id: r.id, messageId: r.messageId, threadId: r.threadId, category: r.category as MemorySuggestionDTO['category'],
      content: r.content, reason: r.reason, status: r.status, createdAt: r.createdAt.toISOString(),
    };
  }

  /** Applied memories (citations) and the pending "Remember this?" card for one assistant message of a thread the caller can read. */
  @Get('messages/:messageId')
  async forMessage(@Auth() auth: AuthContext, @Param('messageId') messageId: string): Promise<MessageMemoryDTO> {
    assertUuid(messageId, 'Message');
    const [m] = await getDb().select({ id: messages.id, threadId: messages.threadId }).from(messages).where(eq(messages.id, messageId)).limit(1);
    if (!m) throw new NotFoundException('Message not found');
    await this.access.thread(auth, m.threadId, 'view');
    return ai().memoryForMessage(auth.workspace.id, auth.user.id, messageId);
  }

  /** Run the post-turn analysis for an assistant message (idempotent per message: a second call returns the stored result). */
  @Post('analyze')
  @HttpCode(200)
  async analyze(@Auth() auth: AuthContext, @ZBody(AnalyzeTurnSchema) body: z.infer<typeof AnalyzeTurnSchema>): Promise<MessageMemoryDTO> {
    const { thread } = await this.access.thread(auth, body.threadId, 'edit');
    const rows = await getDb().select().from(messages).where(eq(messages.threadId, thread.id)).orderBy(asc(messages.createdAt));
    const idx = rows.findIndex((r) => r.id === body.messageId);
    const answer = rows[idx];
    if (!answer || answer.role !== 'assistant') throw new NotFoundException('Message not found');
    const existing = await ai().memoryForMessage(auth.workspace.id, auth.user.id, answer.id);
    const [already] = await getDb().select({ id: memorySuggestions.id }).from(memorySuggestions).where(eq(memorySuggestions.messageId, answer.id)).limit(1);
    if (existing.applied.length || already) return existing;
    const question = [...rows.slice(0, idx)].reverse().find((r) => r.role === 'user');
    if (!question) return existing;
    const result = await ai().analyzeAssistTurnMemory({
      workspaceId: auth.workspace.id, userId: auth.user.id, threadId: thread.id, messageId: answer.id,
      question: question.content, answer: [answer.content, answer.draft ?? ''].join('\n\n'), settings: this.settings(auth),
    });
    if (result?.suggestion) await this.audit.log(auth, 'memory.suggest', { type: 'memory_suggestion', id: result.suggestion.id }, { category: result.suggestion.category });
    return result ?? existing;
  }

  @Get('suggestions')
  async pending(@Auth() auth: AuthContext): Promise<MemorySuggestionDTO[]> {
    return ai().pendingMemorySuggestions(auth.workspace.id, auth.user.id);
  }

  private async mine(auth: AuthContext, id: string) {
    assertUuid(id, 'Suggestion');
    const [row] = await getDb().select().from(memorySuggestions)
      .where(and(eq(memorySuggestions.id, id), eq(memorySuggestions.userId, auth.user.id), eq(memorySuggestions.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Suggestion not found');
    if (row.status !== 'pending') throw new ConflictException('This suggestion has already been answered');
    return row;
  }

  /** "Yes, remember": creates the memory (the user may have edited the wording or category). */
  @Post('suggestions/:id/accept')
  @HttpCode(200)
  async accept(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(MemorySuggestionAcceptSchema) body: z.infer<typeof MemorySuggestionAcceptSchema>): Promise<MemoryDTO> {
    const s = await this.mine(auth, id);
    if (!(await ai().memoryEnabledForUser(auth.workspace.id, auth.user.id, this.settings(auth)))) {
      throw new ForbiddenException('Memory is turned off for you');
    }
    const edited = (body.content && body.content.trim() !== s.content) || (body.category && body.category !== s.category);
    const db = getDb();
    const [mem] = await db.insert(memories).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, category: body.category ?? s.category,
      content: (body.content ?? s.content).trim(), source: edited ? 'user' : 'suggested',
    }).returning();
    await db.update(memorySuggestions).set({ status: 'accepted', memoryId: mem!.id, resolvedAt: new Date() }).where(eq(memorySuggestions.id, s.id));
    await this.audit.log(auth, 'memory.suggestion_accept', { type: 'memory', id: mem!.id }, { suggestionId: s.id, edited: !!edited });
    return toMemoryDTO(mem!);
  }

  @Post('suggestions/:id/dismiss')
  @HttpCode(204)
  async dismiss(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const s = await this.mine(auth, id);
    await getDb().update(memorySuggestions).set({ status: 'dismissed', resolvedAt: new Date() }).where(eq(memorySuggestions.id, s.id));
    await this.audit.log(auth, 'memory.suggestion_dismiss', { type: 'memory_suggestion', id: s.id });
  }

  // ───────────── admin: memory on/off per group ─────────────

  private async policy(auth: AuthContext): Promise<MemoryPolicyDTO> {
    const settings = this.settings(auth);
    const effectiveForMe = await ai().memoryEnabledForUser(auth.workspace.id, auth.user.id, settings);
    let list: MemoryPolicyDTO['groups'] = [];
    if (isAdminRole(auth.role)) {
      const db = getDb();
      const gs = await db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.workspaceId, auth.workspace.id)).orderBy(asc(groups.name));
      const rules = new Map((await db.select().from(memoryGroupPolicies).where(eq(memoryGroupPolicies.workspaceId, auth.workspace.id))).map((r) => [r.groupId, r.enabled]));
      list = gs.map((g) => ({ groupId: g.id, groupName: g.name, enabled: rules.get(g.id) ?? null }));
    }
    return { workspaceEnabled: !!settings.memoryEnabled, groups: list, effectiveForMe };
  }

  @Get('policy')
  getPolicy(@Auth() auth: AuthContext): Promise<MemoryPolicyDTO> {
    return this.policy(auth);
  }

  /** Admins: set (true / false) or clear (null) the memory rule of each listed group. */
  @Put('policy')
  @Roles('owner', 'admin')
  async setPolicy(@Auth() auth: AuthContext, @ZBody(MemoryPolicyUpdateSchema) body: z.infer<typeof MemoryPolicyUpdateSchema>): Promise<MemoryPolicyDTO> {
    const db = getDb();
    const ids = [...new Set(body.groups.map((g) => g.groupId))];
    const own = new Set((await db.select({ id: groups.id }).from(groups).where(eq(groups.workspaceId, auth.workspace.id))).map((g) => g.id));
    if (ids.some((i) => !own.has(i))) throw new NotFoundException('Group not found');
    for (const g of body.groups) {
      if (g.enabled === null) {
        await db.delete(memoryGroupPolicies).where(and(eq(memoryGroupPolicies.workspaceId, auth.workspace.id), eq(memoryGroupPolicies.groupId, g.groupId)));
      } else {
        await db.insert(memoryGroupPolicies).values({ workspaceId: auth.workspace.id, groupId: g.groupId, enabled: g.enabled, updatedBy: auth.user.id })
          .onConflictDoUpdate({ target: [memoryGroupPolicies.workspaceId, memoryGroupPolicies.groupId], set: { enabled: g.enabled, updatedBy: auth.user.id, updatedAt: new Date() } });
      }
    }
    await this.audit.log(auth, 'memory.policy_update', { type: 'workspace', id: auth.workspace.id }, { groups: body.groups.map((g) => ({ groupId: g.groupId, enabled: g.enabled })) });
    return this.policy(auth);
  }
}
