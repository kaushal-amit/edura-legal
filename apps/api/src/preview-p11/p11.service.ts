// Phase 11 — B3: shared helpers for preview terms, AI services, support requests and the sensitive-exports capability.
import { BadRequestException, ForbiddenException, HttpException, Logger } from '@nestjs/common';
import type { ZodTypeAny, z } from 'zod';
import {
  and, eq, exportPolicies, files, getDb, inArray, memberships, notify, sql, supportComments, supportRequests, users, workspaces,
  type NotificationRow,
} from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  DEFAULT_SENSITIVE_EXPORT_ROLES, SUPPORT_TARGETS,
  type PersonRefDTO, type SensitiveExportRole, type SupportCommentDTO, type SupportRequestDetailDTO, type SupportRequestSummaryDTO,
  type SupportSeverity, type SupportTier, type SupportCategory, type SupportStatus, type SupportObjectType,
} from '@edura/shared';
import { ai, retrieval } from '../common/lazy.js';
import { isAdminRole, type AuthContext } from '../common/types.js';
import { uploadName } from '../common/uploads.js';

const logger = new Logger('SupportP11');

export function parseOrThrow<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    const message = r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    throw new BadRequestException({ statusCode: 400, message: message || 'Validation failed', details: r.error.issues });
  }
  return r.data;
}

// ───────────────────────── sensitive exports ─────────────────────────

export async function exportPolicyRoles(workspaceId: string): Promise<{ roles: SensitiveExportRole[]; updatedAt: Date | null }> {
  const [row] = await getDb().select().from(exportPolicies).where(eq(exportPolicies.workspaceId, workspaceId)).limit(1);
  if (!row) return { roles: [...DEFAULT_SENSITIVE_EXPORT_ROLES], updatedAt: null };
  return { roles: row.sensitiveExportRoles as SensitiveExportRole[], updatedAt: row.updatedAt };
}

/** Owners always hold the capability; other roles only when the workspace policy lists them. */
export async function roleHasSensitiveExports(workspaceId: string, role: string): Promise<boolean> {
  if (role === 'owner') return true;
  if (role === 'guest' || role === 'viewer') return false;
  return (await exportPolicyRoles(workspaceId)).roles.includes(role as SensitiveExportRole);
}

export async function assertSensitiveExports(auth: AuthContext): Promise<void> {
  if (!(await roleHasSensitiveExports(auth.workspace.id, auth.role))) {
    throw new ForbiddenException('Your role does not hold the sensitive-exports capability (workspace usage and audit exports). An owner can grant it in Settings → Audit log.');
  }
}

// ───────────────────────── support ─────────────────────────

/** Support operators (the service provider's staff), from SUPPORT_OPERATOR_EMAILS (comma-separated). */
export function operatorEmails(): Set<string> {
  return new Set((process.env.SUPPORT_OPERATOR_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
}
export const isOperator = (auth: Pick<AuthContext, 'user'>): boolean => operatorEmails().has(auth.user.email.toLowerCase());

export type SupportRow = typeof supportRequests.$inferSelect;

export async function supportTierFor(workspaceId: string): Promise<{ tier: SupportTier; planName: string }> {
  try {
    const ctx = await ai().loadBillingContext(workspaceId);
    return { tier: ctx.ents.supportTier, planName: ctx.version.plan.name };
  } catch {
    return { tier: 'standard', planName: '' };
  }
}

export function responseDue(tier: SupportTier, severity: SupportSeverity, from: Date): Date {
  return new Date(from.getTime() + SUPPORT_TARGETS[tier][severity].responseHours * 3_600_000);
}

const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505' || /unique/i.test((e as Error)?.message ?? '');

export async function insertSupportRequest(values: Omit<typeof supportRequests.$inferInsert, 'reference'>): Promise<SupportRow> {
  const db = getDb();
  for (let attempt = 0; ; attempt++) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(supportRequests).where(eq(supportRequests.workspaceId, values.workspaceId));
    const reference = `SUP-${String(n + 1 + attempt).padStart(4, '0')}`;
    try {
      const [row] = await db.insert(supportRequests).values({ ...values, reference }).returning();
      return row!;
    } catch (e) {
      if (!isUnique(e) || attempt >= 5) throw e;
    }
  }
}

/** The caller may read the request: its requester, an admin of its workspace, or a support operator. */
export async function loadSupportRequest(auth: AuthContext, id: string): Promise<SupportRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpException('Support request not found', 404);
  const [row] = await getDb().select().from(supportRequests).where(eq(supportRequests.id, id)).limit(1);
  const operator = isOperator(auth);
  if (!row) throw new HttpException('Support request not found', 404);
  if (operator) return row;
  if (row.workspaceId !== auth.workspace.id) throw new HttpException('Support request not found', 404);
  if (row.createdBy !== auth.user.id && !isAdminRole(auth.role)) throw new HttpException('Support request not found', 404);
  return row;
}

async function people(ids: string[]): Promise<Map<string, PersonRefDTO>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const rows = await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, uniq));
  return new Map(rows.map((r) => [r.id, r]));
}

