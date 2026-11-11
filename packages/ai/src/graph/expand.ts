/**
 * One-hop expansion of research authorities through the public knowledge graph: for the cases and acts a
 * research run already found, add the authorities directly linked to them (citing cases with their
 * treatment, cited cases, amending / repealing acts and interpreting judgments), each as a citable snippet
 * whose text states the link and quotes its evidence. Only public-law nodes and edges are used. When the
 * graph has nothing for the run's authorities the registry is left untouched.
 */
import { getDb, sourceSnippets, type KgEdgeKind } from '@edura/db';
import { authorityKeyFor, type GraphEvidence } from '@edura/shared';
import type { CitableItem, CitationRegistry } from '../citations.js';
import { edgesOf, findPublicNodes, nodesByIds, type KgEdgeRow, type KgNodeRow } from './store.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: KgEdgeKind[] = ['treats', 'cites', 'amends', 'repeals', 'interprets'];
const RANK: Record<string, number> = { repeals: 0, overruled: 1, criticized: 2, questioned: 3, limited: 4, amends: 5, interprets: 6, distinguished: 7, followed: 8, cited: 9, cites: 10 };

export interface GraphExpansionItem { item: CitableItem; originIndex: number; sourceId: 'courtlistener' | 'eurlex' }

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** One sentence stating the link, plus the evidence passage (verbatim) when there is one. */
export function expansionText(edge: KgEdgeRow, origin: KgNodeRow, other: KgNodeRow, otherIsFrom: boolean): string {
  const ev = (edge.evidence ?? {}) as GraphEvidence;
  const date = str(ev.date) ?? str(other.data?.date);
  const o = `${other.label}${date ? ` (${date})` : ''}`;
  let sentence: string;
  switch (edge.kind) {
    case 'treats': sentence = otherIsFrom
      ? `${o} cites ${origin.label}; treatment: ${edge.treatment ?? 'cited'} (AI-assessed by the citator from the citing passage).`
      : `${origin.label} cites ${o}; treatment: ${edge.treatment ?? 'cited'} (AI-assessed by the citator from the citing passage).`; break;
    case 'amends': sentence = otherIsFrom ? `${o} amends ${origin.label}${ev.location ? ` (${ev.location})` : ''}, according to EUR-Lex.` : `${origin.label} amends ${o}, according to EUR-Lex.`; break;
    case 'repeals': sentence = otherIsFrom ? `${o} repeals ${origin.label}, according to EUR-Lex.` : `${origin.label} repeals ${o}, according to EUR-Lex.`; break;
    case 'interprets': sentence = otherIsFrom ? `${o} interprets ${origin.label}${ev.location ? ` (${ev.location})` : ''}, according to EUR-Lex.` : `${origin.label} is interpreted in ${o}.`; break;
    default: sentence = otherIsFrom ? `${o} cites ${origin.label}.` : `${origin.label} cites ${o}.`;
  }
  const passage = str(ev.passage);
  return passage ? `${sentence}\n\n${passage}` : sentence;
}

/**
 * Add up to `max` one-hop neighbours of the registry's cases and acts. Returns the new items (empty when
 * the graph has nothing, the workspace id is not a real id, or the lookup fails).
 */
export async function expandAuthoritiesViaGraph(a: { workspaceId: string; registry: CitationRegistry; max?: number }): Promise<GraphExpansionItem[]> {
  const max = a.max ?? 6;
  if (!UUID_RE.test(a.workspaceId) || max <= 0) return [];
  const origins = new Map<string, CitableItem>();
  for (const it of a.registry.all()) {
    if (it.target.kind !== 'source') continue;
    const k = authorityKeyFor(it.target.url, it.target.title);
    if (k && !origins.has(k.externalKey)) origins.set(k.externalKey, it);
  }
  if (!origins.size) return [];
  const nodes = await findPublicNodes([...origins.keys()]);
  if (!nodes.length) return [];
  const edges = await edgesOf(nodes.map((n) => n.id), null, { kinds: KINDS, limit: 600 });
  if (!edges.length) return [];
  const nodeIds = new Set(nodes.map((n) => n.id));
  const others = new Map((await nodesByIds(edges.map((e) => (nodeIds.has(e.fromId) ? e.toId : e.fromId)))).map((n) => [n.id, n]));
  const candidates = edges.flatMap((e) => {
    const otherIsFrom = !nodeIds.has(e.fromId);
    const origin = nodes.find((n) => n.id === (otherIsFrom ? e.toId : e.fromId))!;
    const other = others.get(otherIsFrom ? e.fromId : e.toId);
    if (!other || origins.has(other.externalKey) || e.treatment === 'unknown') return [];
    const url = str(other.data?.url);
    if (!url) return [];
    return [{ e, origin, other, otherIsFrom, url, rank: RANK[e.treatment ?? e.kind] ?? 11, date: str((e.evidence as GraphEvidence).date) ?? str(other.data?.date) ?? '' }];
  }).sort((x, y) => x.rank - y.rank || y.date.localeCompare(x.date));
  const picked: typeof candidates = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.other.id)) continue;
    seen.add(c.other.id);
    picked.push(c);
    if (picked.length >= max) break;
  }
  if (!picked.length) return [];
  const rows = picked.map((c) => {
    const sourceId = c.other.data?.source === 'eurlex' || c.other.externalKey.startsWith('celex:') ? 'eurlex' as const : 'courtlistener' as const;
    const celex = str(c.other.data?.celex);
    return {
      c, sourceId, title: c.other.label.slice(0, 500), url: c.url, text: expansionText(c.e, c.origin, c.other, c.otherIsFrom),
      citation: celex ? `CELEX ${celex}` : str(c.other.data?.citation) ?? undefined,
    };
  });
  const saved = await getDb().insert(sourceSnippets).values(rows.map((r) => ({
    workspaceId: a.workspaceId, sourceId: r.sourceId, title: r.title, url: r.url, text: r.text,
    metadata: { graph: true, nodeId: r.c.other.id, edgeId: r.c.e.id, via: r.c.origin.externalKey, citation: r.citation ?? null },
  }))).returning({ id: sourceSnippets.id });
  return rows.map((r, i) => ({
    item: a.registry.addSnippet({ snippetId: saved[i]!.id, sourceId: r.sourceId, title: r.title, url: r.url, text: r.text, citation: r.citation }),
    originIndex: origins.get(r.c.origin.externalKey)!.index,
    sourceId: r.sourceId,
  }));
}
