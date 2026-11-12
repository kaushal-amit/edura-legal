import { Controller, Get, HttpCode, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, desc, eq, getDb, isNull, notifications, sql } from '@edura/db';
import { channel } from '@edura/queue';
import { NotificationQuerySchema, type NotificationDTO, type NotificationListDTO } from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { SseService } from '../common/sse.service.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZQuery } from '../common/zod.pipe.js';
import { toNotificationDTO } from './notifier.js';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly sse: SseService) {}

  /** The caller's notifications in this workspace, newest first, plus the unread count. */
  @Get()
  async list(@Auth() auth: AuthContext, @ZQuery(NotificationQuerySchema) q: z.infer<typeof NotificationQuerySchema>): Promise<NotificationListDTO> {
    const db = getDb();
    const mine = and(eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id));
    const unreadOnly = q.unread === '1' || q.unread === 'true';
    const rows = await db.select().from(notifications)
      .where(unreadOnly ? and(mine, isNull(notifications.readAt)) : mine)
      .orderBy(desc(notifications.createdAt)).limit(q.limit ?? 50);
    const [agg] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(mine, isNull(notifications.readAt)));
    return { items: rows.map(toNotificationDTO), unreadCount: agg?.n ?? 0 };
  }

  /** SSE of `{type:'notification', notification}` events from `channel.notifications(userId)`. */
  @Get('stream')
  async stream(@Auth() auth: AuthContext, @Req() req: Request, @Res() res: Response): Promise<void> {
    const stream = await this.sse.relay(req, res, channel.notifications(auth.user.id), { recheck: async () => true }); // session re-check only
    if (stream.closed) return;
    stream.send({ type: 'ready' });
  }

  @Post('read-all')
  @HttpCode(200)
  @AllowViewer()
  async readAll(@Auth() auth: AuthContext): Promise<{ updated: number }> {
    const rows = await getDb().update(notifications).set({ readAt: new Date() })
      .where(and(eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    return { updated: rows.length };
  }

  @Post(':id/read')
  @HttpCode(200)
  @AllowViewer()
  async read(@Auth() auth: AuthContext, @Param('id') id: string): Promise<NotificationDTO> {
    assertUuid(id, 'Notification');
    const db = getDb();
    const where = and(eq(notifications.id, id), eq(notifications.userId, auth.user.id), eq(notifications.workspaceId, auth.workspace.id));
    const [n] = await db.select().from(notifications).where(where).limit(1);
    if (!n) throw new NotFoundException('Notification not found');
    if (n.readAt) return toNotificationDTO(n);
    const [u] = await db.update(notifications).set({ readAt: new Date() }).where(where).returning();
    return toNotificationDTO(u!);
  }
}
