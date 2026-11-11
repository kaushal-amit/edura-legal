import {
  BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Logger, Param, Post, Put, Res,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  and, asc, auditEvents, desc, eq, files, folders, getDb, inArray, isNull, projectControls, projects, shares, sql, users,
} from '@edura/db';
import { enqueueIngest } from '@edura/queue';
import {
  ConvertProjectSchema, TransferOwnershipSchema, UpdateProjectControlsSchema,
  type FileAuditEntryDTO, type FileDTO, type FolderUploadResultDTO, type ProjectControlsDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { contentDisposition, iso, toFileDTO } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { UploadFiles, storeUploads, uploadName } from '../common/uploads.js';
import { ZBody } from '../common/zod.pipe.js';
import { assertNotRestrictedViewer, clientMatterOf, csvRow } from './controls.js';

const DuplicateSchema = z.object({ projectId: z.string().uuid().optional(), folderId: z.string().uuid().nullable().optional(), name: z.string().trim().min(1).max(300).optional() });

/** Phase 7 — C2/C3/C4: file log export, per-project controls, ownership transfer, KB conversion, folder upload, duplicate. */
@Controller()
export class ProjectP7Controller {
  private readonly logger = new Logger('VaultP7');

  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  // ───────────────────────── C3: per-project controls ─────────────────────────

  private async controlsDto(projectId: string): Promise<ProjectControlsDTO> {
    const db = getDb();
    const [row] = await db.select({ p: projects, ownerName: users.name }).from(projects)
      .innerJoin(users, eq(users.id, projects.ownerId)).where(eq(projects.id, projectId)).limit(1);
    const [c] = await db.select().from(projectControls).where(eq(projectControls.projectId, projectId)).limit(1);
    return {
      projectId, restrictViewers: c?.restrictViewers ?? false, retentionDays: c?.retentionDays ?? null,
      ownerId: row!.p.ownerId, ownerName: row!.ownerName, isKnowledgeBase: row!.p.isKnowledgeBase,
      clientMatter: await clientMatterOf('project', projectId),
    };
  }

  @Get('projects/:id/controls')
  async getControls(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ProjectControlsDTO> {
    await this.access.project(auth, id, 'view');
    return this.controlsDto(id);
  }

  @Put('projects/:id/controls')
  async setControls(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateProjectControlsSchema) body: z.infer<typeof UpdateProjectControlsSchema>,
  ): Promise<ProjectControlsDTO> {
    await this.access.project(auth, id, 'owner');
    const patch: Partial<typeof projectControls.$inferInsert> = { updatedAt: new Date() };
    if (body.restrictViewers !== undefined) patch.restrictViewers = body.restrictViewers;
    if (body.retentionDays !== undefined) patch.retentionDays = body.retentionDays;
    await getDb().insert(projectControls)
      .values({ projectId: id, workspaceId: auth.workspace.id, ...patch })
      .onConflictDoUpdate({ target: projectControls.projectId, set: patch });
    await this.audit.log(auth, 'project.controls_update', { type: 'project', id }, { ...body });
    return this.controlsDto(id);
  }

  /** Hands the project to another workspace member. The previous owner keeps edit access. */
  @Post('projects/:id/transfer')
  async transfer(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(TransferOwnershipSchema) body: z.infer<typeof TransferOwnershipSchema>,
  ): Promise<ProjectControlsDTO> {
    const { project } = await this.access.project(auth, id, 'owner');
    const target = await this.access.memberByEmail(auth, body.email);
    if (target.id === project.ownerId) throw new BadRequestException('That person already owns this project');
    const db = getDb();
    await db.transaction(async (tx) => {
      await tx.update(projects).set({ ownerId: target.id, updatedAt: new Date() }).where(eq(projects.id, id));
      // The new owner no longer needs a share row; the previous owner is kept on as an editor.
      await tx.delete(shares).where(and(eq(shares.resourceType, 'project'), eq(shares.resourceId, id), eq(shares.userId, target.id)));
      await tx.insert(shares).values({
        workspaceId: auth.workspace.id, resourceType: 'project', resourceId: id, userId: project.ownerId, permission: 'edit', grantedBy: auth.user.id,
      }).onConflictDoUpdate({ target: [shares.resourceType, shares.resourceId, shares.userId], set: { permission: 'edit' } });
    });
    await this.audit.log(auth, 'project.transfer', { type: 'project', id }, { from: project.ownerId, to: target.id });
    return this.controlsDto(id);
  }

  /** Converts a project to (or from) a firm knowledge base. Admin only, as a knowledge base is visible to the whole workspace. */
  @Post('projects/:id/convert')
  async convert(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(ConvertProjectSchema) body: z.infer<typeof ConvertProjectSchema>,
  ): Promise<ProjectControlsDTO> {
    await this.access.project(auth, id, 'owner');
    if (!isAdminRole(auth.role)) throw new ForbiddenException('Only workspace admins can convert a project to or from a knowledge base');
    await getDb().update(projects).set({ isKnowledgeBase: body.isKnowledgeBase, updatedAt: new Date() }).where(eq(projects.id, id));
    await this.audit.log(auth, 'project.convert', { type: 'project', id }, { isKnowledgeBase: body.isKnowledgeBase });
    return this.controlsDto(id);
  }

  // ───────────────────────── C4: folder upload ─────────────────────────

  /**
   * multipart: `files` plus one `paths` field per file with its relative path ("Folder/Sub/a.pdf", as given by
   * webkitRelativePath). Nested folders are created (or reused) under the optional `folderId`, so the structure is kept.
   */
  @Post('projects/:id/upload-tree')
  @UseInterceptors(UploadFiles())
  async uploadTree(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @UploadedFiles() uploaded: Express.Multer.File[],
    @Body('paths') pathsRaw?: string | string[],
    @Body('folderId') folderId?: string,
  ): Promise<FolderUploadResultDTO & { items: FileDTO[] }> {
    await this.access.project(auth, id, 'edit');
    if (!uploaded?.length) throw new BadRequestException("No files uploaded (multipart field 'files')");
    const paths = pathsRaw === undefined ? [] : Array.isArray(pathsRaw) ? pathsRaw : [pathsRaw];
    const db = getDb();
    let base: string | null = typeof folderId === 'string' && folderId && folderId !== 'null' ? assertUuid(folderId, 'Folder') : null;
    if (base) {
      const [f] = await db.select({ id: folders.id }).from(folders).where(and(eq(folders.id, base), eq(folders.projectId, id))).limit(1);
      if (!f) throw new BadRequestException('Folder does not belong to this project');
    }
    base = base ?? null;

    const cache = new Map<string, string>(); // "parent|name" -> folder id
    let created = 0;
    const ensureFolder = async (parent: string | null, name: string): Promise<string> => {
      const key = `${parent ?? ''}|${name}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const [existing] = await db.select({ id: folders.id }).from(folders)
        .where(and(eq(folders.projectId, id), parent ? eq(folders.parentId, parent) : isNull(folders.parentId), eq(folders.name, name))).limit(1);
      let fid = existing?.id;
      if (!fid) {
        const [row] = await db.insert(folders).values({ projectId: id, parentId: parent, name }).returning({ id: folders.id });
        fid = row!.id;
        created++;
      }
      cache.set(key, fid);
      return fid;
    };

    const skipped: FolderUploadResultDTO['skipped'] = [];
    const out: FileDTO[] = [];
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i]!;
      const rel = String(paths[i] ?? uploadName(f)).replace(/\\/g, '/');
      const parts = rel.split('/').map((s) => s.trim()).filter((s) => s && s !== '.' && s !== '..');
      const dirs = parts.slice(0, -1).map((s) => s.slice(0, 200));
      let parent = base;
      for (const d of dirs) parent = await ensureFolder(parent, d);
      try {
        // The stored name is the leaf; the multipart filename may carry the whole path in some browsers.
        const leaf = { ...f, originalname: parts[parts.length - 1] ?? uploadName(f) } as Express.Multer.File;
        const [saved] = await storeUploads(auth, [leaf], { projectId: id, folderId: parent });
        out.push(toFileDTO(saved!));
        await this.audit.log(auth, 'file.upload', { type: 'file', id: saved!.id }, { name: saved!.name, sizeBytes: saved!.sizeBytes, projectId: id, path: rel });
      } catch (e) {
        skipped.push({ path: rel, reason: (e as Error).message });
      }
    }
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, id));
    await this.audit.log(auth, 'project.folder_upload', { type: 'project', id }, { files: out.length, foldersCreated: created, skipped: skipped.length });
    return { files: out.length, foldersCreated: created, skipped, items: out };
  }

  // ───────────────────────── C2: file log export ─────────────────────────

  private async folderPaths(projectId: string): Promise<Map<string, string>> {
    const rows = await getDb().select().from(folders).where(eq(folders.projectId, projectId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const out = new Map<string, string>();
    const pathOf = (fid: string, depth = 0): string => {
      const f = byId.get(fid);
      if (!f || depth > 50) return '';
      const parent = f.parentId ? pathOf(f.parentId, depth + 1) : '';
      return parent ? `${parent}/${f.name}` : f.name;
    };
    for (const r of rows) out.set(r.id, pathOf(r.id));
    return out;
  }

  /** CSV of the project's files with metadata and activity counts. Owners, editors and admins only (view-only users: no). */
  @Get('projects/:id/file-log.csv')
  async fileLog(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const { project, permission } = await this.access.project(auth, id, 'edit');
    const db = getDb();
    const paths = await this.folderPaths(id);
    const rows = await db.select({ f: files, uploader: users.email }).from(files)
      .innerJoin(users, eq(users.id, files.uploadedBy))
      .where(and(eq(files.projectId, id), isNull(files.deletedAt))).orderBy(asc(files.createdAt));
    const ids = rows.map((r) => r.f.id);
    const stats = ids.length ? await db.select({
      id: auditEvents.resourceId,
      downloads: sql<number>`(count(*) filter (where ${auditEvents.action} = 'file.download'))::int`,
      last: sql<Date | null>`max(${auditEvents.createdAt})`,
    }).from(auditEvents).where(and(eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.resourceType, 'file'), inArray(auditEvents.resourceId, ids)))
      .groupBy(auditEvents.resourceId) : [];
    const statMap = new Map(stats.map((s) => [s.id, s]));
    const lines = [csvRow([
      'file_id', 'name', 'folder_path', 'uploaded_by', 'uploaded_at', 'updated_at', 'size_bytes', 'status', 'sha256', 'type', 'mime_type', 'pages', 'downloads', 'last_activity',
    ])];
    for (const { f, uploader } of rows) {
      const s = statMap.get(f.id);
      lines.push(csvRow([
        f.id, f.name, f.folderId ? paths.get(f.folderId) ?? '' : '', uploader, f.createdAt, f.updatedAt, f.sizeBytes, f.status, f.sha256, f.ext, f.mimeType,
        f.pageCount ?? '', s?.downloads ?? 0, s?.last ? new Date(s.last) : '',
      ]));
    }
    await this.audit.log(auth, 'file.log_export', { type: 'project', id }, { rows: rows.length, permission });
    const body = '﻿' + lines.join('\r\n') + '\r\n';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`${project.name} - file log.csv`));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(body);
  }

  /** CSV of every audit event recorded for the project's files. */
  @Get('projects/:id/file-audit.csv')
  async fileAuditCsv(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const { project } = await this.access.project(auth, id, 'edit');
    const db = getDb();
    const fileRows = await db.select({ id: files.id, name: files.name }).from(files).where(eq(files.projectId, id));
    const names = new Map(fileRows.map((f) => [f.id, f.name]));
    const ids = [...names.keys()];
    const events = ids.length ? await db.select({ e: auditEvents, email: users.email }).from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.resourceType, 'file'), inArray(auditEvents.resourceId, ids)))
      .orderBy(desc(auditEvents.createdAt)).limit(50_000) : [];
    const lines = [csvRow(['time', 'file_id', 'file_name', 'action', 'user', 'ip'])];
    for (const { e, email } of events) lines.push(csvRow([e.createdAt, e.resourceId, names.get(e.resourceId ?? '') ?? '', e.action, email ?? '', e.ip ?? '']));
    await this.audit.log(auth, 'file.log_export', { type: 'project', id }, { audit: true, rows: events.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`${project.name} - file audit.csv`));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end('﻿' + lines.join('\r\n') + '\r\n');
  }

  /** The audit trail of one file (uploads, downloads, deletes, restores). Needs edit access. */
  @Get('files/:id/audit')
  async fileAudit(@Auth() auth: AuthContext, @Param('id') id: string): Promise<FileAuditEntryDTO[]> {
    await this.access.file(auth, id, 'edit');
    const rows = await getDb().select({ e: auditEvents, email: users.email }).from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), eq(auditEvents.resourceType, 'file'), eq(auditEvents.resourceId, id)))
      .orderBy(desc(auditEvents.createdAt)).limit(500);
    return rows.map(({ e, email }) => ({ id: e.id, action: e.action, userId: e.userId, userEmail: email ?? null, createdAt: iso(e.createdAt), metadata: e.metadata ?? {} }));
  }

  // ───────────────────────── duplicate (blocked for view-only users on restricted projects) ─────────────────────────

  @Post('files/:id/duplicate')
  async duplicate(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(DuplicateSchema) body: z.infer<typeof DuplicateSchema>,
  ): Promise<FileDTO> {
    const { file, permission } = await this.access.file(auth, id, 'view');
    await assertNotRestrictedViewer(file, permission, 'duplicate');
    const { permission: sourcePermission } = await this.access.file(auth, id, 'edit').catch(() => ({ permission: null }));
    // Duplicating copies content, so it needs more than view access to the source and edit access to the target project.
    if (!sourcePermission) throw new ForbiddenException('You do not have edit access to this file');
    const targetProject = body.projectId ?? file.projectId;
    if (!targetProject) throw new BadRequestException('Only Vault files can be duplicated');
    await this.access.project(auth, targetProject, 'edit');
    let folder: string | null = body.folderId === undefined ? (targetProject === file.projectId ? file.folderId : null) : body.folderId;
    if (folder) {
      const [f] = await getDb().select({ id: folders.id }).from(folders).where(and(eq(folders.id, folder), eq(folders.projectId, targetProject))).limit(1);
      if (!f) folder = null;
    }
    const content = await retrieval().readFileContent(id);
    const copy = await retrieval().saveUpload({
      workspaceId: auth.workspace.id, userId: auth.user.id, projectId: targetProject, folderId: folder,
      name: body.name ?? `Copy of ${file.name}`, mimeType: content.mimeType, buffer: content.buffer,
    });
    try { await enqueueIngest({ fileId: copy.id }); } catch (e) { this.logger.error(`enqueue ingest ${copy.id}: ${(e as Error).message}`); }
    await this.audit.log(auth, 'file.duplicate', { type: 'file', id }, { copyId: copy.id, projectId: targetProject });
    return toFileDTO(copy);
  }
}
