import { getDb } from './client.js';
import { notifications } from './schema-phase2.js';

export interface NotifyInput {
  workspaceId: string;
  /** One or more recipients. Duplicates are ignored. */
  userIds: string[];
  /** Short machine kind, e.g. 'task.assigned', 'space.approval', 'watch.digest', 'contract.reviewed'. */
  kind: string;
  title: string;
  body?: string;
  /** In-app path, e.g. `/matters/<id>?task=<id>`. */
  link?: string | null;
}

export type NotificationRow = typeof notifications.$inferSelect;

/**
 * Creates in-app notifications. Pass `publish` (from @edura/queue: `(uid, row) => publish(channel.notifications(uid), {type:'notification', notification: row})`)
 * to push them live; without it they appear on the next poll.
 */
export async function notify(
  input: NotifyInput,
  publish?: (userId: string, row: NotificationRow) => Promise<void> | void,
): Promise<NotificationRow[]> {
  const ids = [...new Set(input.userIds.filter(Boolean))];
  if (!ids.length) return [];
  const rows = await getDb().insert(notifications).values(ids.map((userId) => ({
    workspaceId: input.workspaceId, userId, kind: input.kind, title: input.title.slice(0, 300),
    body: (input.body ?? '').slice(0, 2000), link: input.link ?? null,
  }))).returning();
  if (publish) for (const r of rows) await Promise.resolve(publish(r.userId, r)).catch(() => undefined);
  return rows;
}
