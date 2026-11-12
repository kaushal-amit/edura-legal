import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, Logger, Param, Patch, Post, Query, Req, Res,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  and, asc, desc, eq, files, folders, getDb, grids, ilike, inArray, isNull, or, projects, sql } from '@edura/db';
import { channel } from '@edura/queue';
import {
  CreateFolderSchema, CreateProjectSchema, PROJECT_FILES_PAGE_DEFAULT, PROJECT_FILES_PAGE_MAX, ShareSchema, encodeListCursor,
  type FileDTO, type FolderDTO, type ProjectDTO, type ProjectFilesPageDTO,
} from '@edura/shared';
import { AccessService, assertUuid, type Permission } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { iso, toFileDTO, toFolderDTO } from '../common/mappers.js';
import { spaceGrantedIds, wallScreenedIds } from '../common/screening.js';
import { SseService } from '../common/sse.service.js';
import { afterCursor, isoMicros } from './list-cursor.js'; // Phase 11 — J (F12)
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { UploadFiles, storeUploads } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';

const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  /** admin/owner only: expose the project to the whole workspace as a firm knowledge base */
  isKnowledgeBase: z.boolean().optional(),
});
type ProjectRow = typeof projects.$inferSelect;
interface Stats { fileCount: number; readyCount: number; sizeBytes: number }

@Controller('projects')
export class ProjectsController {
  private readonly logger = new Logger('Projects');

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async stats(projectIds: string[]): Promise<Map<string, Stats>> {
    const out = new Map<string, Stats>();
    if (projectIds.length === 0) return out;
    const rows = await getDb().select({
      projectId: files.projectId,
      fileCount: sql<number>`count(*)::int`,
      readyCount: sql<number>`(count(*) filter (where ${files.status} = 'ready'))::int`,
      sizeBytes: sql<number>`coalesce(sum(${files.sizeBytes}), 0)::float8`,
    }).from(files).where(and(inArray(files.projectId, projectIds), isNull(files.deletedAt))).groupBy(files.projectId); // Phase 7 — C: recycle bin
    for (const r of rows) {
      if (r.projectId) out.set(r.projectId, { fileCount: r.fileCount, readyCount: r.readyCount, sizeBytes: Number(r.sizeBytes) });
    }
    return out;
  }

