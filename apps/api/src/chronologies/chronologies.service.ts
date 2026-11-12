import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  and, chronologies, chronologyIssues, chronologySources, entities, eq, factEntities, factIssues, facts, files, getDb, inArray,
  inconsistencies, matters, projects, sql, users,
} from '@edura/db';
import { enqueueChronology, type ChronologyJob } from '@edura/queue';
import {
  CHRONOLOGY_FACT_STATUSES, CHRONOLOGY_SIGNIFICANCE, chronologyDateIso,
  type ChronologyDatePrecision, type ChronologyDetailDTO, type ChronologyDraftDTO, type ChronologyDraftKind, type ChronologyEntityDTO,
  type ChronologyFactDTO, type ChronologyInconsistencyDTO, type ChronologyIssueDTO, type ChronologySourceDTO, type ChronologySummaryDTO,
  type Citation,
} from '@edura/shared';
import { AccessService, assertUuid, type Need, type Permission } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { wallBlocks } from '../common/screening.js';
import type { AuthContext } from '../common/types.js';

export type ChronologyRow = typeof chronologies.$inferSelect;
export type FactRow = typeof facts.$inferSelect;
export type EntityRow = typeof entities.$inferSelect;
export type IssueRow = typeof chronologyIssues.$inferSelect;
export type InconsistencyRow = typeof inconsistencies.$inferSelect;

/** A stored draft in chronologies.metadata.drafts. */
export interface StoredDraft {
  id: string; kind: ChronologyDraftKind; title: string; markdown: string; citations: Citation[]; createdAt: string;
  factsVersion: number; entityId: string | null; issueId: string | null; instructions: string; factCount: number; createdBy: string | null;
}

const iso = (d: Date | string | null | undefined) => (d ? (d instanceof Date ? d : new Date(d)).toISOString() : null);

function satisfies(p: Permission, need: Need): boolean {
  if (p === 'owner' || p === 'admin') return true;
  return need === 'view' || (need === 'edit' && p === 'edit');
}

export function factsVersionOf(c: ChronologyRow): number {
  return Number((c.metadata as Record<string, unknown> | null)?.factsVersion ?? 0) || 0;
}

export function draftsOf(c: ChronologyRow): StoredDraft[] {
  const d = (c.metadata as Record<string, unknown> | null)?.drafts;
  return Array.isArray(d) ? (d as StoredDraft[]) : [];
}

export function toDraftDTO(d: StoredDraft, factsVersion: number): ChronologyDraftDTO {
  return {
    id: d.id, kind: d.kind, title: d.title, markdown: d.markdown, citations: d.citations ?? [], entityId: d.entityId ?? null,
    issueId: d.issueId ?? null, instructions: d.instructions ?? '', factCount: d.factCount ?? 0, createdAt: d.createdAt,
    createdBy: d.createdBy ?? null, factsVersion: d.factsVersion, outdated: factsVersion > d.factsVersion,
  };
}

export function toInconsistencyDTO(r: InconsistencyRow): ChronologyInconsistencyDTO {
  return {
    id: r.id, kind: r.kind, factIds: r.factIds ?? [], explanation: r.explanation, status: r.status, resolvedBy: r.resolvedBy,
    origin: (r.metadata as Record<string, unknown> | null)?.origin === 'rule' ? 'rule' : 'ai',
    createdAt: iso(r.createdAt)!, updatedAt: iso(r.updatedAt)!,
  };
}

/** Access rules and DTO builders for chronologies (wraps the shared AccessService). */
@Injectable()
export class ChronologiesService {
  constructor(private readonly access: AccessService) {}

  /** Queue dispatch (replaced in tests so jobs run in-process instead of on a live worker). */
  dispatch: (job: ChronologyJob) => Promise<unknown> = (job) => enqueueChronology(job);

