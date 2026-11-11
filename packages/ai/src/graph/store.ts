/**
 * Knowledge-graph storage: idempotent node and edge upserts over `kg_nodes` / `kg_edges`.
 *
 * Public-law nodes have `workspaceId` null. Postgres treats nulls as distinct in the unique index, so node
 * upserts serialise on an advisory lock per (workspace, kind, key) and merge in code instead of relying on
 * ON CONFLICT. Workspace nodes carry `metadata.anchors`: the workspace objects (contract, matter, chronology,
 * file, research run) that justify them; a node is visible to a user who can see any of its anchors.
 */
import { and, eq, getDb, inArray, isNull, kgEdges, kgNodes, or, sql, type KgEdgeKind, type KgNodeKind } from '@edura/db';
import type { GraphEvidence, KgEdgeSourceValue } from '@edura/shared';

export type KgNodeRow = typeof kgNodes.$inferSelect;
export type KgEdgeRow = typeof kgEdges.$inferSelect;

export type AnchorType = 'contract' | 'matter' | 'chronology' | 'file' | 'research';
export interface Anchor { type: AnchorType; id: string }

export interface NodeInput {
  workspaceId: string | null;
  kind: KgNodeKind;
  externalKey: string;
  label: string;
  /** Merged into the existing data (undefined values are ignored). */
  data?: Record<string, unknown>;
  anchors?: Anchor[];
  /** Keep the stored label when the node exists (the new label is a weaker fallback). */
  keepLabel?: boolean;
}

export interface EdgeInput {
  workspaceId: string | null;
  fromId: string;
  toId: string;
  kind: KgEdgeKind;
  treatment?: string | null;
  weight?: number;
  evidence: GraphEvidence;
  source: KgEdgeSourceValue;
  metadata?: Record<string, unknown>;
}

const clean = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined));

export function anchorsOf(row: Pick<KgNodeRow, 'metadata'>): Anchor[] {
  const a = (row.metadata as Record<string, unknown> | null)?.anchors;
  return Array.isArray(a) ? (a as Anchor[]).filter((x) => x && typeof x.type === 'string' && typeof x.id === 'string') : [];
}

function mergeAnchors(a: Anchor[], b: Anchor[]): Anchor[] {
  const out = [...a];
  for (const x of b) if (!out.some((y) => y.type === x.type && y.id === x.id)) out.push(x);
  return out.slice(0, 200);
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Insert or merge one node. Returns the stored row. */
export async function upsertNode(n: NodeInput): Promise<KgNodeRow> {
  const label = n.label.replace(/\s+/g, ' ').trim().slice(0, 500) || n.externalKey;
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kg:${n.workspaceId ?? 'public'}:${n.kind}:${n.externalKey}`}))`);
    const [existing] = await tx.select().from(kgNodes).where(and(
      n.workspaceId ? eq(kgNodes.workspaceId, n.workspaceId) : isNull(kgNodes.workspaceId),
      eq(kgNodes.kind, n.kind), eq(kgNodes.externalKey, n.externalKey),
    )).limit(1);
    if (existing) {
      const label2 = n.keepLabel ? existing.label : label;
      const data = { ...existing.data, ...clean(n.data) };
      const anchors = mergeAnchors(anchorsOf(existing), n.anchors ?? []);
      const metadata = { ...existing.metadata, anchors };
      if (existing.label === label2 && sameJson(existing.data, data) && sameJson(existing.metadata, metadata)) return existing;
      const [row] = await tx.update(kgNodes).set({ label: label2, data, metadata, updatedAt: new Date() }).where(eq(kgNodes.id, existing.id)).returning();
      return row!;
    }
    const [row] = await tx.insert(kgNodes).values({
      workspaceId: n.workspaceId, kind: n.kind, externalKey: n.externalKey, label, data: clean(n.data),
      metadata: { anchors: n.anchors ?? [] },
    }).returning();
    return row!;
  });
}

