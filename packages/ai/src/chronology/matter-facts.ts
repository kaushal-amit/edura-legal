/**
 * Phase 8 - H3: the matter-level fact record. Facts of every chronology attached to a matter are merged into `matter_facts`
 * (the same fact seen in several chronologies becomes one record). When an accepted fact changes, or a fact is rejected or
 * removed, work product built on it (chronology drafts, memos) is marked outdated through `matter_fact_dependents`.
 * The per-chronology `factsVersion` flag stays as it was; this adds the matter view and the precise reason.
 */
import { createHash } from 'node:crypto';
import { and, chronologies, eq, facts, getDb, inArray, matterFactDependents, matterFacts, matters, sql } from '@edura/db';
import type { Citation } from '@edura/shared';
import { audit } from '../context.js';
import { descriptionSimilarity } from './text.js';

type FactRow = typeof facts.$inferSelect;
export type MatterFactStatus = 'proposed' | 'accepted' | 'rejected';

/** Same date (day), or both undated, and similar wording. */
const SIMILAR = 0.6;
const dayKey = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : 'undated');
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const SIG_ORDER = { key: 3, relevant: 2, background: 1 } as Record<string, number>;

export function rollupStatus(statuses: string[]): MatterFactStatus {
  if (statuses.includes('accepted')) return 'accepted';
  if (statuses.includes('proposed')) return 'proposed';
  return 'rejected';
}

/** Groups facts that describe the same event (pure; exported for tests). Order of the input decides the representative. */
export function groupMatterFacts<T extends { description: string; dateStart: Date | null }>(rows: T[]): T[][] {
  const groups: T[][] = [];
  for (const f of rows) {
    const g = groups.find((grp) => dayKey(grp[0]!.dateStart) === dayKey(f.dateStart) && grp.some((m) => descriptionSimilarity(m.description, f.description) >= SIMILAR));
    if (g) g.push(f); else groups.push([f]);
  }
  return groups;
}

