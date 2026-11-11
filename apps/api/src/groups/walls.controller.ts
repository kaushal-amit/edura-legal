import {
  BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import type { z } from 'zod';
import {
  and, contracts, desc, eq, ethicalWallPrincipals, ethicalWallResources, ethicalWalls, getDb, grids, groups, ilike,
  inArray, matters, projects, spaces, threads, users,
} from '@edura/db';
import {
  CreateWallSchema, UpdateWallSchema, WALL_RESOURCE_TYPES,
  type WallDTO, type WallPrincipalDTO, type WallResourceOptionDTO, type WallResourceType,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { iso } from '../common/mappers.js';
import { invalidateScreening } from '../common/screening.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { loadResources } from '../spaces/resources.js';
import { assertWorkspaceUsers } from './groups.controller.js';

type WallRow = typeof ethicalWalls.$inferSelect;
type ResourceRef = { resourceType: WallResourceType; resourceId: string };
type PrincipalRef = { principalType: 'user' | 'group'; principalId: string };

/**
 * Ethical walls (admin). Admins manage walls even when they are screened by one; managing a wall
 * shows only titles, never the screened content.
 */
@Controller('walls')
@Roles('owner', 'admin')
export class WallsController {
  constructor(private readonly audit: AuditService) {}

  private async dtos(auth: AuthContext, rows: WallRow[]): Promise<WallDTO[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const db = getDb();
    const res = await db.select().from(ethicalWallResources).where(inArray(ethicalWallResources.wallId, ids));
    const prin = await db.select().from(ethicalWallPrincipals).where(inArray(ethicalWallPrincipals.wallId, ids));
    const titles = await loadResources(auth.workspace.id, res.map((r) => ({ type: r.resourceType as WallResourceType, id: r.resourceId })));
    const userIds = [...new Set([...prin.filter((p) => p.principalType === 'user').map((p) => p.principalId), ...rows.map((r) => r.createdBy)])];
    const groupIds = [...new Set(prin.filter((p) => p.principalType === 'group').map((p) => p.principalId))];
    const userRows = userIds.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds)) : [];
    const groupRows = groupIds.length ? await db.select({ id: groups.id, name: groups.name, externalId: groups.externalId }).from(groups).where(inArray(groups.id, groupIds)) : [];
    const u = new Map(userRows.map((r) => [r.id, r]));
    const g = new Map(groupRows.map((r) => [r.id, r]));
    return rows.map((w) => ({
      id: w.id, name: w.name, reason: w.reason, active: w.active,
      createdBy: u.get(w.createdBy) ?? null,
      resources: res.filter((r) => r.wallId === w.id).map((r) => ({
        resourceType: r.resourceType as WallResourceType, resourceId: r.resourceId,
        title: titles.get(`${r.resourceType}:${r.resourceId}`)?.title ?? '(deleted)',
      })),
      principals: prin.filter((p) => p.wallId === w.id).map((p): WallPrincipalDTO => {
        if (p.principalType === 'user') {
          const x = u.get(p.principalId);
          return { principalType: 'user', principalId: p.principalId, name: x?.name ?? '(removed user)', detail: x?.email ?? '' };
        }
        const x = g.get(p.principalId);
        return { principalType: 'group', principalId: p.principalId, name: x?.name ?? '(deleted group)', detail: x?.externalId ? 'SCIM group' : 'Group' };
      }),
      createdAt: iso(w.createdAt),
    }));
  }

  private async load(auth: AuthContext, id: string): Promise<WallRow> {
    assertUuid(id, 'Wall');
    const [w] = await getDb().select().from(ethicalWalls).where(and(eq(ethicalWalls.id, id), eq(ethicalWalls.workspaceId, auth.workspace.id))).limit(1);
    if (!w) throw new NotFoundException('Wall not found');
    return w;
  }

  private async validate(auth: AuthContext, resources: ResourceRef[], principals: PrincipalRef[]) {
    const uniqRes = [...new Map(resources.map((r) => [`${r.resourceType}:${r.resourceId}`, r])).values()];
    const found = await loadResources(auth.workspace.id, uniqRes.map((r) => ({ type: r.resourceType, id: r.resourceId })));
    const missing = uniqRes.filter((r) => !found.has(`${r.resourceType}:${r.resourceId}`));
    if (missing.length) throw new BadRequestException(`Unknown ${missing[0]!.resourceType} ${missing[0]!.resourceId}`);
    const uniqPrin = [...new Map(principals.map((p) => [`${p.principalType}:${p.principalId}`, p])).values()];
    await assertWorkspaceUsers(auth.workspace.id, uniqPrin.filter((p) => p.principalType === 'user').map((p) => p.principalId));
    const groupIds = uniqPrin.filter((p) => p.principalType === 'group').map((p) => p.principalId);
    if (groupIds.length) {
      const rows = await getDb().select({ id: groups.id }).from(groups).where(and(eq(groups.workspaceId, auth.workspace.id), inArray(groups.id, groupIds)));
      if (rows.length !== groupIds.length) throw new BadRequestException('Some groups do not belong to this workspace');
    }
    return { resources: uniqRes, principals: uniqPrin };
  }

  private async one(auth: AuthContext, id: string): Promise<WallDTO> {
    return (await this.dtos(auth, [await this.load(auth, id)]))[0]!;
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<WallDTO[]> {
    const rows = await getDb().select().from(ethicalWalls).where(eq(ethicalWalls.workspaceId, auth.workspace.id)).orderBy(desc(ethicalWalls.createdAt));
    return this.dtos(auth, rows);
  }

  /** Resource picker: search every workspace resource of a type by title (titles only). */
  @Get('resources')
  async resources(@Auth() auth: AuthContext, @Query('type') typeRaw?: string, @Query('q') q?: string): Promise<WallResourceOptionDTO[]> {
    const type = (typeRaw ?? 'project') as WallResourceType;
    if (!WALL_RESOURCE_TYPES.includes(type)) throw new BadRequestException('Unknown resource type');
    const term = (q ?? '').trim();
    const like = term ? `%${term.replace(/[\\%_]/g, '\\$&')}%` : null;
    const db = getDb();
    const ws = auth.workspace.id;
    const tables = {
      project: { t: projects, id: projects.id, title: projects.name, owner: projects.ownerId, ws: projects.workspaceId },
      thread: { t: threads, id: threads.id, title: threads.title, owner: threads.ownerId, ws: threads.workspaceId },
      grid: { t: grids, id: grids.id, title: grids.name, owner: grids.ownerId, ws: grids.workspaceId },
      matter: { t: matters, id: matters.id, title: matters.name, owner: matters.ownerId, ws: matters.workspaceId },
      contract: { t: contracts, id: contracts.id, title: contracts.title, owner: contracts.ownerId, ws: contracts.workspaceId },
      space: { t: spaces, id: spaces.id, title: spaces.name, owner: spaces.ownerId, ws: spaces.workspaceId },
    } as const;
    const d = tables[type];
    const rows = await db.select({ id: d.id, title: d.title, ownerName: users.name }).from(d.t as typeof projects)
      .leftJoin(users, eq(users.id, d.owner))
      .where(and(eq(d.ws, ws), like ? ilike(d.title, like) : undefined))
      .limit(50);
    return rows.map((r) => ({ resourceType: type, resourceId: r.id, title: r.title, ownerName: r.ownerName ?? '' }));
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateWallSchema) body: z.infer<typeof CreateWallSchema>): Promise<WallDTO> {
    const { resources, principals } = await this.validate(auth, body.resources, body.principals);
    const id = await getDb().transaction(async (tx) => {
      const [w] = await tx.insert(ethicalWalls).values({
        workspaceId: auth.workspace.id, name: body.name.trim(), reason: body.reason ?? '', active: body.active ?? true, createdBy: auth.user.id,
      }).returning();
      if (resources.length) await tx.insert(ethicalWallResources).values(resources.map((r) => ({ wallId: w!.id, ...r })));
      if (principals.length) await tx.insert(ethicalWallPrincipals).values(principals.map((p) => ({ wallId: w!.id, ...p })));
      return w!.id;
    });
    invalidateScreening();
    await this.audit.log(auth, 'wall.create', { type: 'wall', id }, {
      name: body.name, resourceCount: resources.length, principalCount: principals.length, active: body.active ?? true,
    });
    return this.one(auth, id);
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateWallSchema) body: z.infer<typeof UpdateWallSchema>): Promise<WallDTO> {
    await this.load(auth, id);
    const v = await this.validate(auth, body.resources ?? [], body.principals ?? []);
    await getDb().transaction(async (tx) => {
      const patch: Partial<WallRow> = {};
      if (body.name !== undefined) patch.name = body.name.trim();
      if (body.reason !== undefined) patch.reason = body.reason;
      if (body.active !== undefined) patch.active = body.active;
      if (Object.keys(patch).length) await tx.update(ethicalWalls).set(patch).where(eq(ethicalWalls.id, id));
      if (body.resources) {
        await tx.delete(ethicalWallResources).where(eq(ethicalWallResources.wallId, id));
        if (v.resources.length) await tx.insert(ethicalWallResources).values(v.resources.map((r) => ({ wallId: id, ...r })));
      }
      if (body.principals) {
        await tx.delete(ethicalWallPrincipals).where(eq(ethicalWallPrincipals.wallId, id));
        if (v.principals.length) await tx.insert(ethicalWallPrincipals).values(v.principals.map((p) => ({ wallId: id, ...p })));
      }
    });
    invalidateScreening();
    await this.audit.log(auth, 'wall.update', { type: 'wall', id }, { fields: Object.keys(body), active: body.active });
    return this.one(auth, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const w = await this.load(auth, id);
    await getDb().delete(ethicalWalls).where(eq(ethicalWalls.id, id));
    invalidateScreening();
    await this.audit.log(auth, 'wall.delete', { type: 'wall', id }, { name: w.name });
  }
}
