import { Controller, Delete, Get, HttpCode, Injectable, Logger, NotFoundException, BadRequestException, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { adminExports, and, decryptBytes, desc, eq, getDb } from '@edura/db';
import { AUDIT_ACTIONS, CreateAdminExportSchema, type AdminExportDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { enqueueExports } from '@edura/queue';
import { ai, retrieval } from '../common/lazy.js';
import { contentDisposition, iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { assertSensitiveExports } from '../preview-p11/p11.service.js'; // Phase 11 — B3

/** How long a finished export stays downloadable (same value as the worker's). */
export const EXPORT_TTL_MS = 7 * 86_400_000;

type ExportRow = typeof adminExports.$inferSelect;
const toDto = (r: ExportRow): AdminExportDTO => ({
  id: r.id, kind: r.kind, status: r.status === 'queued' ? 'pending' : r.status, days: Number((r.params as { days?: number }).days ?? 30), rowCount: r.rowCount, sizeBytes: r.sizeBytes,
  error: r.error, requestedBy: r.requestedBy, createdAt: iso(r.createdAt), finishedAt: r.finishedAt ? iso(r.finishedAt) : null, expiresAt: iso(r.expiresAt),
});

/** Phase 7 — C7: CSV exports generated in the background by the worker ('exports' queue), stored encrypted with an expiry. */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger('AdminExports');

  async create(auth: AuthContext, input: z.infer<typeof CreateAdminExportSchema>): Promise<ExportRow> {
    if (input.action && !(AUDIT_ACTIONS as readonly string[]).includes(input.action)) throw new BadRequestException('Unknown audit action');
    const [row] = await getDb().insert(adminExports).values({
      workspaceId: auth.workspace.id, requestedBy: auth.user.id, kind: input.kind, status: 'queued',
      params: { days: input.days, ...(input.action ? { action: input.action } : {}) }, expiresAt: new Date(Date.now() + EXPORT_TTL_MS),
    }).returning();
    // The request returns at once; the worker builds the CSV. If enqueueing fails the row stays 'queued' and the worker's tick picks it up.
    await enqueueExports({ kind: 'admin', exportId: row!.id })
      .catch((e: Error) => this.logger.warn(`export ${row!.id} not queued (the worker tick will retry): ${e.message}`));
    return row!;
  }

  /** Marks past-expiry exports expired and deletes their blobs (the worker does this too). Interrupted jobs are re-queued by the worker tick. */
  async expire(workspaceId?: string): Promise<number> {
    return ai().expireAdminExports(workspaceId);
  }
}

@Controller('admin/exports')
@Roles('owner', 'admin')
export class ExportsController {
  constructor(private readonly svc: ExportsService, private readonly audit: AuditService) {}

  @Get()
  async list(@Auth() auth: AuthContext): Promise<AdminExportDTO[]> {
    await this.svc.expire(auth.workspace.id);
    const rows = await getDb().select().from(adminExports).where(eq(adminExports.workspaceId, auth.workspace.id)).orderBy(desc(adminExports.createdAt)).limit(100);
    return rows.map(toDto);
  }

  @Post()
  @HttpCode(202)
  async create(@Auth() auth: AuthContext, @ZBody(CreateAdminExportSchema) body: z.infer<typeof CreateAdminExportSchema>): Promise<AdminExportDTO> {
    await assertSensitiveExports(auth); // Phase 11 — B3: workspace-wide audit, usage and query exports are sensitive exports
    const row = await this.svc.create(auth, body);
    await this.audit.log(auth, 'export.create', { type: 'admin_export', id: row.id }, { kind: body.kind, days: body.days });
    return toDto(row);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<AdminExportDTO> {
    assertUuid(id, 'Export');
    const [r] = await getDb().select().from(adminExports).where(and(eq(adminExports.id, id), eq(adminExports.workspaceId, auth.workspace.id))).limit(1);
    if (!r) throw new NotFoundException('Export not found');
    return toDto(r);
  }

  @Get(':id/download')
  async download(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    assertUuid(id, 'Export');
    await assertSensitiveExports(auth); // Phase 11 — B3
    const [r] = await getDb().select().from(adminExports).where(and(eq(adminExports.id, id), eq(adminExports.workspaceId, auth.workspace.id))).limit(1);
    if (!r) throw new NotFoundException('Export not found');
    if (r.status !== 'ready' || !r.storageKey || r.expiresAt.getTime() < Date.now()) throw new NotFoundException('This export is not available (not finished, or it has expired)');
    const blob = await retrieval().getStorage().get(r.storageKey);
    const csv = decryptBytes(await retrieval().workspaceDataKey(auth.workspace.id), blob);
    await this.audit.log(auth, 'export.download', { type: 'admin_export', id }, { kind: r.kind });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`edura-${r.kind}-export-${r.createdAt.toISOString().slice(0, 10)}.csv`));
    res.setHeader('Content-Length', String(csv.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(csv);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Export');
    const [r] = await getDb().select().from(adminExports).where(and(eq(adminExports.id, id), eq(adminExports.workspaceId, auth.workspace.id))).limit(1);
    if (!r) throw new NotFoundException('Export not found');
    if (r.storageKey) await retrieval().getStorage().delete(r.storageKey).catch(() => undefined);
    await getDb().delete(adminExports).where(eq(adminExports.id, id));
  }
}