export async function supportSummaries(rows: SupportRow[]): Promise<SupportRequestSummaryDTO[]> {
  if (!rows.length) return [];
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const counts = await db.select({ id: supportComments.requestId, n: sql<number>`count(*)::int` }).from(supportComments)
    .where(inArray(supportComments.requestId, ids)).groupBy(supportComments.requestId);
  const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
  const who = await people(rows.map((r) => r.createdBy ?? ''));
  const wsIds = [...new Set(rows.map((r) => r.workspaceId))];
  const wss = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, wsIds));
  const wsName = new Map(wss.map((w) => [w.id, w.name]));
  return rows.map((r) => ({
    id: r.id, reference: r.reference, subject: r.subject, severity: r.severity as SupportSeverity, category: r.category as SupportCategory,
    status: r.status as SupportStatus, createdBy: r.createdBy ? who.get(r.createdBy) ?? null : null,
    workspace: { id: r.workspaceId, name: wsName.get(r.workspaceId) ?? '' }, commentCount: byId.get(r.id) ?? 0,
    responseDueAt: r.responseDueAt?.toISOString() ?? null, firstResponseAt: r.firstResponseAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function supportAttachments(workspaceId: string, requestId: string) {
  return getDb().select({ id: files.id, name: files.name, sizeBytes: files.sizeBytes, mimeType: files.mimeType }).from(files)
    .where(and(eq(files.workspaceId, workspaceId), sql`${files.metadata}->>'supportRequestId' = ${requestId}`)).orderBy(files.createdAt);
}

export async function supportDetail(auth: AuthContext, row: SupportRow): Promise<SupportRequestDetailDTO> {
  const db = getDb();
  const [summary] = await supportSummaries([row]);
  const comments = await db.select().from(supportComments).where(eq(supportComments.requestId, row.id)).orderBy(supportComments.createdAt).limit(500);
  const who = await people(comments.map((c) => c.authorId ?? ''));
  const atts = await supportAttachments(row.workspaceId, row.id);
  const operator = isOperator(auth);
  return {
    ...summary!,
    description: row.description,
    object: { type: (row.objectType as SupportObjectType | null) ?? null, id: row.objectId, link: row.objectLink },
    comments: comments.map((c): SupportCommentDTO => ({
      id: c.id, author: c.authorId ? who.get(c.authorId) ?? null : null, authorName: c.authorName, fromSupport: c.fromSupport,
      body: c.body, createdAt: c.createdAt.toISOString(),
    })),
    attachments: atts.map((a) => ({ id: a.id, name: a.name, sizeBytes: Number(a.sizeBytes), mimeType: a.mimeType })),
    supportTier: row.supportTier as SupportTier,
    canManage: operator || (row.workspaceId === auth.workspace.id && (isAdminRole(auth.role) || row.createdBy === auth.user.id)),
    viewerIsOperator: operator,
  };
}

export async function saveSupportFiles(a: { workspaceId: string; uploaderId: string; requestId: string; uploaded: Express.Multer.File[] }): Promise<number> {
  let saved = 0;
  for (const f of a.uploaded) {
    let row: typeof files.$inferSelect;
    try {
      row = await retrieval().saveUpload({
        workspaceId: a.workspaceId, userId: a.uploaderId, projectId: null, folderId: null, threadId: null,
        name: uploadName(f), mimeType: f.mimetype || 'application/octet-stream', buffer: f.buffer,
      });
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const e = err as Error & { statusCode?: number };
      if (e.statusCode === 400 || e.name === 'UploadValidationError') throw new BadRequestException(e.message);
      throw err;
    }
    await getDb().update(files).set({ metadata: { ...(row.metadata ?? {}), supportRequestId: a.requestId } }).where(eq(files.id, row.id));
    saved++;
  }
  return saved;
}

const publishFn = (uid: string, row: NotificationRow) => publish(channel.notifications(uid), { type: 'notification', notification: row });

async function workspaceAdminIds(workspaceId: string): Promise<string[]> {
  const rows = await getDb().select({ id: memberships.userId }).from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.role, ['owner', 'admin'])));
  return rows.map((r) => r.id);
}

/**
 * In-app notification (emailed by the worker as a `support_update` email, per each person's preferences) to the requester
 * and the workspace admins, never to the actor; plus an email to the support operators for customer-side activity.
 */
export async function notifySupport(row: SupportRow, a: { actorId: string; kind: string; title: string; body: string; toOperators: boolean }): Promise<void> {
  try {
    const recipients = new Set([...(await workspaceAdminIds(row.workspaceId)), ...(row.createdBy ? [row.createdBy] : [])]);
    recipients.delete(a.actorId);
    if (recipients.size) {
      await notify({ workspaceId: row.workspaceId, userIds: [...recipients], kind: a.kind, title: a.title.slice(0, 300), body: a.body.slice(0, 500), link: `/support/${row.id}` }, publishFn);
    }
  } catch (err) {
    logger.warn(`support notification failed: ${(err as Error).message}`);
  }
  if (!a.toOperators) return;
  const ops = [...operatorEmails()];
  if (!ops.length) return;
  try {
    const origin = ai().channelsWebOrigin();
    for (const to of ops.slice(0, 20)) {
      await ai().queueChannelsEmail({
        workspaceId: row.workspaceId, to, replyTo: null, subject: `[${row.severity}] ${row.reference}: ${a.title}`.slice(0, 300),
        body: [a.title, '', a.body, '', `Open: ${origin}/support/${row.id}`].join('\n'), metadata: { supportRequestId: row.id },
      });
    }
  } catch (err) {
    logger.warn(`support operator email failed: ${(err as Error).message}`);
  }
}