/**
 * Insert or update one edge (unique on from, to, kind). Edges a user corrected (`metadata.override`) keep
 * their treatment and evidence when the source is ingested again.
 */
export async function upsertEdge(e: EdgeInput): Promise<KgEdgeRow | null> {
  if (e.fromId === e.toId) return null;
  const evidence = clean(e.evidence as Record<string, unknown>);
  if (typeof evidence.passage === 'string') evidence.passage = evidence.passage.slice(0, 4000);
  const [row] = await getDb().insert(kgEdges).values({
    workspaceId: e.workspaceId, fromId: e.fromId, toId: e.toId, kind: e.kind, treatment: e.treatment ?? null,
    weight: e.weight ?? 1, evidence, source: e.source, metadata: e.metadata ?? {},
  }).onConflictDoUpdate({
    target: [kgEdges.fromId, kgEdges.toId, kgEdges.kind],
    set: {
      treatment: sql`case when ${kgEdges.metadata} ? 'override' then ${kgEdges.treatment} else excluded.treatment end`,
      evidence: sql`case when ${kgEdges.metadata} ? 'override' then ${kgEdges.evidence} else excluded.evidence end`,
      weight: sql`excluded.weight`,
      metadata: sql`${kgEdges.metadata} || excluded.metadata`,
    },
  }).returning();
  return row ?? null;
}

/** Public node by key (any kind when omitted). */
export async function findPublicNodes(keys: string[]): Promise<KgNodeRow[]> {
  if (!keys.length) return [];
  return getDb().select().from(kgNodes).where(and(isNull(kgNodes.workspaceId), inArray(kgNodes.externalKey, [...new Set(keys)])));
}

/** Edges touching any of the nodes (public edges, plus the workspace's own when a workspace is given). */
export async function edgesOf(nodeIds: string[], workspaceId: string | null, opts: { kinds?: KgEdgeKind[]; limit?: number } = {}): Promise<KgEdgeRow[]> {
  if (!nodeIds.length) return [];
  const scope = workspaceId ? or(isNull(kgEdges.workspaceId), eq(kgEdges.workspaceId, workspaceId)) : isNull(kgEdges.workspaceId);
  const touch = or(inArray(kgEdges.fromId, nodeIds), inArray(kgEdges.toId, nodeIds));
  const where = opts.kinds?.length ? and(scope, touch, inArray(kgEdges.kind, opts.kinds)) : and(scope, touch);
  return getDb().select().from(kgEdges).where(where).limit(opts.limit ?? 2000);
}

export async function nodesByIds(ids: string[]): Promise<KgNodeRow[]> {
  if (!ids.length) return [];
  return getDb().select().from(kgNodes).where(inArray(kgNodes.id, [...new Set(ids)]));
}

/**
 * Remove a workspace's ingested edges at one node (as `from` or `to`) that the latest ingest no longer
 * produced. Manual edges are kept.
 */
export async function pruneEdges(
  workspaceId: string, at: { fromId?: string; toId?: string }, kinds: KgEdgeKind[], keepIds: string[], sources?: KgEdgeSourceValue[],
): Promise<void> {
  const end = at.fromId ? eq(kgEdges.fromId, at.fromId) : at.toId ? eq(kgEdges.toId, at.toId) : null;
  if (!end) return;
  const rows = await getDb().select({ id: kgEdges.id, metadata: kgEdges.metadata }).from(kgEdges)
    .where(and(eq(kgEdges.workspaceId, workspaceId), end, inArray(kgEdges.kind, kinds), sources?.length ? inArray(kgEdges.source, sources) : undefined));
  const drop = rows.filter((r) => !keepIds.includes(r.id) && !(r.metadata as Record<string, unknown>)?.manual).map((r) => r.id);
  if (drop.length) await getDb().delete(kgEdges).where(inArray(kgEdges.id, drop));
}
