// Phase 8 — M: emails for in-app notifications (task assignment, review requests, sharing, intake updates, retention
// and deadline warnings, exports ready, agent runs finished), sent from the channels queue (never from a request).
//  - Respects per-user preferences (email_preferences): each type can be off, and a user can ask for one daily digest.
//  - Emails carry titles and links only, never document contents or notification bodies.
//  - Idempotent: a notification is emailed at most once (outbound_messages.metadata.notificationId / notificationIds).
import pino from 'pino';
import {
  and, emailPreferences, eq, getDb, gt, inArray, isNull, notifications, outboundMessages, sql, users, workspaces,
} from '@edura/db';
import { channelsWebOrigin, queueChannelsEmail } from '@edura/ai';
import { emailTypeForKind, type EmailType } from '@edura/shared';

const log = pino({ name: 'edura-email', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const WINDOW_MS = 24 * 3600_000;
const BATCH = 1000;
const DIGEST_EVERY_MS = 23 * 3600_000;
const RETENTION_WARN_DAYS = 7;

export type EmailPrefs = { types: Record<string, boolean>; digest: boolean; lastDigestAt: Date | null };
export const prefKey = (workspaceId: string, userId: string): string => `${workspaceId}:${userId}`;
export const typeEnabled = (p: EmailPrefs | undefined, t: EmailType): boolean => p?.types?.[t] !== false;

export async function loadPrefs(userIds: string[]): Promise<Map<string, EmailPrefs>> {
  const out = new Map<string, EmailPrefs>();
  if (!userIds.length) return out;
  const rows = await getDb().select().from(emailPreferences).where(inArray(emailPreferences.userId, userIds));
  for (const r of rows) out.set(prefKey(r.workspaceId, r.userId), { types: r.types ?? {}, digest: r.digest, lastDigestAt: r.lastDigestAt });
  return out;
}

/** Subject and text of a single notification email: title and link only. */
export function notificationEmailText(n: { title: string; link: string | null }, origin: string): string {
  return [n.title, '', n.link ? `Open it: ${origin}${n.link}` : `Open Edura Legal: ${origin}`, '', `-- You can choose which emails you get in Settings: ${origin}/settings`].join('\n');
}

export function digestEmailText(items: { title: string; link: string | null }[], origin: string): string {
  const lines = items.slice(0, 50).map((n) => `- ${n.title}${n.link ? `\n  ${origin}${n.link}` : ''}`);
  return [`You have ${items.length} update${items.length === 1 ? '' : 's'} in the last day:`, '', ...lines, ...(items.length > 50 ? [`...and ${items.length - 50} more`] : []), '', `-- Change or stop this digest in Settings: ${origin}/settings`].join('\n');
}

/** Sends the pending notification emails. Returns how many emails were queued. */
export async function sendNotificationEmails(now: Date, opts: { workspaceId?: string; enqueue?: boolean } = {}): Promise<number> {
  const db = getDb();
  const since = new Date(now.getTime() - WINDOW_MS);
  const rows = await db.select({ n: notifications, email: users.email, active: users.active }).from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .where(and(
      gt(notifications.createdAt, since), isNull(notifications.readAt),
      ...(opts.workspaceId ? [eq(notifications.workspaceId, opts.workspaceId)] : []),
      sql`not exists (select 1 from ${outboundMessages} o where o.workspace_id = ${notifications.workspaceId} and (o.metadata->>'notificationId' = ${notifications.id}::text or o.metadata->'notificationIds' ? ${notifications.id}::text))`,
    ))
    .orderBy(notifications.createdAt).limit(BATCH);
  const eligible = rows.filter((r) => r.active && r.email && emailTypeForKind(r.n.kind));
  if (!eligible.length) return 0;
  const prefs = await loadPrefs([...new Set(eligible.map((r) => r.n.userId))]);
  const origin = channelsWebOrigin();
  let queued = 0;

  const digests = new Map<string, { workspaceId: string; userId: string; email: string; items: typeof eligible }>();
  for (const r of eligible) {
    const type = emailTypeForKind(r.n.kind)!;
    const p = prefs.get(prefKey(r.n.workspaceId, r.n.userId));
    if (!typeEnabled(p, type)) continue;
    if (p?.digest) {
      const k = prefKey(r.n.workspaceId, r.n.userId);
      const d = digests.get(k) ?? { workspaceId: r.n.workspaceId, userId: r.n.userId, email: r.email, items: [] };
      d.items.push(r);
      digests.set(k, d);
      continue;
    }
    await queueChannelsEmail({
      workspaceId: r.n.workspaceId, to: r.email, replyTo: null, subject: r.n.title.slice(0, 300),
      body: notificationEmailText(r.n, origin),
      metadata: { notificationId: r.n.id, userId: r.n.userId, kind: r.n.kind, emailType: type },
      enqueue: opts.enqueue,
    });
    queued++;
  }

  for (const [k, d] of digests) {
    const last = prefs.get(k)?.lastDigestAt;
    if (last && now.getTime() - last.getTime() < DIGEST_EVERY_MS) continue;
    await queueChannelsEmail({
      workspaceId: d.workspaceId, to: d.email, replyTo: null,
      subject: `Your Edura Legal digest: ${d.items.length} update${d.items.length === 1 ? '' : 's'}`,
      body: digestEmailText(d.items.map((x) => x.n), origin),
      metadata: { userId: d.userId, kind: 'digest', emailType: 'digest', notificationIds: d.items.map((x) => x.n.id) },
      enqueue: opts.enqueue,
    });
    await db.update(emailPreferences).set({ lastDigestAt: now })
      .where(and(eq(emailPreferences.workspaceId, d.workspaceId), eq(emailPreferences.userId, d.userId)));
    queued++;
  }
  return queued;
}

/**
 * Retention warnings: Assist conversations are removed when they have not been updated for the workspace's retention
 * period. Their owners get a 'retention.upcoming' notification a few days before (once per thread and period).
 */
export async function warnRetentionDeadlines(now: Date, opts: { workspaceId?: string } = {}): Promise<number> {
  const db = getDb();
  const wss = await db.select({ id: workspaces.id, settings: workspaces.settings }).from(workspaces)
    .where(opts.workspaceId ? eq(workspaces.id, opts.workspaceId) : undefined);
  let n = 0;
  for (const ws of wss) {
    const days = Number((ws.settings as { retentionDays?: number } | null)?.retentionDays ?? 0);
    if (!(days > RETENTION_WARN_DAYS)) continue;
    const from = new Date(now.getTime() - days * 86_400_000);
    const to = new Date(now.getTime() - (days - RETENTION_WARN_DAYS) * 86_400_000);
    const rows = await db.execute<{ owner_id: string; cnt: number }>(sql`
      select t.owner_id, count(*)::int as cnt from threads t
      where t.workspace_id = ${ws.id} and t.updated_at >= ${from.toISOString()}::timestamptz and t.updated_at < ${to.toISOString()}::timestamptz
        and not exists (select 1 from notifications x where x.user_id = t.owner_id and x.kind = 'retention.upcoming' and x.created_at > now() - make_interval(days => ${RETENTION_WARN_DAYS}))
      group by t.owner_id limit 200`);
    for (const r of rows as unknown as { owner_id: string; cnt: number }[]) {
      await db.insert(notifications).values({
        workspaceId: ws.id, userId: r.owner_id, kind: 'retention.upcoming',
        title: `${r.cnt} conversation${r.cnt === 1 ? '' : 's'} will be removed by retention within ${RETENTION_WARN_DAYS} days`,
        body: '', link: '/',
      });
      n++;
    }
  }
  return n;
}

let startupWarned = false;
export async function emailTick(now: Date): Promise<void> {
  if (!startupWarned) {
    startupWarned = true;
    const { warnIfEmailNotDelivering } = await import('@edura/ai');
    warnIfEmailNotDelivering((m) => log.warn(m));
  }
  for (const [name, fn] of [['retention-warnings', warnRetentionDeadlines], ['notification-emails', sendNotificationEmails]] as const) {
    try {
      const n = await fn(now);
      if (n) log.info({ step: name, n }, 'email tick');
    } catch (e) {
      log.error({ step: name, err: e instanceof Error ? e.message : String(e) }, 'email tick step failed');
    }
  }
}