  private dto(p: ProjectRow, permission: Permission, s?: Stats): ProjectDTO {
    return {
      id: p.id, name: p.name, description: p.description, isKnowledgeBase: p.isKnowledgeBase, ownerId: p.ownerId,
      fileCount: s?.fileCount ?? 0, readyCount: s?.readyCount ?? 0, sizeBytes: s?.sizeBytes ?? 0,
      createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt), permission,
    };
  }

  private async one(auth: AuthContext, id: string): Promise<ProjectDTO> {
    const { project, permission } = await this.access.project(auth, id, 'view');
    return this.dto(project, permission, (await this.stats([id])).get(id));
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<ProjectDTO[]> {
    const db = getDb();
    const admin = isAdminRole(auth.role);
    const shared = await this.access.sharedPermissions(auth, 'project'); // Phase 8 — P: user, group and workspace grants
    // Phase 2: ethical walls hide projects; approved space shares grant them; guests never see knowledge bases.
    const walled = await wallScreenedIds(auth, 'project');
    const viaSpace = admin ? new Map<string, 'view' | 'edit'>() : await spaceGrantedIds(auth, 'project');
    const visible = admin ? undefined : or(
      eq(projects.ownerId, auth.user.id),
      auth.role === 'guest' ? undefined : eq(projects.isKnowledgeBase, true),
      shared.size ? inArray(projects.id, [...shared.keys()]) : undefined,
      viaSpace.size ? inArray(projects.id, [...viaSpace.keys()]) : undefined,
    );
    const rows = (await db.select().from(projects)
      .where(and(eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt), visible)) // Phase 7 — C: recycle bin
      .orderBy(desc(projects.updatedAt))).filter((p) => !walled.has(p.id));
    const stats = await this.stats(rows.map((r) => r.id));
    return rows.map((p) => {
      const permission: Permission = p.ownerId === auth.user.id ? 'owner' : admin ? 'admin' : shared.get(p.id) ?? viaSpace.get(p.id) ?? 'view';
      return this.dto(p, permission, stats.get(p.id));
    });
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateProjectSchema) body: z.infer<typeof CreateProjectSchema>): Promise<ProjectDTO> {
    const [project] = await getDb().insert(projects)
      .values({ workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(), description: body.description ?? '' })
      .returning();
    await this.audit.log(auth, 'project.create', { type: 'project', id: project!.id }, { name: project!.name });
    return this.dto(project!, 'owner');
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ProjectDTO> {
    return this.one(auth, id);
  }

  @Patch(':id')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateProjectSchema) body: z.infer<typeof UpdateProjectSchema>,
  ): Promise<ProjectDTO> {
    await this.access.project(auth, id, 'edit');
    const patch: Partial<ProjectRow> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.description !== undefined) patch.description = body.description;
    if (body.isKnowledgeBase !== undefined) {
      if (!isAdminRole(auth.role)) throw new BadRequestException('Only workspace admins can change knowledge-base status');
      patch.isKnowledgeBase = body.isKnowledgeBase;
    }
    await getDb().update(projects).set(patch).where(eq(projects.id, id));
    await this.audit.log(auth, 'project.update', { type: 'project', id }, { fields: Object.keys(body) });
    return this.one(auth, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { project } = await this.access.project(auth, id, 'owner');
    // Phase 7 — C: soft delete into the recycle bin. The project's files carry the same timestamp so that a restore
    // brings back exactly those, and every read path hides them meanwhile. The sweep purges after the recycle period.
    const db = getDb();
    const at = new Date();
    const moved = await db.transaction(async (tx) => {
      await tx.update(projects).set({ deletedAt: at, deletedBy: auth.user.id }).where(eq(projects.id, id));
      return tx.update(files).set({ deletedAt: at, deletedBy: auth.user.id })
        .where(and(eq(files.projectId, id), isNull(files.deletedAt))).returning({ id: files.id });
    });
    await this.audit.log(auth, 'project.delete', { type: 'project', id }, { name: project.name, fileCount: moved.length, recycled: true });
  }

  @Get(':id/folders')
  async listFolders(@Auth() auth: AuthContext, @Param('id') id: string): Promise<FolderDTO[]> {
    await this.access.project(auth, id, 'view');
    const rows = await getDb().select().from(folders).where(eq(folders.projectId, id)).orderBy(asc(folders.name));
    return rows.map(toFolderDTO);
  }

  private async assertFolder(projectId: string, folderId: string): Promise<void> {
    assertUuid(folderId, 'Folder');
    const [f] = await getDb().select({ id: folders.id }).from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.projectId, projectId))).limit(1);
    if (!f) throw new BadRequestException('Folder does not belong to this project');
  }

  @Post(':id/folders')
  async createFolder(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(CreateFolderSchema) body: z.infer<typeof CreateFolderSchema>,
  ): Promise<FolderDTO> {
    await this.access.project(auth, id, 'edit');
    if (body.parentId) await this.assertFolder(id, body.parentId);
    const [folder] = await getDb().insert(folders)
      .values({ projectId: id, parentId: body.parentId ?? null, name: body.name.trim() }).returning();
    await this.audit.log(auth, 'project.update', { type: 'project', id }, { op: 'folder.create', folderId: folder!.id, name: folder!.name });
    return toFolderDTO(folder!);
  }

  @Get(':id/files')
  async listFiles(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @Query('folderId') folderId?: string, @Query('q') q?: string,
    @Query('limit') limitQ?: string, @Query('cursor') cursor?: string, @Query('paged') paged?: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<FileDTO[] | ProjectFilesPageDTO> {
    await this.access.project(auth, id, 'view');
    const term = typeof q === 'string' ? q.trim() : '';
    const folderFilter = !folderId
      ? undefined
      : folderId === 'root' || folderId === 'null'
        ? isNull(files.folderId)
        : eq(files.folderId, assertUuid(folderId, 'Folder'));
    // Phase 11 — J (F12): cursor paging (newest first) with a server-side cap; a project can hold 100k files.
    const n = Number(limitQ);
    const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, PROJECT_FILES_PAGE_MAX) : PROJECT_FILES_PAGE_DEFAULT;
    const rows = await getDb().select({ f: files, at: isoMicros(files.createdAt) }).from(files)
      .where(and(
        eq(files.projectId, id),
        isNull(files.deletedAt), // Phase 7 — C: recycle bin
        folderFilter,
        term ? ilike(files.name, `%${term.replace(/[\\%_]/g, '\\$&')}%`) : undefined,
        afterCursor(files.createdAt, files.id, cursor),
      ))
      .orderBy(desc(files.createdAt), desc(files.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit).map((r) => toFileDTO(r.f));
    const last = rows[limit - 1];
    const nextCursor = rows.length > limit && last ? encodeListCursor(last.at, last.f.id) : null;
    if (paged === '1' || paged === 'true') return { items: page, nextCursor };
    if (nextCursor) res?.setHeader('X-Next-Cursor', nextCursor);
    return page;
  }

  @Post(':id/files')
  @UseInterceptors(UploadFiles())
  async upload(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[],
    @Body('folderId') folderId?: string,
  ): Promise<FileDTO[]> {
    await this.access.project(auth, id, 'edit');
    const folder = typeof folderId === 'string' && folderId && folderId !== 'null' ? folderId : null;
    if (folder) await this.assertFolder(id, folder);
    const saved = await storeUploads(auth, uploaded, { projectId: id, folderId: folder });
    await getDb().update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, id));
    for (const f of saved) {
      await this.audit.log(auth, 'file.upload', { type: 'file', id: f.id }, { name: f.name, sizeBytes: f.sizeBytes, projectId: id });
    }
    return saved.map(toFileDTO);
  }

  /** SSE of `{type:'file.status', fileId, status, error?}` for this project's files. */
  @Get(':id/events')
  async events(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.access.project(auth, id, 'view');
    await this.sse.relay(req, res, channel.files(id), { recheck: (a) => this.access.project(a, id, 'view').then(() => true) });
  }

  @Post(':id/share')
  @HttpCode(204)
  async share(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ShareSchema) body: z.infer<typeof ShareSchema>,
  ): Promise<void> {
    await this.access.project(auth, id, 'owner');
    const target = await this.access.share(auth, 'project', id, body.email, body.permission);
    await this.audit.log(auth, 'project.share', { type: 'project', id }, { sharedWith: target.id, permission: body.permission });
  }
}
