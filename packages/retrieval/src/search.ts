import { and, asc, chunks, desc, eq, fileTexts, files, getDb, inArray, isNotNull, or, sql, isNull } from '@edura/db';

type SQL = ReturnType<typeof eq>;
import { detectLanguage, ftsConfigFor } from '@edura/shared';
import { activeEmbeddingTarget, embedWith, voyageKey, voyagePost, type EmbeddingTarget } from './embed.js';
import type { ParsedPage, RetrievedChunk } from './types.js';

/**
 * Reciprocal Rank Fusion: score(d) = Σ_lists 1 / (k + rank_d), rank 1-based.
 * Returns ids sorted by fused score (ties keep first-seen order).
 */
export function rrfFuse(lists: string[][], k = 60): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const seen = new Set<string>();
    list.forEach((id, i) => {
      if (seen.has(id)) return;
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

export const toVectorLiteral = (v: number[]) => '[' + v.map((x) => (Number.isFinite(x) ? x : 0)).join(',') + ']';

/**
 * Query embeddings, memoised. A review grid asks each column's question once per row, so the same
 * few queries are embedded hundreds of times; concurrent identical queries share one in-flight call.
 */
const QUERY_CACHE_MAX = 500;
const queryCache = new Map<string, Promise<string>>();
function queryVector(query: string, target: EmbeddingTarget): Promise<string> {
  // Keyed by model: a query vector is only ever compared with vectors of the same model.
  const key = target.model + ':' + query;
  const hit = queryCache.get(key);
  if (hit) {
    queryCache.delete(key); queryCache.set(key, hit); // LRU: mark as recently used
    return hit;
  }
  const p = embedWith(target, [query], 'query').then(([v]) => toVectorLiteral(v!));
  p.catch(() => queryCache.delete(key)); // never cache a failure
  queryCache.set(key, p);
  if (queryCache.size > QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value!);
  return p;
}

const selection = {
  chunkId: chunks.id,
  fileId: chunks.fileId,
  fileName: files.name,
  projectId: chunks.projectId,
  page: chunks.page,
  section: chunks.section,
  text: chunks.text,
};
type Row = { chunkId: string; fileId: string; fileName: string; projectId: string | null; page: number | null; section: string | null; text: string };

let iterativeScan: boolean | null = null;
async function supportsIterativeScan(tx: { execute: (q: SQL) => Promise<unknown> }): Promise<boolean> {
  if (iterativeScan != null) return iterativeScan;
  try {
    const res: any = await tx.execute(sql`select extversion from pg_extension where extname = 'vector'`);
    const v = String((res?.[0] ?? res?.rows?.[0])?.extversion ?? '0.0.0').split('.').map(Number);
    iterativeScan = v[0] > 0 || (v[0] === 0 && v[1] >= 8);
  } catch {
    iterativeScan = false;
  }
  return iterativeScan;
}

async function rerank(query: string, rows: Row[], k: number): Promise<{ row: Row; score: number }[] | null> {
  if (!voyageKey() || rows.length <= 1) return null;
  try {
    const res = await voyagePost<{ data: { index: number; relevance_score: number }[] }>('/rerank', {
      query, documents: rows.map((r) => r.text), model: process.env.RERANK_MODEL || 'rerank-2', top_k: Math.min(k, rows.length), truncation: true,
    });
    return res.data.map((d) => ({ row: rows[d.index], score: d.relevance_score }));
  } catch {
    return null; // fall back to RRF order
  }
}

/**
 * Hybrid search: pgvector cosine top-N + Postgres FTS (websearch_to_tsquery) top-N, scoped to the workspace
 * and to the given projects/files (if both are empty, nothing is searched), fused with RRF, then
 * reranked with Voyage rerank-2 when VOYAGE_API_KEY is set.
 */
export async function hybridSearch(q: {
  workspaceId: string; query: string; projectIds?: string[]; fileIds?: string[]; k?: number;
  /** Phase 6: the user's locale, used for the full-text config when the query language is not detected. */
  locale?: string | null;
}): Promise<RetrievedChunk[]> {
  const k = Math.max(1, Math.min(q.k ?? 12, 100));
  const projectIds = [...new Set(q.projectIds ?? [])];
  const fileIds = [...new Set(q.fileIds ?? [])];
  const query = q.query.trim();
  if (!query || (!projectIds.length && !fileIds.length)) return [];

  const scopes: SQL[] = [];
  if (projectIds.length) scopes.push(inArray(chunks.projectId, projectIds));
  if (fileIds.length) scopes.push(inArray(chunks.fileId, fileIds));
  const target = activeEmbeddingTarget();
  // Same-model rule: only vectors produced by the active model are compared. Chunks written before Phase 6
  // have no chunks.embeddingModel, so their file's metadata.embeddingModel (written at ingest) is used instead.
  const sameModel = sql`coalesce(${chunks.embeddingModel}, ${files.metadata}->>'embeddingModel') = ${target.model}`;
  const scope = and(eq(chunks.workspaceId, q.workspaceId), eq(files.status, 'ready'), isNull(files.deletedAt) /* Phase 7 — C: recycle bin */, scopes.length === 1 ? scopes[0] : or(...scopes))!;
  // Only the vector branch is restricted to the active model; full-text search does not compare vectors.
  const candidates = Math.max(40, k * 4);

  const language = detectLanguage(query) ?? (q.locale ? q.locale : null);
  const ftsConfig = ftsConfigFor(language);
  const vec = await queryVector(query, target);
  const db = getDb();

  const { vectorRows, ftsRows } = await db.transaction(async (tx) => {
    await tx.execute(sql`set local hnsw.ef_search = 200`);
    if (await supportsIterativeScan(tx)) await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
    const dist = sql`${chunks.embedding} <=> ${vec}::vector`;
    const vectorRows = await tx.select(selection).from(chunks)
      .innerJoin(files, eq(files.id, chunks.fileId))
      .where(and(scope, sameModel, isNotNull(chunks.embedding)))
      .orderBy(dist)
      .limit(candidates);
    // Chunks are indexed with the config of their own language; the 'simple' branch also matches chunks of
    // unknown language and exact tokens across languages.
    const tsq = sql`websearch_to_tsquery(${ftsConfig}::regconfig, ${query})`;
    const tsqSimple = sql`websearch_to_tsquery('simple'::regconfig, ${query})`;
    const ftsRows = await tx.select(selection).from(chunks)
      .innerJoin(files, eq(files.id, chunks.fileId))
      .where(and(scope, sql`(${chunks.tsv} @@ ${tsq} OR ${chunks.tsv} @@ ${tsqSimple})`))
      .orderBy(desc(sql`ts_rank_cd(${chunks.tsv}, ${tsq}, 32)`))
      .limit(candidates);
    return { vectorRows: vectorRows as Row[], ftsRows: ftsRows as Row[] };
  });

  const byId = new Map<string, Row>();
  for (const r of [...vectorRows, ...ftsRows]) byId.set(r.chunkId, r);
  const fused = rrfFuse([vectorRows.map((r) => r.chunkId), ftsRows.map((r) => r.chunkId)]);
  if (!fused.length) return [];

  const pool = fused.slice(0, Math.max(k * 3, 30)).map((f) => byId.get(f.id)!);
  const reranked = await rerank(query, pool, k);
  const ranked = reranked ?? fused.slice(0, k).map((f) => ({ row: byId.get(f.id)!, score: f.score }));
  return ranked.slice(0, k).map(({ row, score }) => ({ ...row, score }));
}

/** All chunks of a file in document order. */
export async function getFileChunks(fileId: string, opts: { limit?: number } = {}): Promise<RetrievedChunk[]> {
  const base = getDb().select(selection).from(chunks)
    .innerJoin(files, eq(files.id, chunks.fileId))
    .where(eq(chunks.fileId, fileId))
    .orderBy(asc(chunks.ordinal));
  const rows = (opts.limit ? await base.limit(opts.limit) : await base) as Row[];
  return rows.map((r) => ({ ...r, score: 0 }));
}

/** Full extracted text + page ranges (null if not ingested yet). */
export async function getFileText(fileId: string): Promise<{ text: string; pages: ParsedPage[] } | null> {
  const [row] = await getDb().select().from(fileTexts).where(eq(fileTexts.fileId, fileId));
  return row ? { text: row.text, pages: row.pages ?? [] } : null;
}
