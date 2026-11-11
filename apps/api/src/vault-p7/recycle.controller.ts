import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { and, desc, eq, files, getDb, inArray, isNotNull, isNull, projects, sql } from '@edura/db';
import type { RecycleItemDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';

/**
 * Phase 7 — C1: recycle bin. Deleting a Vault project or file soft-deletes it (deleted_at). Items are restorable until
 * the recycle period ends (30 days by default), or can be purged early. The worker sweep purges older items.
 * The caller sees items they own: projects they own, files they uploaded or that sat in a project they own; admins see all.
 */
@Controller('vault-p7/recycle')
export class RecycleController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<{ recycleDays: number; items: RecycleItemDTO[] }> {
    const db = getDb();
    const admin = isAdminRole(auth.role);
    const days = await retrieval().recycleDaysFor(auth.workspace.id);
    const purgeAt = (d: Date) => iso(new Date(d.getTime() + days * 86_400_000));

    const projRows = await db.select({
      id: projects.id, name: projects.name, ownerId: projects.ownerId, deletedAt: projects.deletedAt, deletedBy: projects.deletedBy,
    }).from(projects)
      .where(and(eq(projects.workspaceId, auth.workspace.id), isNotNull(projects.deletedAt), admin ? undefined : eq(projects.ownerId, auth.user.id)))
      .orderBy(desc(projects.deletedAt));
    const stats = projRows.length ? await db.select({
      projectId: files.projectId, n: sql<number>`count(*)::int`, size: sql<number>`coalesce(sum(${files.sizeBytes}), 0)::float8`,
    }).from(files).where(inArray(files.projectId, projRows.map((p) => p.id))).groupBy(files.projectId) : [];
    const statMap = new Map(stats.map((s) => [s.projectId, s]));

    // Individually deleted files whose project is still live (files that went with a project are listed under it).
    const fileRows = await db.select({
      id: files.id, name: files.name, projectId: files.projectId, uploadedBy: files.uploadedBy, sizeBytes: files.sizeBytes,
      deletedAt: files.deletedAt, deletedBy: files.deletedBy, projectName: projects.name, projectOwner: projects.ownerId,
    }).from(files).innerJoin(projects, eq(projects.id, files.projectId))
      .where(and(eq(files.workspaceId, auth.workspace.id), isNotNull(files.deletedAt), isNull(projects.deletedAt)))
      .orderBy(desc(files.deletedAt)).limit(1000);

    const items: RecycleItemDTO[] = [
      ...projRows.map((p) => ({
        kind: 'project' as const, id: p.id, name: p.name, projectId: null, projectName: null,
        fileCount: statMap.get(p.id)?.n ?? 0, sizeBytes: Number(statMap.get(p.id)?.size ?? 0),
        deletedAt: iso(p.deletedAt!), deletedBy: p.deletedBy, purgeAt: purgeAt(p.deletedAt!), canManage: true,
      })),
      ...fileRows
        .filter((f) => admin || f.uploadedBy === auth.user.id || f.projectOwner === auth.user.id)
        .map((f) => ({
          kind: 'file' as const, id: f.id, name: f.name, projectId: f.projectId, projectName: f.projectName,
          fileCount: 1, sizeBytes: f.sizeBytes, deletedAt: iso(f.deletedAt!), deletedBy: f.deletedBy, purgeAt: purgeAt(f.deletedAt!), canManage: true,
        })),
    ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    return { recycleDays: days, items };
  }

  private kindOf(kind: string): 'project' | 'file' {
    if (kind !== 'project' && kind !== 'file') throw new BadRequestException('kind must be project or file');
    return kind;
  }

  private async loadProject(auth: AuthContext, id: string) {
    assertUuid(id, 'Project');
    const [p] = await getDb().select().from(projects)
      .where(and(eq(projects.id, id), eq(projects.workspaceId, auth.workspace.id), isNotNull(projects.deletedAt))).limit(1);
    if (!p) throw new NotFoundException('Item not found in the recycle bin');
    if (p.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the project owner or an admin can do this');
    return p;
  }

  private async loadFile(auth: AuthContext, id: string) {
    assertUuid(id, 'File');
    const [row] = await getDb().select({ f: files, ownerId: projects.ownerId, pDeleted: projects.deletedAt }).from(files)
      .leftJoin(projects, eq(projects.id, files.projectId))
      .where(and(eq(files.id, id), eq(files.workspaceId, auth.workspace.id), isNotNull(files.deletedAt))).limit(1);
    if (!row) throw new NotFoundException('Item not found in the recycle bin');
    if (row.f.uploadedBy !== auth.user.id && row.ownerId !== auth.user.id && !isAdminRole(auth.role)) {
      throw new ForbiddenException('Only the uploader, the project owner or an admin can do this');
    }
    return row;
  }

  @Post(':kind/:id/restore')
  @HttpCode(204)
  async restore(@Auth() auth: AuthContext, @Param('kind') kindRaw: string, @Param('id') id: string): Promise<void> {
    const kind = this.kindOf(kindRaw);
    const db = getDb();
    if (kind === 'project') {
      const p = await this.loadProject(auth, id);
      await db.transaction(async (tx) => {
        // Files that went with the project share its timestamp; files deleted earlier on their own stay in the bin.
        await tx.update(files).set({ deletedAt: null, deletedBy: null }).where(and(eq(files.projectId, id), eq(files.deletedAt, p.deletedAt!)));
        await tx.update(projects).set({ deletedAt: null, deletedBy: null, updatedAt: new Date() }).where(eq(projects.id, id));
      });
      await this.audit.log(auth, 'project.restore', { type: 'project', id }, { name: p.name });
      return;
    }
    const row = await this.loadFile(auth, id);
    if (row.pDeleted) throw new BadRequestException('Restore the project first');
    await db.update(files).set({ deletedAt: null, deletedBy: null }).where(eq(files.id, id));
    await this.audit.log(auth, 'file.restore', { type: 'file', id }, { name: row.f.name, projectId: row.f.projectId });
  }

  /** Early purge: removes the stored blobs (encrypted originals) and rows for good. */
  @Delete(':kind/:id')
  @HttpCode(204)
  async purge(@Auth() auth: AuthContext, @Param('kind') kindRaw: string, @Param('id') id: string): Promise<void> {
    const kind = this.kindOf(kindRaw);
    if (kind === 'project') {
      const p = await this.loadProject(auth, id);
      const n = await retrieval().purgeProjectById(id);
      await this.audit.log(auth, 'project.purge', { type: 'project', id }, { name: p.name, fileCount: n });
      return;
    }
    const row = await this.loadFile(auth, id);
    await retrieval().purgeFileById(id);
    await this.audit.log(auth, 'file.purge', { type: 'file', id }, { name: row.f.name, projectId: row.f.projectId });
  }
}
