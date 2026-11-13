// Phase 13 — V: the adoption rollup ticker. Once an hour (one worker at a time, through a Redis lock keyed by the
// hour), every workspace with recent activity gets its last three days of active days and daily metrics recomputed,
// and its milestones refreshed; a workspace that has never been rolled up is backfilled over 120 days.
import { tryLock } from '@edura/queue';
import { rollupAdoption, rollupAllAdoption } from '@edura/ai';

export const ADOPTION_LOCK_PREFIX = 'adoption-rollup:';

export interface AdoptionTickDeps {
  lock: (key: string, ttlSeconds: number) => Promise<boolean>;
  rollupAll: (now: Date, log: (msg: string) => void) => Promise<number>;
}

const defaults: AdoptionTickDeps = { lock: tryLock, rollupAll: rollupAllAdoption };

/** Runs the rollup at most once per UTC hour. Returns the number of workspaces rolled up (0 when skipped). */
export async function tickAdoption(now: Date, log: (msg: string) => void = () => undefined, deps: AdoptionTickDeps = defaults): Promise<number> {
  const hour = now.toISOString().slice(0, 13);
  if (!(await deps.lock(ADOPTION_LOCK_PREFIX + hour, 3600))) return 0;
  return deps.rollupAll(now, log);
}

export { rollupAdoption };
