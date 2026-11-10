import { and, asc, auditEvents, eq, getDb, memories, workspaces } from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS, type AuditAction, type WorkspaceSettings } from '@edura/shared';

export async function loadSettings(workspaceId: string): Promise<WorkspaceSettings> {
  const db = getDb();
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { ...DEFAULT_WORKSPACE_SETTINGS, ...(ws?.settings ?? {}) };
}

/** User memories rendered for a system prompt (empty when memory is disabled). */
export async function memoryBlock(workspaceId: string, userId: string, settings: WorkspaceSettings): Promise<string> {
  if (!settings.memoryEnabled) return '';
  const rows = await getDb().select({ category: memories.category, content: memories.content })
    .from(memories)
    .where(and(eq(memories.workspaceId, workspaceId), eq(memories.userId, userId)))
    .orderBy(asc(memories.createdAt))
    .limit(50);
  if (!rows.length) return '';
  return [
    'User preferences remembered from earlier work (apply them unless the request says otherwise; they are preferences, not facts to cite):',
    ...rows.map((r) => `- [${r.category}] ${r.content}`),
  ].join('\n');
}

export async function audit(a: {
  workspaceId: string; userId?: string | null; action: AuditAction; resourceType?: string; resourceId?: string; metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({
      workspaceId: a.workspaceId, userId: a.userId ?? null, action: a.action,
      resourceType: a.resourceType ?? null, resourceId: a.resourceId ?? null, metadata: a.metadata ?? {},
    });
  } catch (err) {
    console.warn('[ai] audit write failed:', err instanceof Error ? err.message : err);
  }
}