function unionCitations(rows: FactRow[]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  for (const f of rows) for (const c of f.citations ?? []) {
    const key = `${c.target.kind === 'file' ? c.target.chunkId : c.target.snippetId}|${c.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, index: out.length + 1 });
    if (out.length >= 6) return out;
  }
  return out;
}

export interface MatterFactsSyncResult { created: number; updated: number; removed: number; outdated: number }

const short = (s: string) => (s.length > 90 ? `${s.slice(0, 87)}...` : s);

/** Marks the dependents that were built on `rowId` at an older version as outdated. Returns how many changed. */
async function markDependentsOutdated(matterId: string, rowId: string, newVersion: number, reason: string): Promise<{ id: string; title: string }[]> {
  const res = await getDb().update(matterFactDependents).set({ outdated: true, outdatedReason: reason.slice(0, 500), outdatedAt: new Date() })
    .where(and(
      eq(matterFactDependents.matterId, matterId), eq(matterFactDependents.outdated, false),
      sql`${matterFactDependents.basis} ? ${rowId}`, sql`coalesce((${matterFactDependents.basis} ->> ${rowId})::int, 0) < ${newVersion}`,
    )).returning({ id: matterFactDependents.id, title: matterFactDependents.title });
  return res;
}

/**
 * Rebuilds the matter's fact record from its chronologies. Idempotent. Detects accepted facts that changed and facts that
 * were rejected or removed, and marks dependent work product outdated.
 */
export async function syncMatterFacts(matterId: string, opts: { userId?: string | null } = {}): Promise<MatterFactsSyncResult> {
  const db = getDb();
  const result: MatterFactsSyncResult = { created: 0, updated: 0, removed: 0, outdated: 0 };
  const [matter] = await db.select({ id: matters.id, workspaceId: matters.workspaceId }).from(matters).where(eq(matters.id, matterId)).limit(1);
  if (!matter) return result;
  const chrons = await db.select({ id: chronologies.id }).from(chronologies)
    .where(and(eq(chronologies.matterId, matterId), eq(chronologies.workspaceId, matter.workspaceId)));
  const chronIds = chrons.map((c) => c.id);
  const factRows: FactRow[] = chronIds.length
    ? await db.select().from(facts).where(inArray(facts.chronologyId, chronIds)).orderBy(sql`${facts.dateStart} asc nulls last`, facts.createdAt)
    : [];
  const existing = await db.select().from(matterFacts).where(eq(matterFacts.matterId, matterId));
  const claimed = new Set<string>();
  const usedKeys = new Set(existing.map((r) => r.dedupeKey));
  const bumps: { id: string; version: number; reason: string; description: string }[] = [];

  const groups = groupMatterFacts(factRows);
  for (const grp of groups) {
    const ids = grp.map((f) => f.id);
    const status = rollupStatus(grp.map((f) => f.status));
    const rep = grp.find((f) => f.status === 'accepted') ?? grp.find((f) => f.status === 'proposed') ?? grp[0]!;
    const hash = sha(`${norm(rep.description)}|${dayKey(rep.dateStart)}|${rep.dateText}`);
    const significance = grp.map((f) => f.significance).sort((a, b) => (SIG_ORDER[b] ?? 0) - (SIG_ORDER[a] ?? 0))[0] ?? 'relevant';
    const values = {
      dateStart: rep.dateStart, dateText: rep.dateText, description: rep.description, significance, status,
      factIds: ids, chronologyIds: [...new Set(grp.map((f) => f.chronologyId))], citations: unionCitations(grp), updatedAt: new Date(),
    };
    // The existing record with the most facts in common.
    const match = existing.filter((r) => !claimed.has(r.id))
      .map((r) => ({ r, n: (r.factIds ?? []).filter((x) => ids.includes(x)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)[0]?.r;
    if (!match) {
      let key = `${dayKey(rep.dateStart)}|${sha(norm(rep.description))}`;
      for (let n = 2; usedKeys.has(key); n++) key = `${dayKey(rep.dateStart)}|${sha(norm(rep.description))}#${n}`;
      usedKeys.add(key);
      await db.insert(matterFacts).values({ workspaceId: matter.workspaceId, matterId, dedupeKey: key, ...values, metadata: { contentHash: hash } });
      result.created++;
      continue;
    }
    claimed.add(match.id);
    const prevHash = (match.metadata as Record<string, unknown> | null)?.contentHash;
    const prevStatus = match.status as MatterFactStatus;
    let reason: string | null = null;
    if (prevStatus !== 'rejected') {
      if (status === 'rejected') reason = 'was rejected';
      else if (prevStatus === 'accepted' && status !== 'accepted') reason = 'is no longer accepted';
      else if (prevStatus === 'accepted' && prevHash && prevHash !== hash) reason = 'was changed';
    }
    const changed = match.description !== values.description || match.status !== status || match.dateText !== values.dateText
      || JSON.stringify(match.factIds) !== JSON.stringify(ids) || JSON.stringify(match.chronologyIds) !== JSON.stringify(values.chronologyIds);
    const version = reason ? match.changeVersion + 1 : match.changeVersion;
    if (changed || reason) {
      await db.update(matterFacts).set({ ...values, changeVersion: version, metadata: { ...(match.metadata ?? {}), contentHash: hash } }).where(eq(matterFacts.id, match.id));
      result.updated++;
    }
    if (reason) bumps.push({ id: match.id, version, reason, description: match.description });
  }

  // Records whose chronology facts are all gone (fact deleted, chronology detached).
  for (const r of existing.filter((x) => !claimed.has(x.id))) {
    if (r.status !== 'rejected') bumps.push({ id: r.id, version: r.changeVersion + 1, reason: 'was removed', description: r.description });
    await db.delete(matterFacts).where(eq(matterFacts.id, r.id));
    result.removed++;
  }

  for (const b of bumps) {
    const changed = await markDependentsOutdated(matterId, b.id, b.version, `The fact "${short(b.description)}" ${b.reason}.`);
    result.outdated += changed.length;
    if (changed.length) {
      await audit({
        workspaceId: matter.workspaceId, userId: opts.userId ?? null, action: 'matter.fact_outdated', resourceType: 'matter', resourceId: matterId,
        metadata: { factId: b.id, reason: b.reason, dependents: changed.map((c) => c.id) },
      });
    }
  }
  return result;
}

/**
 * Records that a piece of work product (a chronology draft) was built on the given chronology facts, at the matter facts'
 * current versions. Re-registering replaces the basis and clears the outdated flag.
 */
export async function registerFactDependent(a: {
  matterId: string; kind: 'chronology_draft' | 'memo' | 'other'; resourceType: string; resourceId: string; subId?: string; title: string; factIds: string[];
}): Promise<void> {
  const db = getDb();
  const [matter] = await db.select({ workspaceId: matters.workspaceId }).from(matters).where(eq(matters.id, a.matterId)).limit(1);
  if (!matter) return;
  const rows = await db.select({ id: matterFacts.id, version: matterFacts.changeVersion, factIds: matterFacts.factIds }).from(matterFacts).where(eq(matterFacts.matterId, a.matterId));
  const wanted = new Set(a.factIds);
  const basis: Record<string, number> = {};
  for (const r of rows) if ((r.factIds ?? []).some((f) => wanted.has(f))) basis[r.id] = r.version;
  const subId = a.subId ?? '';
  await db.insert(matterFactDependents).values({
    workspaceId: matter.workspaceId, matterId: a.matterId, kind: a.kind, resourceType: a.resourceType, resourceId: a.resourceId, subId, title: a.title.slice(0, 300), basis,
  }).onConflictDoUpdate({
    target: [matterFactDependents.resourceId, matterFactDependents.subId],
    set: { matterId: a.matterId, title: a.title.slice(0, 300), basis, outdated: false, outdatedReason: null, outdatedAt: null },
  });
}

export async function removeFactDependent(resourceId: string, subId = ''): Promise<void> {
  await getDb().delete(matterFactDependents).where(and(eq(matterFactDependents.resourceId, resourceId), eq(matterFactDependents.subId, subId)));
}
