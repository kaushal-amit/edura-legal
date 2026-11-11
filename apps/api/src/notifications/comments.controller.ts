import { Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, comments, contractFindings, contracts, eq, getDb, inArray, memberships, spaceMembers, spaces, sql, users,
} from '@edura/db';
import {
  CommentQuerySchema, CreateCommentSchema, commentResourceLink, parseCommentMentions,
  type CommentDTO, type CommentResourceType,
} from '@edura/shared';
import { AccessService, assertUuid, type Need } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { wallBlocks } from '../common/screening.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { MattersService } from '../matters/matters.service.js';
import { sendNotification } from './notifier.js';

export interface CommentParent { link: string; label: string }

/**
 * Resolves the parent of a comment and checks the caller's access to it:
 * task → its matter; matter → matter; contract → contract; finding → its contract; space → space membership.
 * Throws 404 when the parent is missing or not visible.
 */
@Injectable()
export class CommentAccess {
  constructor(private readonly access: AccessService, private readonly matters: MattersService) {}

  async parent(auth: AuthContext, type: CommentResourceType, id: string, need: Need = 'view'): Promise<CommentParent> {
    assertUuid(id, 'Resource');
    const db = getDb();
    switch (type) {
      case 'task': {
        const { task, matter } = await this.matters.task(auth, id);
        return { link: commentResourceLink('task', task.id, matter.id), label: `${task.title} (${matter.name})` };
      }
      case 'matter': {
        const { matter } = await this.matters.matter(auth, id, need);
        return { link: commentResourceLink('matter', matter.id), label: matter.name };
      }
      case 'contract': {
        const [c] = await db.select({ id: contracts.id, ownerId: contracts.ownerId, title: contracts.title }).from(contracts)
          .where(and(eq(contracts.id, id), eq(contracts.workspaceId, auth.workspace.id))).limit(1);
        if (!c) throw new NotFoundException('Contract not found');
        await this.access.resource(auth, 'contract', c.id, c.ownerId, need, 'Contract');
        return { link: commentResourceLink('contract', c.id), label: c.title };
      }
      case 'finding': {
        const [f] = await db.select({ id: contractFindings.id, ruleTitle: contractFindings.ruleTitle, contractId: contracts.id, ownerId: contracts.ownerId, title: contracts.title })
          .from(contractFindings).innerJoin(contracts, eq(contracts.id, contractFindings.contractId))
          .where(and(eq(contractFindings.id, id), eq(contracts.workspaceId, auth.workspace.id))).limit(1);
        if (!f) throw new NotFoundException('Finding not found');
        await this.access.resource(auth, 'contract', f.contractId, f.ownerId, need, 'Contract');
        return { link: commentResourceLink('finding', f.id, f.contractId), label: `${f.ruleTitle} (${f.title})` };
      }
      case 'space': {
        const [s] = await db.select({ id: spaces.id, ownerId: spaces.ownerId, name: spaces.name }).from(spaces)
          .where(and(eq(spaces.id, id), eq(spaces.workspaceId, auth.workspace.id))).limit(1);
        if (!s) throw new NotFoundException('Space not found');
        const [member] = await db.select({ role: spaceMembers.role }).from(spaceMembers)
          .where(and(eq(spaceMembers.spaceId, s.id), eq(spaceMembers.userId, auth.user.id))).limit(1);
        if (member) {
          if (await wallBlocks(auth, 'space', s.id)) throw new NotFoundException('Space not found');
        } else {
          await this.access.resource(auth, 'space', s.id, s.ownerId, need, 'Space');
        }
        return { link: commentResourceLink('space', s.id), label: s.name };
      }
    }
  }
}

function toCommentDTO(c: typeof comments.$inferSelect, author: { id: string; name: string; email: string } | undefined, me: string): CommentDTO {
  return {
    id: c.id, resourceType: c.resourceType as CommentResourceType, resourceId: c.resourceId, body: c.body,
    author: author ?? { id: c.authorId, name: 'Unknown', email: '' }, mine: c.authorId === me, createdAt: c.createdAt.toISOString(),
  };
}

@Controller('comments')
export class CommentsController {
  constructor(private readonly parents: CommentAccess, private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @ZQuery(CommentQuerySchema) q: z.infer<typeof CommentQuerySchema>): Promise<CommentDTO[]> {
    await this.parents.parent(auth, q.resourceType, q.resourceId, 'view');
    const rows = await getDb().select({ c: comments, author: { id: users.id, name: users.name, email: users.email } })
      .from(comments).leftJoin(users, eq(users.id, comments.authorId))
      .where(and(eq(comments.workspaceId, auth.workspace.id), eq(comments.resourceType, q.resourceType), eq(comments.resourceId, q.resourceId)))
      .orderBy(asc(comments.createdAt)).limit(500);
    return rows.map((r) => toCommentDTO(r.c, r.author ?? undefined, auth.user.id));
  }

  /** Anyone who can view the parent may comment. `@email` mentions notify mentioned members who can access it. */
  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateCommentSchema) body: z.infer<typeof CreateCommentSchema>): Promise<CommentDTO> {
    const parent = await this.parents.parent(auth, body.resourceType, body.resourceId, 'view');
    const db = getDb();
    const [c] = await db.insert(comments).values({
      workspaceId: auth.workspace.id, resourceType: body.resourceType, resourceId: body.resourceId, authorId: auth.user.id, body: body.body,
    }).returning();
    const mentioned = await this.notifyMentions(auth, body.resourceType, body.resourceId, body.body, parent);
    await this.audit.log(auth, 'comment.create', { type: body.resourceType, id: body.resourceId }, { commentId: c!.id, mentions: mentioned.length });
    return toCommentDTO(c!, { id: auth.user.id, name: auth.user.name, email: auth.user.email }, auth.user.id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Comment');
    const db = getDb();
    const [c] = await db.select().from(comments).where(and(eq(comments.id, id), eq(comments.workspaceId, auth.workspace.id))).limit(1);
    if (!c) throw new NotFoundException('Comment not found');
    await this.parents.parent(auth, c.resourceType as CommentResourceType, c.resourceId, 'view');
    if (c.authorId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('You can only delete your own comments');
    await db.delete(comments).where(eq(comments.id, id));
    await this.audit.log(auth, 'comment.create', { type: c.resourceType, id: c.resourceId }, { op: 'delete', commentId: id });
  }

  /** Notifies mentioned workspace members who can access the parent (checked as that user). Returns their ids. */
  private async notifyMentions(auth: AuthContext, type: CommentResourceType, id: string, body: string, parent: CommentParent): Promise<string[]> {
    const emails = parseCommentMentions(body).slice(0, 20);
    if (!emails.length) return [];
    const rows = await getDb().select({ user: users, role: memberships.role }).from(users)
      .innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, auth.workspace.id)))
      .where(and(inArray(sql`lower(${users.email})`, emails), eq(users.active, true)));
    const allowed: string[] = [];
    for (const r of rows) {
      if (r.user.id === auth.user.id) continue;
      const as: AuthContext = { sessionId: '', user: r.user, workspace: auth.workspace, role: r.role, ip: null };
      const ok = await this.parents.parent(as, type, id, 'view').then(() => true, () => false);
      if (ok) allowed.push(r.user.id);
    }
    if (allowed.length) {
      const excerpt = body.replace(/\s+/g, ' ').trim();
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: allowed, kind: 'comment.mention',
        title: `${auth.user.name} mentioned you on ${parent.label}`.slice(0, 300),
        body: excerpt.length > 280 ? excerpt.slice(0, 277) + '...' : excerpt, link: parent.link,
      });
    }
    return allowed;
  }
}
