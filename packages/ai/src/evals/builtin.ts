import { and, asc, eq, evalCases, evalSets, getDb, isNull, sql } from '@edura/db';
import { BUILT_IN_SETS } from './sets/index.js';

// Built-in golden sets are defined in code and upserted into eval_sets / eval_cases with workspaceId null.
// Upserts run in one transaction under an advisory lock, so the API and the worker cannot seed twice.
// Unique indexes do not cover NULL workspace ids, so the lookup is done here.

type EvalSetRow = typeof evalSets.$inferSelect;

let seeded: Promise<void> | null = null;

/** Seed (or refresh, when the definition version changed) the built-in sets. Idempotent; runs once per process. */
export function ensureBuiltInSets(): Promise<void> {
  seeded ??= seedBuiltInSets().catch((err) => {
    seeded = null;
    throw err;
  });
  return seeded;
}

async function seedBuiltInSets(): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('edura:eval-sets:builtin'))`);
    for (const def of BUILT_IN_SETS) {
      const [row] = await tx.select().from(evalSets)
        .where(and(isNull(evalSets.workspaceId), eq(evalSets.slug, def.slug)));
      if (row && row.version === def.version) continue;

      let setId: string;
      if (row) {
        setId = row.id;
        await tx.update(evalSets).set({ feature: def.feature, name: def.name, description: def.description, version: def.version, updatedAt: new Date() })
          .where(eq(evalSets.id, setId));
      } else {
        const [ins] = await tx.insert(evalSets).values({
          workspaceId: null, feature: def.feature, slug: def.slug, name: def.name, description: def.description, version: def.version,
        }).returning({ id: evalSets.id });
        setId = ins!.id;
      }

      // Update cases in place by ordinal so existing run results keep pointing at a case row.
      const existing = await tx.select({ id: evalCases.id, ordinal: evalCases.ordinal }).from(evalCases)
        .where(eq(evalCases.setId, setId)).orderBy(asc(evalCases.ordinal));
      const byOrdinal = new Map(existing.map((c) => [c.ordinal, c.id]));
      for (const [i, c] of def.cases.entries()) {
        const values = {
          input: c.input,
          expected: c.expected,
          rubric: c.rubric as unknown as Record<string, unknown>[],
          fixtures: c.fixtures as unknown as Record<string, unknown>[],
        };
        const id = byOrdinal.get(i);
        if (id) await tx.update(evalCases).set(values).where(eq(evalCases.id, id));
        else await tx.insert(evalCases).values({ setId, ordinal: i, ...values });
      }
      const extra = existing.filter((c) => c.ordinal >= def.cases.length).map((c) => c.id);
      for (const id of extra) await tx.delete(evalCases).where(eq(evalCases.id, id));
    }
  });
}

/** Sets visible to a workspace: the built-in sets plus any the workspace owns (none are created yet). */
export async function visibleEvalSets(workspaceId: string): Promise<EvalSetRow[]> {
  await ensureBuiltInSets();
  return getDb().select().from(evalSets)
    .where(sql`${evalSets.workspaceId} is null or ${evalSets.workspaceId} = ${workspaceId}`)
    .orderBy(asc(evalSets.feature), asc(evalSets.slug));
}

/** Loads a set the workspace may use (built-in or its own), or null. */
export async function findEvalSet(workspaceId: string, setId: string): Promise<EvalSetRow | null> {
  await ensureBuiltInSets();
  const [row] = await getDb().select().from(evalSets)
    .where(and(eq(evalSets.id, setId), sql`${evalSets.workspaceId} is null or ${evalSets.workspaceId} = ${workspaceId}`));
  return row ?? null;
}