  /**
   * Owner / admin / share (walls applied by AccessService). A chronology linked to a matter is also
   * readable (view) by anyone who can read the matter, unless a wall screens the chronology. Guests only via shares.
   */
  async permission(auth: AuthContext, c: ChronologyRow): Promise<Permission | null> {
    const p = await this.access.permissionFor(auth, 'chronology', c.id, c.ownerId);
    if (p || !c.matterId || auth.role === 'guest') return p;
    if (await wallBlocks(auth, 'chronology', c.id)) return null;
    const [m] = await getDb().select({ id: matters.id, ownerId: matters.ownerId }).from(matters)
      .where(and(eq(matters.id, c.matterId), eq(matters.workspaceId, auth.workspace.id))).limit(1);
    if (!m) return null;
    return (await this.access.permissionFor(auth, 'matter', m.id, m.ownerId)) ? 'view' : null;
  }

  async chronology(auth: AuthContext, id: string, need: Need = 'view'): Promise<{ chronology: ChronologyRow; permission: Permission }> {
    assertUuid(id, 'Chronology');
    const [chronology] = await getDb().select().from(chronologies)
      .where(and(eq(chronologies.id, id), eq(chronologies.workspaceId, auth.workspace.id))).limit(1);
    if (!chronology) throw new NotFoundException('Chronology not found');
    const permission = await this.permission(auth, chronology);
    if (!permission) throw new NotFoundException('Chronology not found');
    if (!satisfies(permission, need)) throw new ForbiddenException(`You do not have ${need} access to this chronology`);
    return { chronology, permission };
  }

  async visible(auth: AuthContext, rows: ChronologyRow[]): Promise<Array<{ chronology: ChronologyRow; permission: Permission }>> {
    const out: Array<{ chronology: ChronologyRow; permission: Permission }> = [];
    for (const c of rows) {
      const p = await this.permission(auth, c);
      if (p) out.push({ chronology: c, permission: p });
    }
    return out;
  }

  async summaries(list: Array<{ chronology: ChronologyRow; permission: Permission }>): Promise<ChronologySummaryDTO[]> {
    if (!list.length) return [];
    const db = getDb();
    const ids = list.map((x) => x.chronology.id);
    const [srcCounts, factCounts, incCounts] = await Promise.all([
      db.select({ id: chronologySources.chronologyId, n: sql<number>`count(*)::int` }).from(chronologySources)
        .where(inArray(chronologySources.chronologyId, ids)).groupBy(chronologySources.chronologyId),
      db.select({ id: facts.chronologyId, n: sql<number>`count(*)::int` }).from(facts)
        .where(and(inArray(facts.chronologyId, ids), sql`${facts.status} <> 'rejected'`)).groupBy(facts.chronologyId),
      db.select({ id: inconsistencies.chronologyId, n: sql<number>`count(*)::int` }).from(inconsistencies)
        .where(and(inArray(inconsistencies.chronologyId, ids), eq(inconsistencies.status, 'open'))).groupBy(inconsistencies.chronologyId),
    ]);
    const m = (rows: { id: string; n: number }[]) => new Map(rows.map((r) => [r.id, Number(r.n)]));
    const s = m(srcCounts); const f = m(factCounts); const inc = m(incCounts);
    const names = await this.names(list.map((x) => x.chronology));
    return list.map(({ chronology: c, permission }) => ({
      id: c.id, name: c.name, description: c.description,
      // A chronology built by hand (facts, no extraction run) is 'idle' in the database but is not "not started".
      status: c.status === 'idle' && (f.get(c.id) ?? 0) > 0 ? 'ready' : c.status, error: c.error, ownerId: c.ownerId,
      ownerName: names.users.get(c.ownerId) ?? '', matterId: c.matterId, matterName: c.matterId ? names.matters.get(c.matterId) ?? null : null,
      projectId: c.projectId, projectName: c.projectId ? names.projects.get(c.projectId) ?? null : null,
      sourceCount: s.get(c.id) ?? 0, factCount: f.get(c.id) ?? 0, openInconsistencies: inc.get(c.id) ?? 0,
      permission, createdAt: iso(c.createdAt)!, updatedAt: iso(c.updatedAt)!,
    }));
  }

