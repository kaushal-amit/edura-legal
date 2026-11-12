import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, eq, ethicalWallPrincipals, ethicalWalls, getDb, groupMembers, groups, inArray, memberships, users,
} from '@edura/db';
import {
  CreateGroupSchema, SetGroupMembersSchema, UpdateGroupSchema, type GroupDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { invalidateScreening } from '../common/screening.js';
import { beforeGroupDeleted, onGroupMembersChanged } from '../sharing-p8/hooks.js'; // Phase 8 — P
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

type GroupRow = typeof groups.$inferSelect;

/** Workspace member ids among `ids` (anything else is rejected). */
export async function assertWorkspaceUsers(workspaceId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = await getDb().select({ id: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.userId, unique)));
  if (rows.length !== unique.length) throw new BadRequestException('Some users are not members of this workspace');
  return unique;
}

/** Groups (admin). SCIM-provisioned groups (externalId set) are read-only here except for use in walls. */
@Controller('groups')
@Roles('owner', 'admin')
export class GroupsController {
  constructor(private readonly audit: AuditService) {}

  private async dtos(rows: GroupRow[]): Promise<GroupDTO[]> {
    if (!rows.length) return [];
    const members = await getDb().select({ groupId: groupMembers.groupId, id: users.id, name: users.name, email: users.email })
      .from(groupMembers).innerJoin(users, eq(users.id, groupMembers.userId))
      .where(inArray(groupMembers.groupId, rows.map((r) => r.id))).orderBy(asc(users.name));
    return rows.map((g) => ({
      id: g.id, name: g.name, description: g.description, externalId: g.externalId, readOnly: !!g.externalId,
      members: members.filter((m) => m.groupId === g.id).map(({ id, name, email }) => ({ id, name, email })),
      createdAt: iso(g.createdAt),
    }));
  }

  private async load(auth: AuthContext, id: string): Promise<GroupRow> {
    assertUuid(id, 'Group');
    const [g] = await getDb().select().from(groups).where(and(eq(groups.id, id), eq(groups.workspaceId, auth.workspace.id))).limit(1);
    if (!g) throw new NotFoundException('Group not found');
    return g;
  }

  private assertEditable(g: GroupRow): void {
    if (g.externalId) throw new ForbiddenException('This group is managed by your identity provider (SCIM) and is read-only');
  }

  private async one(id: string): Promise<GroupDTO> {
    const [g] = await getDb().select().from(groups).where(eq(groups.id, id)).limit(1);
    return (await this.dtos([g!]))[0]!;
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<GroupDTO[]> {
    const rows = await getDb().select().from(groups).where(eq(groups.workspaceId, auth.workspace.id)).orderBy(asc(groups.name));
    return this.dtos(rows);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateGroupSchema) body: z.infer<typeof CreateGroupSchema>): Promise<GroupDTO> {
    const userIds = await assertWorkspaceUsers(auth.workspace.id, body.userIds ?? []);
    const db = getDb();
    const [g] = await db.insert(groups).values({ workspaceId: auth.workspace.id, name: body.name.trim(), description: body.description ?? '' }).returning();
    if (userIds.length) await db.insert(groupMembers).values(userIds.map((userId) => ({ groupId: g!.id, userId })));
    invalidateScreening();
    await this.audit.log(auth, 'group.create', { type: 'group', id: g!.id }, { name: g!.name, memberCount: userIds.length });
    return this.one(g!.id);
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateGroupSchema) body: z.infer<typeof UpdateGroupSchema>): Promise<GroupDTO> {
    const g = await this.load(auth, id);
    this.assertEditable(g);
    const patch: Partial<GroupRow> = {};
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.description !== undefined) patch.description = body.description;
    if (Object.keys(patch).length) await getDb().update(groups).set(patch).where(eq(groups.id, id));
    await this.audit.log(auth, 'group.update', { type: 'group', id }, { fields: Object.keys(body) });
    return this.one(id);
  }

  @Put(':id/members')
  async setMembers(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SetGroupMembersSchema) body: z.infer<typeof SetGroupMembersSchema>): Promise<GroupDTO> {
    const g = await this.load(auth, id);
    this.assertEditable(g);
    const userIds = await assertWorkspaceUsers(auth.workspace.id, body.userIds);
    await getDb().transaction(async (tx) => {
      await tx.delete(groupMembers).where(eq(groupMembers.groupId, id));
      if (userIds.length) await tx.insert(groupMembers).values(userIds.map((userId) => ({ groupId: id, userId })));
    });
    invalidateScreening();
    await onGroupMembersChanged(auth.workspace.id, [id]); // Phase 8 — P: documents re-check, guest links
    await this.audit.log(auth, 'group.update', { type: 'group', id }, { op: 'members', memberCount: userIds.length });
    return this.one(id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const g = await this.load(auth, id);
    this.assertEditable(g);
    const db = getDb();
    const walls = await db.select({ name: ethicalWalls.name }).from(ethicalWallPrincipals)
      .innerJoin(ethicalWalls, eq(ethicalWalls.id, ethicalWallPrincipals.wallId))
      .where(and(eq(ethicalWallPrincipals.principalType, 'group'), eq(ethicalWallPrincipals.principalId, id)));
    if (walls.length) {
      // Deleting the group would silently weaken the wall; make the admin change the wall first.
      throw new ConflictException(`This group is screened by ethical wall(s): ${walls.map((w) => w.name).join(', ')}. Remove it from the wall first.`);
    }
    const afterDelete = await beforeGroupDeleted(auth.workspace.id, id); // Phase 8 — P
    await db.delete(groups).where(eq(groups.id, id));
    invalidateScreening();
    await afterDelete();
    await this.audit.log(auth, 'group.delete', { type: 'group', id }, { name: g.name });
  }
}
