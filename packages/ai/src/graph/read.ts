/**
 * Knowledge-graph reads: DTO mapping, search, node detail (neighbours grouped by edge kind, an evolution
 * timeline, and the precedent flag), and flags for cited authorities.
 *
 * Access control stays with the caller: functions that can return workspace nodes take an `isVisible`
 * filter (the API resolves each node's anchors against the user's access). Public-law nodes are visible to
 * every member.
 */
import { and, desc, eq, getDb, ilike, inArray, isNull, kgEdges, kgNodes, or, sql, type KgEdgeKind, type KgNodeKind } from '@edura/db';
import {
  authorityKeyFor, KG_EDGE_LABELS,
  type CaseTreatmentValue, type GraphEdgeDTO, type GraphEvidence, type GraphNeighbourGroup, type GraphNodeDetailDTO, type GraphNodeDTO,
  type GraphStatsDTO, type GraphTimelineEvent, type KgEdgeKindValue, type KgEdgeSourceValue, type KgNodeKindValue, type PrecedentFlagDTO,
} from '@edura/shared';
import { aggregateTreatments } from '../citator/flag.js';
import { edgesOf, findPublicNodes, nodesByIds, type KgEdgeRow, type KgNodeRow } from './store.js';

export type VisibilityFilter = (nodes: KgNodeRow[]) => Promise<Set<string>>;

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

function subtitleOf(r: KgNodeRow): string | null {
  const d = r.data ?? {};
  const parts: (string | null)[] = [];
  switch (r.kind) {
    case 'case': parts.push(str(d.court), str(d.citation), str(d.celex) ? `CELEX ${d.celex}` : null, str(d.date)); break;
    case 'act': parts.push(str(d.type), str(d.celex) ? `CELEX ${d.celex}` : null, str(d.date), d.status === 'repealed' ? 'Repealed' : null); break;
    case 'provision': parts.push(str(d.celex) ? `CELEX ${d.celex}` : null); break;
    case 'contract': parts.push(str(d.counterparty), str(d.contractType), str(d.status)); break;
    case 'matter': parts.push(str(d.clientName), str(d.status)); break;
    case 'entity': parts.push(str(d.entityKind), str(d.description)); break;
    case 'document': parts.push(str(d.subtype) === 'research' ? 'Research report' : str(d.docType) ?? 'Document', str(d.date)); break;
    case 'concept': parts.push(str(d.subtype) === 'fact' ? `Fact${d.significance ? ` (${d.significance})` : ''}` : str(d.subtype) === 'chronology' ? 'Chronology' : 'Concept', str(d.dateText) ?? str(d.date)); break;
    default: break;
  }
  const s = parts.filter(Boolean).join(' · ');
  return s ? s.slice(0, 300) : null;
}

export function toNodeDTO(r: KgNodeRow): GraphNodeDTO {
  const d = r.data ?? {};
  return {
    id: r.id, kind: r.kind as KgNodeKindValue, externalKey: r.externalKey, label: r.label, public: r.workspaceId === null,
    url: str(d.url) ?? (str(d.projectId) ? `/vault/${d.projectId}` : null), subtitle: subtitleOf(r), date: str(d.date),
    data: d, updatedAt: r.updatedAt.toISOString(),
  };
}

export function toEdgeDTO(e: KgEdgeRow): GraphEdgeDTO {
  const ev = (e.evidence ?? {}) as GraphEvidence;
  return {
    id: e.id, kind: e.kind as KgEdgeKindValue, fromId: e.fromId, toId: e.toId, treatment: e.treatment, weight: e.weight,
    source: e.source as KgEdgeSourceValue, evidence: ev, aiAssessed: !!ev.aiAssessed && !(e.metadata as Record<string, unknown>)?.override,
    public: e.workspaceId === null, manual: !!(e.metadata as Record<string, unknown>)?.manual, createdAt: e.createdAt.toISOString(),
  };
}

// ───────────────────────── Search ─────────────────────────

