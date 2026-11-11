import { Logger } from '@nestjs/common';
import { notify, type NotificationRow, type NotifyInput } from '@edura/db';
import { channel, publish } from '@edura/queue';
import type { NotificationDTO } from '@edura/shared';

const logger = new Logger('Notify');

export const toNotificationDTO = (n: NotificationRow): NotificationDTO => ({
  id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link,
  readAt: n.readAt ? n.readAt.toISOString() : null, createdAt: n.createdAt.toISOString(),
});

/** Live push for a new notification row (contract payload: `{ type: 'notification', notification }`). */
export const publishNotification = (userId: string, row: NotificationRow): Promise<void> =>
  publish(channel.notifications(userId), { type: 'notification', notification: toNotificationDTO(row) });

/** notify() + live publish; never throws (a failed notification must not fail the user action). */
export async function sendNotification(input: NotifyInput, opts: { exclude?: string } = {}): Promise<NotificationRow[]> {
  const userIds = input.userIds.filter((u) => u && u !== opts.exclude);
  if (!userIds.length) return [];
  try {
    return await notify({ ...input, userIds }, publishNotification);
  } catch (err) {
    logger.warn(`notify ${input.kind} failed: ${(err as Error).message}`);
    return [];
  }
}
