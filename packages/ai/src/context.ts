import { auditEvents, eq, getDb, users, workspaces } from '@edura/db';
import { loadPromptMemories } from './memory-p7.js';
import { answerLanguageLine, DEFAULT_WORKSPACE_SETTINGS, resolveLocale, type AuditAction, type WorkspaceSettings } from '@edura/shared';

export async function loadSettings(workspaceId: string): Promise<WorkspaceSettings> {
  const db = getDb();
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { ...DEFAULT_WORKSPACE_SETTINGS, ...(ws?.settings ?? {}) };
}

/** User memories rendered for a system prompt (empty when memory is disabled for the workspace or the user's groups). */
export async function memoryBlock(workspaceId: string, userId: string, settings: WorkspaceSettings): Promise<string> {
  // Phase 7 F5: group rules on top of the workspace switch; same rows (and order) the memory citations are computed from.
  const rows = await loadPromptMemories(workspaceId, userId, settings);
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

/**
 * Phase 6: the "answer in <language>" instruction for a user (their own choice, else the workspace default).
 * Empty for English, so English prompts are unchanged.
 */
export async function answerLanguageBlock(userId: string, settings: WorkspaceSettings): Promise<string> {
  const [u] = await getDb().select({ locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1);
  const locale = resolveLocale({ userLocale: u?.locale ?? null, workspaceDefault: settings.defaultLocale ?? null });
  return locale === 'en' ? '' : answerLanguageLine(locale);
}
