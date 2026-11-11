/**
 * The usage-limit guard sees a call recorded in this process at once, not only when its usage cache expires,
 * so a burst of requests cannot slip past a blocking cap. Runs against the docker Postgres; skipped when unreachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { UsageLimitError } from '../src/llm/index.js';
import { invalidateUsageLimits, noteUsage, usageLimitGuard } from '../src/security/usage.js';

db.loadEnv();
async function reachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from usage_limits limit 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const ok = await reachable();

describe.skipIf(!ok)('usage guard: in-process calls count at once', () => {
  const d = db.getDb();
  const tag = randomUUID().slice(0, 8);
  let ws: string; let user: string;

  beforeAll(async () => {
    user = (await d.insert(db.users).values({ email: `ug-${tag}@test.edura.test`, name: 'ug' }).returning())[0]!.id;
    ws = (await d.insert(db.workspaces).values({ name: `UG ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning())[0]!.id;
    await d.insert(db.memberships).values({ workspaceId: ws, userId: user, role: 'owner' });
    await d.insert(db.usageLimits).values({ workspaceId: ws, scope: 'workspace', period: 'day', maxTokens: 1000, action: 'block', enabled: true });
    invalidateUsageLimits(ws);
  });

  afterAll(async () => {
    if (ws) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    await d.delete(db.users).where(db.eq(db.users.id, user));
    await db.closeDb();
  });

  const ctx = () => ({ workspaceId: ws, userId: user, feature: 'assist', tier: 'standard' as const, task: undefined });

  it('passes under the cap, then blocks right after a recorded call crosses it', async () => {
    await expect(usageLimitGuard(ctx() as never)).resolves.toBeUndefined();
    noteUsage({ workspaceId: ws, userId: user, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 900, outputTokens: 200, latencyMs: 1 });
    await expect(usageLimitGuard(ctx() as never)).rejects.toBeInstanceOf(UsageLimitError);
  });

  it('ignores calls from other workspaces', async () => {
    invalidateUsageLimits(ws);
    await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, ws));
    await expect(usageLimitGuard(ctx() as never)).resolves.toBeUndefined();
    noteUsage({ workspaceId: randomUUID(), userId: user, feature: 'assist', model: 'm', tier: 'standard', inputTokens: 5000, outputTokens: 0, latencyMs: 1 });
    await expect(usageLimitGuard(ctx() as never)).resolves.toBeUndefined();
  });
});
