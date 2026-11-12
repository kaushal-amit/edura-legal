// Phase 11 — B3: public API additions. Vault semantic search, project and file deletes, project members, client-matter
// upsert/delete, the audit-log query (a sensitive export: admin keys with the sensitive-exports capability) and intake
// update + comments. Like the rest of v1, internal controllers run in-process with the key's AuthContext.
import { BadRequestException, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Response } from 'express';
import type { z as z4 } from 'zod/v4';
import {
  and, asc, auditEvents, clientMatters, desc, eq, files, getDb, ilike, inArray, isNull, lt, or, sql, users,
} from '@edura/db';
import {
  GrantShareSchema, V1AddProjectMember, V1CreateIntakeComment, V1SearchProject, V1UpdateIntake, V1UpsertClientMatter,
  type IntakeMessageDTO, type ShareListDTO, type V1AuditPageDTO, type V1AuditRangeDTO, type V1ClientMatterDTO, type V1IntakeCommentDTO,
  type V1IntakeRequestDTO, type V1ProjectMemberDTO, type V1SearchHitDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { FilesController } from '../files/files.controller.js';
import { IntakeController } from '../intake/intake.controller.js';
import { requestDetail, requireRequest } from '../intake/intake.service.js';
import { ProjectsController } from '../projects/projects.controller.js';
import { roleHasSensitiveExports } from '../preview-p11/p11.service.js';
import { SharingController } from '../sharing-p8/sharing.controller.js';
import { Scope, type ApiKeyRequest } from './api-key.guard.js';
import { keySensitiveExports } from './keys.js';
import { list, V1Controller } from './v1.common.js';
import { v1Intake } from './v1.mappers.js';
import { V1Body } from './v1.pipe.js';

const adminKey = (auth: AuthContext, what: string) => {
  if (!isAdminRole(auth.role)) throw new ForbiddenException(`${what} needs a key created by a workspace owner or admin`);
};

const members = (s: ShareListDTO): { data: V1ProjectMemberDTO[] } => list(s.entries.map((e) => ({
  principalType: e.principalType, principalId: e.principalId, name: e.name, detail: e.detail,
  permission: e.permission === 'edit' ? 'edit' as const : 'view' as const, createdAt: e.createdAt,
})));

@V1Controller('')
export class V1VaultP11Controller {
  constructor(private readonly moduleRef: ModuleRef, private readonly access: AccessService) {}
  private get projects(): ProjectsController { return this.moduleRef.get(ProjectsController, { strict: false }); }
  private get files(): FilesController { return this.moduleRef.get(FilesController, { strict: false }); }
  private get sharing(): SharingController { return this.moduleRef.get(SharingController, { strict: false }); }

  @Post('projects/:id/search')
  @HttpCode(200)
  @Scope('files:read')
  async search(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1SearchProject) body: z4.infer<typeof V1SearchProject>): Promise<{ data: V1SearchHitDTO[] }> {
    assertUuid(id, 'Project');
    await this.access.project(auth, id, 'view');
    const hits = await retrieval().hybridSearch({ workspaceId: auth.workspace.id, query: body.query, projectIds: [id], k: Math.min(50, body.limit * 2), locale: auth.user.locale ?? null });
    // Only live files of this project (recycle-bin files are hidden everywhere else too).
    const ids = [...new Set(hits.map((h) => h.fileId))];
    const live = ids.length
      ? new Set((await getDb().select({ id: files.id }).from(files).where(and(inArray(files.id, ids), eq(files.projectId, id), isNull(files.deletedAt)))).map((f) => f.id))
      : new Set<string>();
    return list(hits.filter((h) => live.has(h.fileId)).slice(0, body.limit).map((h) => ({
      fileId: h.fileId, fileName: h.fileName, page: h.page, section: h.section, text: h.text, score: Math.round(h.score * 10_000) / 10_000,
    })));
  }

  @Delete('projects/:id')
  @HttpCode(204)
  @Scope('files:write')
  async deleteProject(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Project');
    await this.projects.remove(auth, id);
  }

  @Delete('files/:id')
  @HttpCode(204)
  @Scope('files:write')
  async deleteFile(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'File');
    await this.files.remove(auth, id);
  }

  @Get('projects/:id/members')
  @Scope('files:read')
  async listMembers(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ data: V1ProjectMemberDTO[] }> {
    return members(await this.sharing.get(auth, 'project', id));
  }

  @Post('projects/:id/members')
  @HttpCode(200)
  @Scope('files:write')
  async addMember(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1AddProjectMember) body: z4.infer<typeof V1AddProjectMember>): Promise<{ data: V1ProjectMemberDTO[] }> {
    const grant = {
      principalType: body.principalType, permission: body.permission,
      ...(body.principalType === 'user' && !body.principalId ? { email: body.email } : {}),
      ...(body.principalType === 'workspace' ? {} : body.principalId ? { principalId: body.principalId } : {}),
    };
    // The internal route validates with GrantShareSchema; apply the same parse.
    const parsed = GrantShareSchema.safeParse(grant);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
    return members(await this.sharing.grant(auth, 'project', id, parsed.data));
  }

  @Delete('projects/:id/members/:principalType/:principalId')
  @Scope('files:write')
  async removeMember(@Auth() auth: AuthContext, @Param('id') id: string, @Param('principalType') principalType: string, @Param('principalId') principalId: string): Promise<{ data: V1ProjectMemberDTO[] }> {
    return members(await this.sharing.revoke(auth, 'project', id, principalType, principalId));
  }
}