  private async names(rows: ChronologyRow[]) {
    const db = getDb();
    const userIds = [...new Set(rows.map((r) => r.ownerId))];
    const matterIds = [...new Set(rows.map((r) => r.matterId).filter((x): x is string => !!x))];
    const projectIds = [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))];
    const [u, m, p] = await Promise.all([
      userIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [],
      matterIds.length ? db.select({ id: matters.id, name: matters.name }).from(matters).where(inArray(matters.id, matterIds)) : [],
      projectIds.length ? db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds)) : [],
    ]);
    return {
      users: new Map(u.map((r) => [r.id, r.name])), matters: new Map(m.map((r) => [r.id, r.name])), projects: new Map(p.map((r) => [r.id, r.name])),
    };
  }

  async detail(c: ChronologyRow, permission: Permission): Promise<ChronologyDetailDTO> {
    const db = getDb();
    const [summary] = await this.summaries([{ chronology: c, permission }]);
    const [sources, byStatusRows, bySigRows, entityCounts, [{ issues } = { issues: 0 }]] = await Promise.all([
      db.select({ status: chronologySources.status, n: sql<number>`count(*)::int` }).from(chronologySources)
        .where(eq(chronologySources.chronologyId, c.id)).groupBy(chronologySources.status),
      db.select({ k: facts.status, n: sql<number>`count(*)::int` }).from(facts).where(eq(facts.chronologyId, c.id)).groupBy(facts.status),
      db.select({ k: facts.significance, n: sql<number>`count(*)::int` }).from(facts)
        .where(and(eq(facts.chronologyId, c.id), sql`${facts.status} <> 'rejected'`)).groupBy(facts.significance),
      this.entityCounts(c.id),
      db.select({ issues: sql<number>`count(*)::int` }).from(chronologyIssues).where(eq(chronologyIssues.chronologyId, c.id)),
    ]);
    const progress = { total: 0, pending: 0, extracting: 0, done: 0, failed: 0 };
    for (const r of sources) { progress[r.status] = Number(r.n); progress.total += Number(r.n); }
    const byStatus = Object.fromEntries(CHRONOLOGY_FACT_STATUSES.map((s) => [s, 0])) as ChronologyDetailDTO['byStatus'];
    for (const r of byStatusRows) byStatus[r.k] = Number(r.n);
    const bySignificance = Object.fromEntries(CHRONOLOGY_SIGNIFICANCE.map((s) => [s, 0])) as ChronologyDetailDTO['bySignificance'];
    for (const r of bySigRows) bySignificance[r.k] = Number(r.n);
    const meta = (c.metadata ?? {}) as Record<string, unknown>;
    return {
      ...summary!,
      perspective: c.perspective,
      factsVersion: factsVersionOf(c),
      progress, byStatus, bySignificance,
      entityCount: entityCounts.length,
      issueCount: Number(issues),
      topEntities: entityCounts.sort((a, b) => b.factCount - a.factCount).slice(0, 8).map((e) => ({ id: e.id, name: e.name, kind: e.kind, factCount: e.factCount })),
      draftCount: draftsOf(c).length,
      lastExtractedAt: typeof meta.lastExtractedAt === 'string' ? meta.lastExtractedAt : null,
      lastAnalyzedAt: typeof meta.lastAnalyzedAt === 'string' ? meta.lastAnalyzedAt : null,
    };
  }

  async entityCounts(chronologyId: string): Promise<ChronologyEntityDTO[]> {
    const db = getDb();
    const rows = await db.select().from(entities).where(eq(entities.chronologyId, chronologyId));
    if (!rows.length) return [];
    const counts = await db.select({ id: factEntities.entityId, n: sql<number>`count(*)::int` }).from(factEntities)
      .innerJoin(facts, eq(facts.id, factEntities.factId))
      .where(and(inArray(factEntities.entityId, rows.map((r) => r.id)), sql`${facts.status} <> 'rejected'`))
      .groupBy(factEntities.entityId);
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    return rows.map((e) => ({ id: e.id, name: e.name, kind: e.kind, description: e.description, aliases: e.aliases ?? [], factCount: byId.get(e.id) ?? 0 }))
      .sort((a, b) => b.factCount - a.factCount || a.name.localeCompare(b.name));
  }

  async issueDTOs(chronologyId: string): Promise<ChronologyIssueDTO[]> {
    const db = getDb();
    const rows = await db.select().from(chronologyIssues).where(eq(chronologyIssues.chronologyId, chronologyId));
    if (!rows.length) return [];
    const counts = await db.select({ id: factIssues.issueId, n: sql<number>`count(*)::int` }).from(factIssues)
      .innerJoin(facts, eq(facts.id, factIssues.factId))
      .where(and(inArray(factIssues.issueId, rows.map((r) => r.id)), sql`${facts.status} <> 'rejected'`))
      .groupBy(factIssues.issueId);
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    return rows.map((i) => ({
      id: i.id, name: i.name, description: i.description, factCount: byId.get(i.id) ?? 0,
      origin: ((i.metadata as Record<string, unknown> | null)?.origin === 'ai' ? 'ai' : 'manual') as 'ai' | 'manual',
    })).sort((a, b) => b.factCount - a.factCount || a.name.localeCompare(b.name));
  }

  async sources(chronologyId: string): Promise<ChronologySourceDTO[]> {
    const rows = await getDb().select({ s: chronologySources, f: { name: files.name, ext: files.ext, status: files.status, projectId: files.projectId } })
      .from(chronologySources).innerJoin(files, eq(files.id, chronologySources.fileId))
      .where(eq(chronologySources.chronologyId, chronologyId));
    return rows.map(({ s, f }) => ({
      fileId: s.fileId, name: f.name, ext: f.ext, projectId: f.projectId, fileStatus: f.status, status: s.status, factCount: s.factCount,
      error: s.error, processedAt: iso(s.processedAt), createdAt: iso(s.createdAt)!,
    })).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name));
  }

  /** Facts with their entity / issue links and source file names. */
  async factDTOs(rows: FactRow[]): Promise<ChronologyFactDTO[]> {
    if (!rows.length) return [];
    const db = getDb();
    const ids = rows.map((r) => r.id);
    const ent: { factId: string; entityId: string }[] = [];
    const iss: { factId: string; issueId: string }[] = [];
    for (let i = 0; i < ids.length; i += 1000) {
      const slice = ids.slice(i, i + 1000);
      ent.push(...await db.select().from(factEntities).where(inArray(factEntities.factId, slice)));
      iss.push(...await db.select().from(factIssues).where(inArray(factIssues.factId, slice)));
    }
    const fileIds = [...new Set(rows.map((r) => r.sourceFileId).filter((x): x is string => !!x))];
    const fileRows = fileIds.length ? await db.select({ id: files.id, name: files.name }).from(files).where(inArray(files.id, fileIds)) : [];
    const fileName = new Map(fileRows.map((f) => [f.id, f.name]));
    const group = <T extends { factId: string }>(xs: T[], k: (x: T) => string) => {
      const m = new Map<string, string[]>();
      for (const x of xs) m.set(x.factId, [...(m.get(x.factId) ?? []), k(x)]);
      return m;
    };
    const entBy = group(ent, (x) => x.entityId);
    const issBy = group(iss, (x) => x.issueId);
    return rows.map((f) => ({
      id: f.id, dateStart: iso(f.dateStart), datePrecision: f.datePrecision as ChronologyDatePrecision, dateText: f.dateText,
      dateIso: chronologyDateIso(f.dateStart, f.datePrecision), description: f.description, significance: f.significance, status: f.status,
      origin: f.origin, sourceFileId: f.sourceFileId, sourceFileName: f.sourceFileId ? fileName.get(f.sourceFileId) ?? null : null,
      citations: f.citations ?? [], entityIds: entBy.get(f.id) ?? [], issueIds: issBy.get(f.id) ?? [],
      // "Edited" only after a real edit: manual facts created before this fix were stamped on insert but never changed.
      editedBy: f.editedBy && (f.origin !== 'manual' || f.updatedAt.getTime() - f.createdAt.getTime() > 2000) ? f.editedBy : null,
      createdAt: iso(f.createdAt)!, updatedAt: iso(f.updatedAt)!,
    }));
  }

  async fact(chronologyId: string, factId: string): Promise<FactRow> {
    assertUuid(factId, 'Fact');
    const [f] = await getDb().select().from(facts).where(and(eq(facts.id, factId), eq(facts.chronologyId, chronologyId))).limit(1);
    if (!f) throw new NotFoundException('Fact not found');
    return f;
  }

  /** Ids that all belong to this chronology (entities or issues), else 400-style not found. */
  async assertOwnIds(table: 'entities' | 'issues', chronologyId: string, ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const db = getDb();
    const rows = table === 'entities'
      ? await db.select({ id: entities.id }).from(entities).where(and(eq(entities.chronologyId, chronologyId), inArray(entities.id, unique)))
      : await db.select({ id: chronologyIssues.id }).from(chronologyIssues).where(and(eq(chronologyIssues.chronologyId, chronologyId), inArray(chronologyIssues.id, unique)));
    if (rows.length !== unique.length) throw new NotFoundException(table === 'entities' ? 'Entity not found' : 'Issue not found');
    return unique;
  }

  async setLinks(factId: string, entityIds?: string[], issueIds?: string[]): Promise<void> {
    const db = getDb();
    if (entityIds) {
      await db.delete(factEntities).where(eq(factEntities.factId, factId));
      if (entityIds.length) await db.insert(factEntities).values(entityIds.map((entityId) => ({ factId, entityId }))).onConflictDoNothing();
    }
    if (issueIds) {
      await db.delete(factIssues).where(eq(factIssues.factId, factId));
      if (issueIds.length) await db.insert(factIssues).values(issueIds.map((issueId) => ({ factId, issueId }))).onConflictDoNothing();
    }
  }

  async touch(chronologyId: string): Promise<void> {
    await getDb().update(chronologies).set({ updatedAt: new Date() }).where(eq(chronologies.id, chronologyId));
  }

  /** Bumps factsVersion so drafts generated before this change show as outdated. */
  async bump(chronologyId: string): Promise<void> {
    await getDb().update(chronologies).set({
      metadata: sql`jsonb_set(${chronologies.metadata}, '{factsVersion}', to_jsonb(coalesce((${chronologies.metadata}->>'factsVersion')::int, 0) + 1))`,
      updatedAt: new Date(),
    }).where(eq(chronologies.id, chronologyId));
    await this.syncMatter(chronologyId); // Phase 8 - H
  }

  /** Phase 8 - H3: refreshes the matter-level fact record after a fact change (marks dependent drafts outdated). Never throws. */
  async syncMatter(chronologyId: string | null, matterId?: string | null): Promise<void> {
    try {
      const ids = new Set<string>();
      if (matterId) ids.add(matterId);
      if (chronologyId) {
        const [c] = await getDb().select({ matterId: chronologies.matterId }).from(chronologies).where(eq(chronologies.id, chronologyId)).limit(1);
        if (c?.matterId) ids.add(c.matterId);
      }
      for (const id of ids) await ai().syncMatterFacts(id);
    } catch (err) {
      console.warn('[chronologies] matter fact sync failed:', err instanceof Error ? err.message : err);
    }
  }
}