export async function searchGraphNodes(a: {
  workspaceId: string; q: string; kind?: KgNodeKind; scope?: 'all' | 'public' | 'workspace'; limit?: number; isVisible: VisibilityFilter;
}): Promise<GraphNodeDTO[]> {
  const limit = a.limit ?? 30;
  const scope = a.scope ?? 'all';
  const wsCond = scope === 'public' ? isNull(kgNodes.workspaceId)
    : scope === 'workspace' ? eq(kgNodes.workspaceId, a.workspaceId)
      : or(isNull(kgNodes.workspaceId), eq(kgNodes.workspaceId, a.workspaceId));
  const q = a.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
  const conds = [wsCond];
  if (a.kind) conds.push(eq(kgNodes.kind, a.kind));
  if (q) conds.push(or(ilike(kgNodes.label, `%${q}%`), ilike(kgNodes.externalKey, `%${q}%`)));
  // Workspace facts are numerous: only include them when asked for concepts or searched by text.
  if (!q && !a.kind) conds.push(sql`not (${kgNodes.kind} = 'concept' and ${kgNodes.data}->>'subtype' = 'fact')`);
  // Prefix matches first when searching; with no query, newest first. (A bare `order by 0` is a column
  // position in Postgres and fails, so the empty-query case must not add a constant sort key.)
  const order = q
    ? [sql`case when lower(${kgNodes.label}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, desc(kgNodes.updatedAt)]
    : [desc(kgNodes.updatedAt)];
  const rows = await getDb().select().from(kgNodes).where(and(...conds))
    .orderBy(...order)
    .limit(limit * 4);
  const visible = await a.isVisible(rows);
  return rows.filter((r) => visible.has(r.id)).slice(0, limit).map(toNodeDTO);
}

export async function graphStats(workspaceId: string): Promise<GraphStatsDTO> {
  const db = getDb();
  const kinds = await db.select({ kind: kgNodes.kind, ws: sql<boolean>`${kgNodes.workspaceId} is null`, n: sql<number>`count(*)::int` }).from(kgNodes)
    .where(or(isNull(kgNodes.workspaceId), eq(kgNodes.workspaceId, workspaceId))).groupBy(kgNodes.kind, sql`${kgNodes.workspaceId} is null`);
  const [edges] = await db.select({ n: sql<number>`count(*)::int` }).from(kgEdges).where(or(isNull(kgEdges.workspaceId), eq(kgEdges.workspaceId, workspaceId)));
  const [last] = await db.select({ at: sql<Date | null>`max(${kgNodes.updatedAt})` }).from(kgNodes).where(eq(kgNodes.workspaceId, workspaceId));
  const byKind: Record<string, number> = {};
  for (const k of kinds) byKind[k.kind] = (byKind[k.kind] ?? 0) + Number(k.n);
  return {
    publicNodes: kinds.filter((k) => k.ws).reduce((n, k) => n + Number(k.n), 0),
    workspaceNodes: kinds.filter((k) => !k.ws).reduce((n, k) => n + Number(k.n), 0),
    edges: Number(edges?.n ?? 0), byKind,
    lastIngestAt: last?.at ? new Date(last.at).toISOString() : null,
  };
}

// ───────────────────────── Flags ─────────────────────────

const NEGATIVE: CaseTreatmentValue[] = ['overruled', 'criticized', 'questioned', 'limited', 'distinguished'];
const TREATMENT_RANK: Record<string, number> = { overruled: 0, criticized: 1, questioned: 2, limited: 3, distinguished: 4, followed: 5, cited: 6, unknown: 7 };
const FLAG_TITLE = { red: 'Negative treatment', amber: 'Caution', green: 'Followed', grey: 'No clear signal' } as const;

const edgeDate = (e: KgEdgeRow, other?: KgNodeRow) => str((e.evidence as GraphEvidence).date) ?? str(other?.data?.date);

/** Precedent flag of one node from its incoming edges (cases: citator treatment; acts / provisions: EUR-Lex status). */
export function flagFor(node: KgNodeRow, edges: KgEdgeRow[], others: Map<string, KgNodeRow>, parent?: { node: KgNodeRow; edges: KgEdgeRow[] } | null): PrecedentFlagDTO | null {
  const incoming = edges.filter((e) => e.toId === node.id && e.workspaceId === null);
  const ev = (e: KgEdgeRow) => {
    const other = others.get(e.fromId);
    return { ...(e.evidence as GraphEvidence), label: other?.label ?? 'Unknown', nodeId: other?.id ?? null, date: edgeDate(e, other) };
  };
  if (node.kind === 'case') {
    const treats = incoming.filter((e) => e.kind === 'treats' && e.treatment);
    const citator = node.data?.citator as { flag?: string; reason?: string } | undefined;
    if (!treats.length && !citator) return null;
    const agg = aggregateTreatments(str(node.data?.courtId), treats.map((e) => ({
      treatment: e.treatment as CaseTreatmentValue, courtId: str((e.metadata as Record<string, unknown>)?.citingCourtId), caseName: others.get(e.fromId)?.label,
    })));
    const shown = [...treats].sort((x, y) => (TREATMENT_RANK[x.treatment!] ?? 9) - (TREATMENT_RANK[y.treatment!] ?? 9)
      || (edgeDate(y, others.get(y.fromId)) ?? '').localeCompare(edgeDate(x, others.get(x.fromId)) ?? ''))
      .filter((e) => e.treatment !== 'unknown').slice(0, 5);
    return {
      nodeId: node.id, kind: 'case', label: node.label, status: agg.flag, title: FLAG_TITLE[agg.flag],
      reason: treats.length ? agg.reason : (citator?.reason || agg.reason), aiAssessed: true,
      evidence: shown.map((e) => ({ ...ev(e), note: e.treatment })), counts: agg.counts,
    };
  }
  if (node.kind === 'act' || node.kind === 'provision') {
    const own = incoming;
    const parentIncoming = parent ? parent.edges.filter((e) => e.toId === parent.node.id && e.workspaceId === null) : [];
    const repeals = [...own, ...parentIncoming].filter((e) => e.kind === 'repeals');
    const amends = own.filter((e) => e.kind === 'amends');
    const interprets = own.filter((e) => e.kind === 'interprets');
    const refreshed = !!(node.data?.refreshedAt ?? parent?.node.data?.refreshedAt);
    const counts = { repeals: repeals.length, amendments: amends.length, interpretations: interprets.length };
    const latest = (list: KgEdgeRow[]) => [...list].sort((x, y) => (edgeDate(y, others.get(y.fromId)) ?? '').localeCompare(edgeDate(x, others.get(x.fromId)) ?? ''));
    if (repeals.length) {
      const r = latest(repeals)[0]!;
      return {
        nodeId: node.id, kind: node.kind as KgNodeKindValue, label: node.label, status: 'repealed', title: 'Repealed',
        reason: `Repealed by ${others.get(r.fromId)?.label ?? 'a later act'}${edgeDate(r, others.get(r.fromId)) ? ` (${edgeDate(r, others.get(r.fromId))})` : ''}, according to EUR-Lex.`,
        aiAssessed: false, evidence: latest(repeals).slice(0, 3).map(ev), counts,
      };
    }
    if (amends.length) {
      const list = latest(amends);
      return {
        nodeId: node.id, kind: node.kind as KgNodeKindValue, label: node.label, status: 'amended', title: `Amended ${amends.length}×`,
        reason: `Amended ${amends.length} time${amends.length === 1 ? '' : 's'} according to EUR-Lex; latest: ${others.get(list[0]!.fromId)?.label ?? 'unknown'}. Check the consolidated version.`,
        aiAssessed: false, evidence: list.slice(0, 5).map(ev), counts,
      };
    }
    if (!refreshed && !interprets.length) return null;
    return {
      nodeId: node.id, kind: node.kind as KgNodeKindValue, label: node.label, status: 'in_force', title: interprets.length ? `Interpreted ${interprets.length}×` : 'No amendments found',
      reason: `EUR-Lex lists no repeal or amendment${node.kind === 'provision' ? ' of this article' : ''}${interprets.length ? `; ${interprets.length} CJEU judgment${interprets.length === 1 ? '' : 's'} interpret${interprets.length === 1 ? 's' : ''} it` : ''}.`,
      aiAssessed: false, evidence: latest(interprets).slice(0, 5).map(ev), counts,
    };
  }
  return null;
}

/** Flags for a set of public nodes (one query for all their incoming edges). */
export async function flagsForNodes(nodes: KgNodeRow[]): Promise<Map<string, PrecedentFlagDTO>> {
  const out = new Map<string, PrecedentFlagDTO>();
  if (!nodes.length) return out;
  const ids = nodes.map((n) => n.id);
  const edges = (await getDb().select().from(kgEdges).where(and(isNull(kgEdges.workspaceId), inArray(kgEdges.toId, ids),
    inArray(kgEdges.kind, ['treats', 'amends', 'repeals', 'interprets'] as KgEdgeKind[]))).limit(5000));
  // Provisions also inherit their act's repeal.
  const parentIds = nodes.filter((n) => n.kind === 'provision' && str(n.data?.actId)).map((n) => String(n.data.actId));
  const parentEdges = parentIds.length ? await getDb().select().from(kgEdges).where(and(isNull(kgEdges.workspaceId), inArray(kgEdges.toId, parentIds), eq(kgEdges.kind, 'repeals'))) : [];
  const others = new Map((await nodesByIds([...edges, ...parentEdges].map((e) => e.fromId).concat(parentIds))).map((n) => [n.id, n]));
  for (const n of nodes) {
    const parentNode = n.kind === 'provision' ? others.get(String(n.data?.actId ?? '')) : undefined;
    const f = flagFor(n, edges.filter((e) => e.toId === n.id), others, parentNode ? { node: parentNode, edges: parentEdges.filter((e) => e.toId === parentNode.id) } : null);
    if (f) out.set(n.id, f);
  }
  return out;
}

export interface FlagRequestItem { url?: string; title?: string }

/**
 * Precedent flags for cited authorities (Assist answers, research reports). Keyed by url (or title).
 * Acts that are not in the graph yet are passed to `onMissingAct` (e.g. to queue an EUR-Lex refresh).
 */
export async function precedentFlags(items: FlagRequestItem[], opts: { onMissingAct?: (celex: string) => unknown } = {}): Promise<Record<string, PrecedentFlagDTO>> {
  const byKey = new Map<string, { key: string; celex?: string }[]>();
  const wanted: { ref: string; key: string; celex?: string; kind: 'case' | 'act' }[] = [];
  for (const it of items) {
    const ref = it.url || it.title || '';
    const k = authorityKeyFor(it.url, it.title);
    if (!ref || !k) continue;
    wanted.push({ ref, key: k.externalKey, celex: k.celex, kind: k.kind });
    byKey.set(k.externalKey, [...(byKey.get(k.externalKey) ?? []), { key: ref, celex: k.celex }]);
  }
  if (!wanted.length) return {};
  const nodes = await findPublicNodes([...byKey.keys()]);
  const flags = await flagsForNodes(nodes);
  const out: Record<string, PrecedentFlagDTO> = {};
  for (const w of wanted) {
    const node = nodes.find((n) => n.externalKey === w.key);
    const f = node ? flags.get(node.id) : undefined;
    if (f) out[w.ref] = f;
    if (w.celex && w.kind === 'act' && (!node || !node.data?.refreshedAt)) await opts.onMissingAct?.(w.celex);
  }
  return out;
}

// ───────────────────────── Node detail ─────────────────────────

const MAX_NEIGHBOURS = 400;

const TIMELINE_TYPE: Partial<Record<KgEdgeKind, string>> = { amends: 'amended', repeals: 'repealed', interprets: 'interpreted', treats: 'treated', based_on: 'based_on' };

function timelineLabel(e: KgEdgeRow, other: KgNodeRow | undefined): string {
  const name = other?.label ?? 'Unknown';
  switch (e.kind) {
    case 'amends': return `Amended by ${name}`;
    case 'repeals': return `Repealed by ${name}`;
    case 'interprets': return `Interpreted by ${name}`;
    case 'based_on': return `Basis for ${name}`;
    case 'treats': return `${(e.treatment ?? 'cited').replace(/^\w/, (c) => c.toUpperCase())} by ${name}`;
    default: return name;
  }
}

/** Evolution timeline: adoption, amendments, repeal and interpretations (acts / provisions), treatment history (cases). */
export function buildTimeline(node: KgNodeRow, edges: KgEdgeRow[], others: Map<string, KgNodeRow>, parent: KgNodeRow | null, parentEdges: KgEdgeRow[]): GraphTimelineEvent[] {
  const events: GraphTimelineEvent[] = [];
  const isLaw = node.kind === 'act' || node.kind === 'provision';
  if (!isLaw && node.kind !== 'case') return [];
  const adoptedFrom = node.kind === 'provision' ? parent : node;
  if (isLaw && adoptedFrom && str(adoptedFrom.data?.date)) {
    events.push({
      date: str(adoptedFrom.data.date), type: 'adopted', label: `Adopted: ${adoptedFrom.label}`, node: toNodeDTO(adoptedFrom), edgeId: null,
      evidence: { source: 'EUR-Lex (Cellar)', url: str(adoptedFrom.data.url) }, aiAssessed: false,
    });
  } else if (node.kind === 'case' && str(node.data?.date)) {
    events.push({ date: str(node.data.date), type: 'decided', label: `Decided: ${node.label}`, node: toNodeDTO(node), edgeId: null, evidence: { source: str(node.data.source) === 'eurlex' ? 'EUR-Lex (Cellar)' : 'CourtListener', url: str(node.data.url) }, aiAssessed: false });
  }
  const kinds: KgEdgeKind[] = isLaw ? ['amends', 'repeals', 'interprets'] : ['treats'];
  const incoming = edges.filter((e) => e.toId === node.id && kinds.includes(e.kind) && !(node.kind === 'case' && e.treatment === 'unknown'));
  const parentRepeals = node.kind === 'provision' ? parentEdges.filter((e) => e.kind === 'repeals' && e.toId === parent?.id) : [];
  for (const e of [...incoming, ...parentRepeals]) {
    const other = others.get(e.fromId);
    const dto = toEdgeDTO(e);
    events.push({
      date: edgeDate(e, other), type: TIMELINE_TYPE[e.kind] ?? e.kind, label: timelineLabel(e, other) + (e.toId !== node.id && parent ? ` (the whole act)` : ''),
      node: other ? toNodeDTO(other) : null, edgeId: e.id, evidence: dto.evidence, aiAssessed: dto.aiAssessed,
    });
  }
  return events.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
}

/** Detail of one node (null when it does not exist or is not visible). */
export async function graphNodeDetail(nodeId: string, workspaceId: string, isVisible: VisibilityFilter): Promise<GraphNodeDetailDTO | null> {
  const [node] = await getDb().select().from(kgNodes).where(and(eq(kgNodes.id, nodeId), or(isNull(kgNodes.workspaceId), eq(kgNodes.workspaceId, workspaceId))));
  if (!node) return null;
  if (!(await isVisible([node])).has(node.id)) return null;
  const edges = await edgesOf([node.id], workspaceId, { limit: MAX_NEIGHBOURS + 1 });
  const truncated = edges.length > MAX_NEIGHBOURS;
  const list = edges.slice(0, MAX_NEIGHBOURS);
  const parentId = node.kind === 'provision' ? str(node.data?.actId) : null;
  const otherIds = list.map((e) => (e.fromId === node.id ? e.toId : e.fromId));
  const others = await nodesByIds(parentId ? [...otherIds, parentId] : otherIds);
  const visible = await isVisible(others);
  const byId = new Map(others.filter((o) => visible.has(o.id)).map((o) => [o.id, o]));
  const shown = list.filter((e) => byId.has(e.fromId === node.id ? e.toId : e.fromId));
  const groups = new Map<string, GraphNeighbourGroup>();
  for (const e of shown) {
    const dir = e.fromId === node.id ? 'out' : 'in';
    const key = `${e.kind}:${dir}`;
    let g = groups.get(key);
    if (!g) { g = { kind: e.kind as KgEdgeKindValue, direction: dir, label: KG_EDGE_LABELS[e.kind as KgEdgeKindValue][dir], items: [] }; groups.set(key, g); }
    g.items.push({ edge: toEdgeDTO(e), node: toNodeDTO(byId.get(dir === 'out' ? e.toId : e.fromId)!) });
  }
  for (const g of groups.values()) {
    g.items.sort((a, b) => (TREATMENT_RANK[a.edge.treatment ?? ''] ?? 9) - (TREATMENT_RANK[b.edge.treatment ?? ''] ?? 9) || (b.node.date ?? '').localeCompare(a.node.date ?? ''));
  }
  const parent = parentId ? byId.get(parentId) ?? null : null;
  const parentEdges = parent ? await getDb().select().from(kgEdges).where(and(isNull(kgEdges.workspaceId), eq(kgEdges.toId, parent.id), eq(kgEdges.kind, 'repeals'))) : [];
  if (parent) for (const n of await nodesByIds(parentEdges.map((e) => e.fromId))) byId.set(n.id, n);
  const provisions = node.kind === 'act'
    ? (await getDb().select().from(kgNodes).where(and(isNull(kgNodes.workspaceId), eq(kgNodes.kind, 'provision'), sql`${kgNodes.data}->>'actId' = ${node.id}`)).limit(300))
      .sort((a, b) => Number.parseInt(String(a.data.article), 10) - Number.parseInt(String(b.data.article), 10))
    : [];
  const flag = node.workspaceId === null ? flagFor(node, shown, byId, parent ? { node: parent, edges: parentEdges } : null) : null;
  const order: KgEdgeKind[] = ['treats', 'repeals', 'amends', 'interprets', 'cites', 'based_on', 'implements', 'supersedes', 'party_to', 'about', 'mentions'];
  return {
    node: toNodeDTO(node), flag,
    groups: [...groups.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (a.direction === 'in' ? -1 : 1)),
    timeline: buildTimeline(node, shown, byId, parent, parentEdges),
    parent: parent ? toNodeDTO(parent) : null,
    provisions: provisions.map(toNodeDTO),
    truncated,
  };
}