const toClientMatter = (r: typeof clientMatters.$inferSelect): V1ClientMatterDTO => ({
  id: r.id, clientNumber: r.clientNumber, matterNumber: r.matterNumber, clientName: r.clientName, matterName: r.matterName,
  active: r.active, createdAt: r.createdAt.toISOString(),
});

@V1Controller('client-matters')
export class V1ClientMattersController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Scope('client_matters')
  async list(@Auth() auth: AuthContext, @Query('q') q?: string): Promise<{ data: V1ClientMatterDTO[] }> {
    adminKey(auth, 'Client matters');
    const needle = typeof q === 'string' ? q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&') : '';
    const rows = await getDb().select().from(clientMatters).where(and(
      eq(clientMatters.workspaceId, auth.workspace.id),
      needle ? or(ilike(clientMatters.clientNumber, `%${needle}%`), ilike(clientMatters.matterNumber, `%${needle}%`), ilike(clientMatters.clientName, `%${needle}%`), ilike(clientMatters.matterName, `%${needle}%`)) : undefined,
    )).orderBy(asc(clientMatters.clientNumber), asc(clientMatters.matterNumber)).limit(5000);
    return list(rows.map(toClientMatter));
  }

  /** Upsert on (clientNumber, matterNumber): 201 when created, 200 when updated. */
  @Put()
  @Scope('client_matters')
  async upsert(@Auth() auth: AuthContext, @V1Body(V1UpsertClientMatter) body: z4.infer<typeof V1UpsertClientMatter>, @Res({ passthrough: true }) res: Response): Promise<V1ClientMatterDTO> {
    adminKey(auth, 'Client matters');
    const db = getDb();
    const [have] = await db.select().from(clientMatters).where(and(
      eq(clientMatters.workspaceId, auth.workspace.id), eq(clientMatters.clientNumber, body.clientNumber), eq(clientMatters.matterNumber, body.matterNumber),
    )).limit(1);
    if (have) {
      const patch: Partial<typeof clientMatters.$inferInsert> = {};
      if (body.clientName !== undefined) patch.clientName = body.clientName;
      if (body.matterName !== undefined) patch.matterName = body.matterName;
      if (body.active !== undefined) patch.active = body.active;
      const [row] = Object.keys(patch).length
        ? await db.update(clientMatters).set(patch).where(eq(clientMatters.id, have.id)).returning()
        : [have];
      await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id: have.id }, { op: 'update', via: 'api', fields: Object.keys(patch) });
      res.status(200);
      return toClientMatter(row!);
    }
    const [row] = await db.insert(clientMatters).values({
      workspaceId: auth.workspace.id, clientNumber: body.clientNumber, matterNumber: body.matterNumber,
      clientName: body.clientName ?? '', matterName: body.matterName ?? '', active: body.active ?? true,
    }).onConflictDoNothing().returning();
    if (!row) throw new BadRequestException('That client matter was created at the same time; retry');
    await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id: row.id }, { op: 'create', via: 'api', clientNumber: body.clientNumber, matterNumber: body.matterNumber });
    res.status(201);
    return toClientMatter(row);
  }

  @Delete(':id')
  @HttpCode(204)
  @Scope('client_matters')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    adminKey(auth, 'Client matters');
    assertUuid(id, 'Client matter');
    const del = await getDb().delete(clientMatters).where(and(eq(clientMatters.id, id), eq(clientMatters.workspaceId, auth.workspace.id))).returning({ id: clientMatters.id, c: clientMatters.clientNumber, m: clientMatters.matterNumber });
    if (!del.length) throw new NotFoundException('Client matter not found');
    await this.audit.log(auth, 'client_matter.update', { type: 'client_matter', id }, { op: 'delete', via: 'api', clientNumber: del[0]!.c, matterNumber: del[0]!.m });
  }
}

