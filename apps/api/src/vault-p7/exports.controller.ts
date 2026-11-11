import { Controller, Delete, Get, HttpCode, Injectable, Logger, NotFoundException, BadRequestException, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  adminExports, and, auditEvents, decryptBytes, desc, encryptBytes, eq, getDb, gte, lt, messages, threads, usageEvents, users,
} from '@edura/db';
import { AUDIT_ACTIONS, CreateAdminExportSchema, type AdminExportDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { retrieval } from '../common/lazy.js';
import { contentDisposition, iso } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { csvRow } from './controls.js';

/** How long a finished export stays downloadable. */
export const EXPORT_TTL_MS = 7 * 86_400_000;
const PAGE = 5000;
const MAX_ROWS = 500_000;

type ExportRow = typeof adminExports.$inferSelect;
const toDto = (r: ExportRow): AdminExportDTO => ({
  id: r.id, kind: r.kind, status: r.status, days: Number((r.params as { days?: number }).days ?? 30), rowCount: r.rowCount, sizeBytes: r.sizeBytes,
  error: r.error, requestedBy: r.requestedBy, createdAt: iso(r.createdAt), finishedAt: r.finishedAt ? iso(r.finishedAt) : null, expiresAt: iso(r.expiresAt),
});

/** Phase 7 — C7: CSV exports generated in the background (in-process job), stored encrypted with an expiry. */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger('AdminExports');

  async create(auth: AuthContext, input: z.infer<typeof CreateAdminExportSchema>): Promise<ExportRow> {
    if (input.action && !(AUDIT_ACTIONS as readonly string[]).includes(input.action)) throw new BadRequestException('Unknown audit action');
    const [row] = await getDb().insert(adminExports).values({
      workspaceId: auth.workspace.id, requestedBy: auth.user.id, kind: input.kind,
      params: { days: input.days, ...(input.action ? { action: input.action } : {}) }, expiresAt: new Date(Date.now() + EXPORT_TTL_MS),
    }).returning();
    // Fire and forget: the request returns at once, the CSV is built in the background.
    setImmediate(() => { void this.run(row!.id); });
    return row!;
  }

  /** Builds the CSV page by page, encrypts it with the workspace data key and stores it. */
  async run(id: string): Promise<void> {
    const db = getDb();
    const [row] = await db.update(adminExports).set({ status: 'running' }).where(and(eq(adminExports.id, id), eq(adminExports.status, 'pending'))).returning();
    if (!row) return;
    try {
      const days = Number((row.params as { days?: number }).days ?? 30);
      const since = new Date(Date.now() - days * 86_400_000);
      const lines: string[] = [];
      const ws = row.workspaceId;
      if (row.kind === 'audit') {
        const action = (row.params as { action?: string }).action;
        lines.push(csvRow(['time', 'user', 'action', 'resource_type', 'resource_id', 'ip', 'details']));
        for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
          const rows = await db.select({ e: auditEvents, email: users.email }).from(auditEvents).leftJoin(users, eq(users.id, auditEvents.userId))
            .where(and(eq(auditEvents.workspaceId, ws), gte(auditEvents.createdAt, since), action ? eq(auditEvents.action, action as never) : undefined))
            .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id)).limit(PAGE).offset(offset);
          for (const { e, email } of rows) lines.push(csvRow([e.createdAt, email ?? '', e.action, e.resourceType ?? '', e.resourceId ?? '', e.ip ?? '', JSON.stringify(e.metadata ?? {})]));
          if (rows.length < PAGE) break;
        }
      } else if (row.kind === 'usage') {
        lines.push(csvRow(['time', 'user', 'feature', 'model', 'tier', 'input_tokens', 'output_tokens', 'latency_ms']));
        for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
          const rows = await db.select({ u: usageEvents, email: users.email }).from(usageEvents).leftJoin(users, eq(users.id, usageEvents.userId))
            .where(and(eq(usageEvents.workspaceId, ws), gte(usageEvents.createdAt, since)))
            .orderBy(desc(usageEvents.createdAt), desc(usageEvents.id)).limit(PAGE).offset(offset);
          for (const { u, email } of rows) lines.push(csvRow([u.createdAt, email ?? '', u.feature, u.model, u.tier ?? '', u.inputTokens, u.outputTokens, u.latencyMs ?? '']));
          if (rows.length < PAGE) break;
        }
      } else {
        lines.push(csvRow(['time', 'user', 'thread_id', 'thread_title', 'query']));
        for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
          const rows = await db.select({ m: messages, t: threads, email: users.email }).from(messages)
            .innerJoin(threads, eq(threads.id, messages.threadId)).leftJoin(users, eq(users.id, threads.ownerId))
            .where(and(eq(threads.workspaceId, ws), eq(messages.role, 'user'), gte(messages.createdAt, since)))
            .orderBy(desc(messages.createdAt), desc(messages.id)).limit(PAGE).offset(offset);
          for (const { m, t, email } of rows) lines.push(csvRow([m.createdAt, email ?? '', t.id, t.title, m.content.slice(0, 10_000)]));
          if (rows.length < PAGE) break;
        }
      }
      const csv = Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
      const key = await retrieval().workspaceDataKey(ws);
      const storageKey = `${ws}/exports/${id}.csv.enc`;
      await retrieval().getStorage().put(storageKey, encryptBytes(key, csv));
      await db.update(adminExports).set({ status: 'ready', storageKey, rowCount: lines.length - 1, sizeBytes: csv.length, finishedAt: new Date(), error: null })
        .where(eq(adminExports.id, id));
    } catch (e) {
      this.logger.error(`export ${id} failed: ${(e as Error).message}`);
      await db.update(adminExports).set({ status: 'failed', error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(adminExports.id, id));
    }
  }

  /** Marks past-expiry exports expired and deletes their blobs; stale running jobs (process restart) are failed. */
  async expire(workspaceId?: string): Promise<number> {
    const db = getDb();
    const now = new Date();
    const scope = workspaceId ? eq(adminExports.workspaceId, workspaceId) : undefined;
    const old = await db.select().from(adminExports).where(and(lt(adminExports.expiresAt, now), eq(adminExports.status, 'ready'), scope));
    for (const r of old) {
      if (r.storageKey) await retrieval().getStorage().delete(r.storageKey).catch(() => undefined);
      await db.update(adminExports).set({ status: 'expired', storageKey: null }).where(eq(adminExports.id, r.id));
    }
    await db.update(adminExports).set({ status: 'failed', error: 'Interrupted' })
      .where(and(eq(adminExports.status, 'running'), lt(adminExports.createdAt, new Date(Date.now() - 30 * 60_000)), scope));
    return old.length;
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

