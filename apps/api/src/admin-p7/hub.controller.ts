import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, getDb, inArray, isNull, notifications, or, sql } from '@edura/db';
import {
  MarkGroupReadSchema, NOTIFICATION_GROUPS, NOTIFICATION_GROUP_RULES, NotificationHubQuerySchema, notificationGroups,
  type HubNotificationDTO, type NotificationGroup, type NotificationHubDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';

type SQL = ReturnType<typeof sql>;

/** SQL condition for one notification group (exact kinds plus LIKE patterns). */
export function groupCondition(group: NotificationGroup): SQL {
  const rule = NOTIFICATION_GROUP_RULES[group];
  const parts: SQL[] = [];
  if (rule.kinds.length) parts.push(inArray(notifications.kind, [...rule.kinds]));
  for (const p of rule.patterns) parts.push(sql`${notifications.kind} like ${p}`);
  return or(...parts)!;
}

/** G4: the notifications hub (full page). Reads and writes only the caller's own rows. */
@Controller('notifications')
export class NotificationHubController {
  /** Filtered, keyset-paginated list with per-group counts. */
  @Get('hub')
  async hub(@Auth() auth: AuthContext, @ZQuery(NotificationHubQuerySchema) q: z.infer<typeof NotificationHubQuerySchema>): Promise<NotificationHubDTO> {
    const db = getDb();
    const limit = q.limit ?? 30;
    const mine = and(eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id))!;
    const unreadOnly = q.unread === '1' || q.unread === 'true';
    const conds: SQL[] = [mine];
    if (unreadOnly) conds.push(isNull(notifications.readAt));
    if (q.group) conds.push(groupCondition(q.group));
    if (q.cursor) {
      assertUuid(q.cursor, 'Cursor');
      conds.push(sql`(${notifications.createdAt}, ${notifications.id}) < (select n2.created_at, n2.id from notifications n2 where n2.id = ${q.cursor}::uuid and n2.user_id = ${auth.user.id}::uuid)`);
    }
    const rows = await db.select().from(notifications).where(and(...conds))
      .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(limit + 1);
    const page = rows.slice(0, limit);

    const byKind = await db.select({
      kind: notifications.kind,
      total: sql<number>`count(*)::int`,
      unread: sql<number>`(count(*) filter (where ${notifications.readAt} is null))::int`,
    }).from(notifications).where(mine).groupBy(notifications.kind);
    const counts = Object.fromEntries(
      (['all', ...NOTIFICATION_GROUPS] as const).map((g) => [g, { total: 0, unread: 0 }]),
    ) as NotificationHubDTO['counts'];
    for (const r of byKind) {
      counts.all.total += r.total; counts.all.unread += r.unread;
      for (const g of notificationGroups(r.kind)) { counts[g].total += r.total; counts[g].unread += r.unread; }
    }
    return {
      items: page.map((n): HubNotificationDTO => ({
        id: n.id, kind: n.kind, groups: notificationGroups(n.kind), title: n.title, body: n.body,
        link: n.link && n.link.startsWith('/') && !n.link.startsWith('//') ? n.link : null,
        readAt: n.readAt ? n.readAt.toISOString() : null, createdAt: n.createdAt.toISOString(),
      })),
      nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
      unreadCount: counts.all.unread,
      counts,
    };
  }

  /** Marks the caller's unread notifications read, all of them or one group. (Not under hub/: it would match the existing :id/read route.) */
  @Post('read-group')
  @HttpCode(200)
  @AllowViewer()
  async markRead(@Auth() auth: AuthContext, @ZBody(MarkGroupReadSchema) body: z.infer<typeof MarkGroupReadSchema>): Promise<{ updated: number }> {
    const rows = await getDb().update(notifications).set({ readAt: new Date() })
      .where(and(
        eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id), isNull(notifications.readAt),
        body.group ? groupCondition(body.group) : undefined,
      ))
      .returning({ id: notifications.id });
    return { updated: rows.length };
  }
}