/** Cursor: base64url of "<iso>|<id>" (newest first). */
const encodeCursor = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
function decodeCursor(raw: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  const d = new Date(at ?? '');
  if (!id || Number.isNaN(d.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid cursor');
  return { at: d, id };
}
function isoParam(v: unknown, name: string): Date | undefined {
  if (v === undefined || v === '') return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${name} must be an ISO date-time`);
  return d;
}

@V1Controller('audit')
export class V1AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Sensitive export: admin key, role with the capability, and the capability granted to the key itself. */
  private async assertSensitive(auth: AuthContext, req: ApiKeyRequest): Promise<void> {
    adminKey(auth, 'The audit log');
    if (!(await roleHasSensitiveExports(auth.workspace.id, auth.role))) throw new ForbiddenException('The key owner\'s role does not hold the sensitive-exports capability');
    if (!req.apiKey || !keySensitiveExports(req.apiKey)) throw new ForbiddenException('This API key does not have the sensitive-exports capability (grant it in Settings → API keys)');
  }

  @Get('events')
  @Scope('audit:read')
  async events(@Auth() auth: AuthContext, @Req() req: ApiKeyRequest, @Query() q: Record<string, unknown>): Promise<V1AuditPageDTO> {
    await this.assertSensitive(auth, req);
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(q.limit ?? '50'), 10) || 50));
    const from = isoParam(q.from, 'from');
    const to = isoParam(q.to, 'to');
    const conds = [eq(auditEvents.workspaceId, auth.workspace.id)];
    const action = typeof q.action === 'string' ? q.action.trim().slice(0, 100) : '';
    if (action) conds.push(action.endsWith('.') ? sql`${auditEvents.action} like ${action.replace(/[\\%_]/g, '\\$&') + '%'}` : eq(auditEvents.action, action as typeof auditEvents.$inferSelect.action));
    if (typeof q.userId === 'string' && q.userId) { assertUuid(q.userId, 'User'); conds.push(eq(auditEvents.userId, q.userId)); }
    if (typeof q.resourceType === 'string' && q.resourceType) conds.push(eq(auditEvents.resourceType, q.resourceType.slice(0, 60)));
    if (typeof q.resourceId === 'string' && q.resourceId) conds.push(eq(auditEvents.resourceId, q.resourceId.slice(0, 100)));
    if (from) conds.push(sql`${auditEvents.createdAt} >= ${from.toISOString()}`);
    if (to) conds.push(lt(auditEvents.createdAt, to));
    if (typeof q.cursor === 'string' && q.cursor) {
      const c = decodeCursor(q.cursor);
      conds.push(sql`(${auditEvents.createdAt}, ${auditEvents.id}) < (${c.at.toISOString()}::timestamptz, ${c.id}::uuid)`);
    }
    const rows = await getDb().select({ e: auditEvents, email: users.email }).from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(...conds)).orderBy(desc(auditEvents.createdAt), desc(auditEvents.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    await this.audit.log(auth, 'audit.query', { type: 'api_key', id: req.apiKey!.id }, { rows: page.length, action: action || null, via: 'api' });
    return {
      data: page.map(({ e, email }) => ({
        id: e.id, action: e.action, userId: e.userId ?? null, userEmail: email ?? null, resourceType: e.resourceType ?? null,
        resourceId: e.resourceId ?? null, metadata: (e.metadata ?? {}) as Record<string, unknown>, ip: e.ip ?? null, createdAt: e.createdAt.toISOString(),
      })),
      nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!.e.createdAt, page[page.length - 1]!.e.id) : null,
    };
  }

  @Get('range')
  @Scope('audit:read')
  async range(@Auth() auth: AuthContext, @Req() req: ApiKeyRequest): Promise<V1AuditRangeDTO> {
    await this.assertSensitive(auth, req);
    const [r] = await getDb().select({
      earliest: sql<Date | null>`min(${auditEvents.createdAt})`, latest: sql<Date | null>`max(${auditEvents.createdAt})`, count: sql<number>`count(*)::int`,
    }).from(auditEvents).where(eq(auditEvents.workspaceId, auth.workspace.id));
    const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
    return { earliest: iso(r?.earliest), latest: iso(r?.latest), count: Number(r?.count ?? 0) };
  }
}

@V1Controller('intake')
export class V1IntakeP11Controller {
  constructor(private readonly moduleRef: ModuleRef) {}
  private get intake(): IntakeController { return this.moduleRef.get(IntakeController, { strict: false }); }

  @Patch('requests/:id')
  @Scope('intake')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1UpdateIntake) body: z4.infer<typeof V1UpdateIntake>): Promise<V1IntakeRequestDTO> {
    await this.intake.update(auth, id, body as Record<string, unknown>);
    const row = await requireRequest(auth, id);
    const detail = await requestDetail(auth, row);
    return v1Intake({ ...detail, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() } as typeof detail);
  }

  @Get('requests/:id/comments')
  @Scope('intake')
  async comments(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ data: V1IntakeCommentDTO[] }> {
    const row = await requireRequest(auth, id);
    const detail = await requestDetail(auth, row);
    return list(detail.messages.map(toComment));
  }

  @Post('requests/:id/comments')
  @HttpCode(201)
  @AllowViewer()
  @Scope('intake')
  async comment(@Auth() auth: AuthContext, @Param('id') id: string, @V1Body(V1CreateIntakeComment) body: z4.infer<typeof V1CreateIntakeComment>): Promise<V1IntakeCommentDTO> {
    return toComment(await this.intake.message(auth, id, body as Record<string, unknown>));
  }
}

const toComment = (m: IntakeMessageDTO): V1IntakeCommentDTO => ({
  id: m.id, authorName: m.authorName, fromRequester: m.fromRequester, internal: m.internal, body: m.body, createdAt: m.createdAt,
});
