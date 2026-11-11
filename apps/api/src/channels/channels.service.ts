// Phase 4 — Channels: shared API helpers (acting-user auth contexts, inbox DTOs, webhook URLs, system audit).
import { Logger } from '@nestjs/common';
import { and, auditEvents, channelInboxes, eq, getDb, memberships, users, workspaces } from '@edura/db';
import type { AuditAction, ChannelInboxDTO } from '@edura/shared';
import type { AuthContext } from '../common/types.js';

const logger = new Logger('Channels');

export type InboxRow = typeof channelInboxes.$inferSelect;
export interface InboxMeta { address?: string | null; notify?: boolean; lastInboundAt?: string; inboundCount?: number }

export const inboxMeta = (row: { metadata: unknown }): InboxMeta => (row.metadata ?? {}) as InboxMeta;

/** Public base URL of the API (webhook URLs shown to admins). */
export function apiPublicBase(): string {
  return (process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.API_PORT ?? 4000}`).trim().replace(/\/+$/, '');
}

export function inboxWebhookUrl(token: string): string {
  return `${apiPublicBase()}/api/channels/email/${token}`;
}

export function inboxDTO(row: InboxRow): ChannelInboxDTO {
  const m = inboxMeta(row);
  const domain = (process.env.INBOUND_EMAIL_DOMAIN ?? '').trim();
  return {
    id: row.id,
    kind: 'email',
    target: row.target,
    token: row.token,
    address: m.address ?? (domain ? `${row.token}@${domain}` : null),
    enabled: row.enabled,
    notify: m.notify !== false,
    webhookUrl: inboxWebhookUrl(row.token),
    lastInboundAt: m.lastInboundAt ?? null,
    inboundCount: m.inboundCount ?? 0,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * An AuthContext for a workspace member acting through a channel (the Slack acting user, the recipient of a
 * task email). Null when the user is inactive, not a member, or a guest. Access checks then run as that user.
 */
export async function authContextFor(workspaceId: string, userId: string, ip: string | null = null): Promise<AuthContext | null> {
  const db = getDb();
  const [row] = await db.select({ user: users, role: memberships.role }).from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId))).limit(1);
  if (!row || !row.user.active || row.role === 'guest') return null;
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!workspace) return null;
  return { sessionId: 'channel', user: row.user, workspace, role: row.role, ip };
}

/** The workspace member with this email, or null. */
export async function memberByEmail(workspaceId: string, email: string): Promise<{ id: string; name: string; role: string } | null> {
  if (!email) return null;
  const [row] = await getDb().select({ id: users.id, name: users.name, role: memberships.role, active: users.active }).from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(and(eq(memberships.workspaceId, workspaceId), eq(users.email, email.trim().toLowerCase()))).limit(1);
  return row && row.active ? { id: row.id, name: row.name, role: row.role } : null;
}

/** Audit for webhook-driven actions (no user). Never throws. */
export async function auditSystem(workspaceId: string, action: AuditAction, resource: { type: string; id: string } | null, metadata: Record<string, unknown>, ip: string | null = null): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({
      workspaceId, userId: null, action, resourceType: resource?.type ?? null, resourceId: resource?.id ?? null, metadata, ip,
    });
  } catch (e) {
    logger.warn(`audit ${action} failed: ${(e as Error).message}`);
  }
}
