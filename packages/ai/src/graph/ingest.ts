/**
 * Knowledge-graph ingestion. Every function is idempotent (nodes merge, edges upsert) and runs without the
 * LLM: the graph only records what other modules already established, with their evidence.
 *
 * - Citator: cited cases and the citing cases' treatment edges (AI-classified by the citator; the passage,
 *   the classifier's reason and model are kept as evidence).
 * - EUR-Lex: an act (or CJEU judgment) and its amends / repeals / based-on / interpreted-by relations from
 *   Cellar, with article-level provision nodes where Cellar states the location.
 * - Research runs: a workspace node for the report, and `cites` edges to every authority it cited.
 * - Workspace: contracts → counterparty entities and matters; matters → client, documents and contracts;
 *   chronologies → entities ← facts → source documents.
 */
import {
  and, caseTreatments, chronologies, contracts, desc, entities, eq, factEntities, facts, files, getDb, gt, inArray, kgNodes,
  isNull, matters, ne, researchRuns, citeChecks, lt, or, sql } from '@edura/db';
import { authorityKeyFor, eurlexUrl, normalizeCelex, type Citation, type CiteCheckResult, type GraphIngestSource } from '@edura/shared';
import type { GraphJob } from '@edura/queue';
import { articleFromLocation, describeLocation, eurlexGraphClient, type EurlexGraphClient } from './eurlex.js';
import { pruneEdges, upsertEdge, upsertNode, type KgEdgeRow, type KgNodeRow } from './store.js';

export interface IngestResult { nodes: number; edges: number; acts?: string[] }

const counter = () => {
  const nodes = new Set<string>(); const edges = new Set<string>();
  return {
    node(r: KgNodeRow) { nodes.add(r.id); return r; },
    edge(r: KgEdgeRow | null) { if (r) edges.add(r.id); return r; },
    result(extra: Partial<IngestResult> = {}): IngestResult { return { nodes: nodes.size, edges: edges.size, ...extra }; },
  };
};

const shortDate = (d: Date | string | null | undefined) => (d ? (typeof d === 'string' ? d : d.toISOString()).slice(0, 10) : null);

/** "Acme Holdings, Inc." → "acme holdings"; used to merge one organisation across contracts and chronologies. */
export function normalizeEntityName(name: string): string {
  return name.toLowerCase()
    .normalize('NFKD').replace(/\p{M}+/gu, '')
    .replace(/\./g, '')
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\b(the|inc|incorporated|ltd|limited|llc|llp|plc|gmbh|corp|corporation|co|company|sa|sas|bv|nv|ag|pty|srl|spa)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// ───────────────────────── Citator ─────────────────────────

export function caseKey(c: { clusterId?: string | null; url?: string | null; opinionId?: string | null }): string | null {
  if (c.clusterId) return `cl:cluster:${c.clusterId}`;
  const k = authorityKeyFor(c.url ?? '');
  if (k?.kind === 'case' && k.clusterId) return k.externalKey;
  return c.opinionId ? `cl:opinion:${c.opinionId}` : null;
}

/** Ingest the results of one cite check (public case-law nodes and treatment edges). */
export async function ingestCiteResults(results: CiteCheckResult[], meta: { model?: string | null } = {}): Promise<IngestResult> {
  const n = counter();
  for (const r of results) {
    const c = r.case;
    if (r.resolution !== 'resolved' || !c) continue;
    const key = caseKey(c);
    if (!key) continue;
    const cited = n.node(await upsertNode({
      workspaceId: null, kind: 'case', externalKey: key, label: c.caseName || r.normalized,
      data: {
        caseName: c.caseName, citation: r.normalized, citations: c.citations, court: c.court || undefined, courtId: c.courtId || undefined,
        date: c.dateFiled ?? undefined, url: c.url, clusterId: c.clusterId, opinionId: c.opinionId ?? undefined, source: 'courtlistener',
        citator: { flag: r.flag, reason: r.flagReason, citingTotal: r.citingTotal, citingChecked: r.citingChecked, checkedAt: new Date().toISOString() },
      },
    }));
    if (!r.evidence.length) continue;
    // Court ids and models of the citing opinions come from the treatment cache.
    const cache = c.opinionId ? await getDb().select().from(caseTreatments).where(and(
      eq(caseTreatments.citedOpinionId, c.opinionId), inArray(caseTreatments.citingOpinionId, r.evidence.map((e) => e.citingOpinionId)),
    )) : [];
    for (const e of r.evidence) {
      const row = cache.find((x) => x.citingOpinionId === e.citingOpinionId);
      const citingKey = caseKey({ url: e.url, opinionId: e.citingOpinionId });
      if (!citingKey) continue;
      const courtId = String(row?.metadata?.courtId ?? '') || undefined;
      const citing = n.node(await upsertNode({
        workspaceId: null, kind: 'case', externalKey: citingKey, label: e.caseName,
        data: { caseName: e.caseName, court: e.court || undefined, courtId, date: e.date ?? undefined, url: e.url, source: 'courtlistener', opinionId: e.citingOpinionId },
      }));
      n.edge(await upsertEdge({
        workspaceId: null, fromId: citing.id, toId: cited.id, kind: 'treats', treatment: e.treatment, source: 'citator',
        evidence: {
          passage: e.passage || null, reason: e.reason || null, source: 'CourtListener', url: e.url, date: e.date,
          model: row?.model ?? meta.model ?? null, aiAssessed: true,
        },
        metadata: { citingCourtId: courtId ?? null },
      }));
    }
  }
  return n.result();
}

export async function ingestCiteCheck(checkId: string): Promise<IngestResult> {
  const [row] = await getDb().select().from(citeChecks).where(eq(citeChecks.id, checkId));
  if (!row || row.status !== 'done') return { nodes: 0, edges: 0 };
  return ingestCiteResults((row.results ?? []) as unknown as CiteCheckResult[]);
}

// ───────────────────────── EUR-Lex ─────────────────────────

const celexKindLabel = (celex: string) => {
  if (celex.startsWith('6')) return 'Judgment';
  if (celex.startsWith('3')) return celex[5] === 'R' ? 'Regulation' : celex[5] === 'L' ? 'Directive' : celex[5] === 'D' ? 'Decision' : 'Act';
  if (celex.startsWith('1')) return 'Treaty';
  return 'Document';
};

/** "C-311/18" for 62018CJ0311; "Regulation 2016/679" for 32016R0679. */
export function celexShortName(celex: string): string {
  const m6 = /^6(\d{4})([A-Z]{2})0*(\d+)/.exec(celex);
  if (m6) return `${m6[2]!.startsWith('T') ? 'T' : m6[2]!.startsWith('F') ? 'F' : 'C'}-${m6[3]}/${m6[1]!.slice(2)}`;
  const m3 = /^3(\d{4})([A-Z])0*(\d+)/.exec(celex);
  if (m3) return `${celexKindLabel(celex)} ${m3[1]}/${m3[3]}`;
  return `CELEX ${celex}`;
}

const actNodeKind = (celex: string) => (celex.startsWith('6') ? 'case' as const : 'act' as const);
const titleLabel = (celex: string, title: string | null) => title || celexShortName(celex);

export interface IngestCelexOptions { client?: EurlexGraphClient; signal?: AbortSignal }

/** Fetch one act's relations from Cellar and store them (public nodes and edges). */
export async function ingestCelex(raw: string, opts: IngestCelexOptions = {}): Promise<IngestResult> {
  const celex = normalizeCelex(raw);
  if (!celex) throw new Error(`Not a CELEX number: ${raw}`);
  const client = opts.client ?? eurlexGraphClient();
  const info = await client.act(celex, { signal: opts.signal });
  const n = counter();
  const relations = info?.relations ?? [];
  const repealedBy = relations.filter((r) => r.direction === 'in' && r.kind === 'repeals');
  const amendedBy = relations.filter((r) => r.direction === 'in' && r.kind === 'amends');
  const act = n.node(await upsertNode({
    workspaceId: null, kind: actNodeKind(celex), externalKey: `celex:${celex}`, label: titleLabel(celex, info?.title ?? null), keepLabel: !info?.title,
    data: {
      celex, shortName: celexShortName(celex), title: info?.title ?? undefined, date: info?.date ?? undefined, url: eurlexUrl(celex), source: 'eurlex', type: celexKindLabel(celex),
      status: repealedBy.length ? 'repealed' : 'in_force', amendmentCount: amendedBy.length,
      interpretationCount: relations.filter((r) => r.kind === 'interprets').length,
      refreshedAt: new Date().toISOString(), refreshError: null, notFound: info ? undefined : true,
    },
  }));
  const provisionCache = new Map<string, KgNodeRow>();
  const provision = async (art: string) => {
    let p = provisionCache.get(art);
    if (!p) {
      p = n.node(await upsertNode({
        workspaceId: null, kind: 'provision', externalKey: `celex:${celex}:art${art}`, label: `Article ${art} — ${celexShortName(celex)}`,
        data: { celex, article: art, actId: act.id, actKey: `celex:${celex}`, url: eurlexUrl(celex), source: 'eurlex' },
      }));
      provisionCache.set(art, p);
    }
    return p;
  };
  for (const r of relations) {
    const other = n.node(await upsertNode({
      workspaceId: null, kind: actNodeKind(r.celex), externalKey: `celex:${r.celex}`, label: titleLabel(r.celex, r.title), keepLabel: !r.title,
      data: { celex: r.celex, shortName: celexShortName(r.celex), title: r.title ?? undefined, date: r.date ?? undefined, url: eurlexUrl(r.celex), source: 'eurlex', type: celexKindLabel(r.celex) },
    }));
    const locations = r.locations.map(describeLocation);
    const evidence = {
      source: 'EUR-Lex (Cellar)', url: eurlexUrl(r.celex), date: r.validFrom ?? r.date,
      location: locations.length ? [...new Set(locations)].slice(0, 12).join(', ') : null,
      passage: null, aiAssessed: false,
    };
    const [fromId, toId] = r.direction === 'in' ? [other.id, act.id] : [act.id, other.id];
    n.edge(await upsertEdge({ workspaceId: null, fromId, toId, kind: r.kind, source: 'eurlex', evidence, metadata: { celexFrom: r.direction === 'in' ? r.celex : celex } }));
    if (r.direction === 'in' && r.kind !== 'based_on') {
      for (const art of r.articles.slice(0, 30)) {
        const p = await provision(art);
        const locs = r.locations.filter((l) => articleFromLocation(l) === art).map(describeLocation);
        n.edge(await upsertEdge({
          workspaceId: null, fromId: other.id, toId: p.id, kind: r.kind, source: 'eurlex',
          evidence: { ...evidence, location: [...new Set(locs)].join(', ') || `Article ${art}` },
        }));
      }
    }
  }
  return n.result({ acts: [celex] });
}

// ───────────────────────── Research runs ─────────────────────────

const SOURCE_NAMES: Record<string, string> = { courtlistener: 'CourtListener', eurlex: 'EUR-Lex', ecfr: 'eCFR', ukLegislation: 'UK legislation' };

/** Public node for a cited source authority (cases and acts only), or null. */
export async function authorityNode(target: { sourceId: string; title: string; url: string }): Promise<KgNodeRow | null> {
  const k = authorityKeyFor(target.url, target.title);
  if (k) {
    return upsertNode({
      workspaceId: null, kind: k.kind, externalKey: k.externalKey, keepLabel: true,
      label: k.celex ? titleLabel(k.celex, target.title.replace(/^CELEX\s+\S+\s*[:—-]?\s*/i, '') || null) : target.title,
      data: k.celex
        ? { celex: k.celex, shortName: celexShortName(k.celex), url: eurlexUrl(k.celex), source: 'eurlex', type: celexKindLabel(k.celex) }
        : { caseName: target.title, url: target.url, clusterId: k.clusterId, source: 'courtlistener' },
    });
  }
  // Other statutory sources become acts keyed by their url.
  if (target.sourceId === 'ecfr' || target.sourceId === 'ukLegislation') {
    return upsertNode({
      workspaceId: null, kind: 'act', externalKey: `url:${target.url.slice(0, 400)}`, label: target.title,
      data: { url: target.url, source: target.sourceId },
    });
  }
  return null;
}

export interface IngestResearchOptions { refreshAct?: (celex: string) => Promise<unknown> }

export async function ingestResearchRun(runId: string, opts: IngestResearchOptions = {}): Promise<IngestResult> {
  const [run] = await getDb().select().from(researchRuns).where(eq(researchRuns.id, runId));
  if (!run || run.status !== 'done') return { nodes: 0, edges: 0 };
  const n = counter();
  const title = typeof run.metadata?.title === 'string' && run.metadata.title ? run.metadata.title : run.question.slice(0, 120);
  const report = n.node(await upsertNode({
    workspaceId: run.workspaceId, kind: 'document', externalKey: `research:${run.id}`, label: `Research: ${title}`,
    data: { subtype: 'research', url: `/research/${run.id}`, date: shortDate(run.updatedAt), question: run.question.slice(0, 500) },
    anchors: [{ type: 'research', id: run.id }],
  }));
  const keep: string[] = [];
  const acts = new Set<string>();
  for (const c of (run.citations ?? []) as Citation[]) {
    let target: KgNodeRow | null = null;
    if (c.target.kind === 'source') {
      target = await authorityNode(c.target);
      const celex = target?.data?.celex;
      if (typeof celex === 'string' && target?.kind === 'act') acts.add(celex);
    } else {
      target = await upsertNode({
        workspaceId: run.workspaceId, kind: 'document', externalKey: `file:${c.target.fileId}`, label: c.target.fileName,
        data: { fileId: c.target.fileId }, anchors: [{ type: 'file', id: c.target.fileId }],
      });
    }
    if (!target) continue;
    n.node(target);
    const e = n.edge(await upsertEdge({
      workspaceId: run.workspaceId, fromId: report.id, toId: target.id, kind: 'cites', source: 'research',
      evidence: {
        passage: c.quote || null, source: c.target.kind === 'source' ? (SOURCE_NAMES[c.target.sourceId] ?? c.target.sourceId) : 'Vault',
        url: c.target.kind === 'source' ? c.target.url : null, date: shortDate(run.updatedAt), note: `Cited in the research report (verification: ${c.verification}).`,
      },
    }));
    if (e) keep.push(e.id);
  }
  await pruneEdges(run.workspaceId, { fromId: report.id }, ['cites'], keep);
  for (const celex of acts) await opts.refreshAct?.(celex);
  return n.result({ acts: [...acts] });
}

// ───────────────────────── Workspace objects ─────────────────────────

async function entityNode(workspaceId: string, name: string, anchor: { type: 'contract' | 'matter' | 'chronology'; id: string }, data: Record<string, unknown> = {}) {
  const norm = normalizeEntityName(name);
  if (!norm) return null;
  return upsertNode({ workspaceId, kind: 'entity', externalKey: `entity:${norm}`, label: name.trim(), data: { name: name.trim(), ...data }, anchors: [anchor] });
}

async function matterNode(m: typeof matters.$inferSelect) {
  return upsertNode({
    workspaceId: m.workspaceId, kind: 'matter', externalKey: `matter:${m.id}`, label: m.matterNumber ? `${m.name} (${m.matterNumber})` : m.name,
    data: { url: `/matters/${m.id}`, status: m.status, clientName: m.clientName || undefined, date: shortDate(m.createdAt) },
    anchors: [{ type: 'matter', id: m.id }],
  });
}

export async function ingestContract(contractId: string): Promise<IngestResult> {
  const db = getDb();
  const [c] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  if (!c) return { nodes: 0, edges: 0 };
  const n = counter();
  const node = n.node(await upsertNode({
    workspaceId: c.workspaceId, kind: 'contract', externalKey: `contract:${c.id}`, label: c.title,
    data: { url: `/contracts/${c.id}`, status: c.status, counterparty: c.counterparty || undefined, contractType: c.contractType || undefined, date: shortDate(c.createdAt) },
    anchors: [{ type: 'contract', id: c.id }],
  }));
  const keepIn: string[] = []; const keepOut: string[] = [];
  if (c.counterparty.trim()) {
    const ent = await entityNode(c.workspaceId, c.counterparty, { type: 'contract', id: c.id }, { entityKind: 'organization' });
    if (ent) {
      n.node(ent);
      const e = n.edge(await upsertEdge({
        workspaceId: c.workspaceId, fromId: ent.id, toId: node.id, kind: 'party_to', source: 'contract',
        evidence: { source: 'Contract', passage: `Counterparty: ${c.counterparty}`, date: shortDate(c.createdAt), url: `/contracts/${c.id}` },
      }));
      if (e) keepIn.push(e.id);
    }
  }
  if (c.matterId) {
    const [m] = await db.select().from(matters).where(and(eq(matters.id, c.matterId), eq(matters.workspaceId, c.workspaceId)));
    if (m) {
      const mn = n.node(await matterNode(m));
      const e = n.edge(await upsertEdge({
        workspaceId: c.workspaceId, fromId: node.id, toId: mn.id, kind: 'about', source: 'contract',
        evidence: { source: 'Contract', passage: `Filed under matter ${m.name}`, url: `/contracts/${c.id}` },
      }));
      if (e) keepOut.push(e.id);
    }
  }
  await pruneEdges(c.workspaceId, { toId: node.id }, ['party_to'], keepIn);
  await pruneEdges(c.workspaceId, { fromId: node.id }, ['about'], keepOut);
  return n.result();
}

const MAX_MATTER_FILES = 100;

export async function ingestMatter(matterId: string): Promise<IngestResult> {
  const db = getDb();
  const [m] = await db.select().from(matters).where(eq(matters.id, matterId));
  if (!m) return { nodes: 0, edges: 0 };
  const n = counter();
  const node = n.node(await matterNode(m));
  const keepIn: string[] = [];
  if (m.clientName.trim()) {
    const ent = await entityNode(m.workspaceId, m.clientName, { type: 'matter', id: m.id }, { entityKind: 'organization', role: 'client' });
    if (ent) {
      n.node(ent);
      const e = n.edge(await upsertEdge({
        workspaceId: m.workspaceId, fromId: ent.id, toId: node.id, kind: 'party_to', source: 'manual',
        evidence: { source: 'Matter', passage: `Client: ${m.clientName}`, url: `/matters/${m.id}` },
      }));
      if (e) keepIn.push(e.id);
    }
  }
  if (m.projectId) {
    const docs = await db.select({ id: files.id, name: files.name, docType: files.docType, createdAt: files.createdAt }).from(files)
      .where(and(eq(files.projectId, m.projectId), eq(files.workspaceId, m.workspaceId), isNull(files.deletedAt))).orderBy(desc(files.createdAt)).limit(MAX_MATTER_FILES);
    for (const f of docs) {
      const d = n.node(await upsertNode({
        workspaceId: m.workspaceId, kind: 'document', externalKey: `file:${f.id}`, label: f.name,
        data: { fileId: f.id, projectId: m.projectId, docType: f.docType ?? undefined, date: shortDate(f.createdAt) }, anchors: [{ type: 'file', id: f.id }],
      }));
      const e = n.edge(await upsertEdge({
        workspaceId: m.workspaceId, fromId: d.id, toId: node.id, kind: 'about', source: 'manual',
        evidence: { source: 'Matter', passage: `In the matter's Vault project`, url: `/matters/${m.id}` },
      }));
      if (e) keepIn.push(e.id);
    }
  }
  // The matter's own links (client, documents); contract and chronology links belong to their own ingests.
  await pruneEdges(m.workspaceId, { toId: node.id }, ['party_to', 'about'], keepIn, ['manual']);
  const linked = await db.select({ id: contracts.id }).from(contracts).where(and(eq(contracts.matterId, m.id), eq(contracts.workspaceId, m.workspaceId))).limit(200);
  let edges = 0;
  for (const c of linked) edges += (await ingestContract(c.id)).edges;
  const r = n.result();
  return { nodes: r.nodes, edges: r.edges + edges };
}

const MAX_FACTS = 300;

export async function ingestChronology(chronologyId: string): Promise<IngestResult> {
  const db = getDb();
  const [ch] = await db.select().from(chronologies).where(eq(chronologies.id, chronologyId));
  if (!ch) return { nodes: 0, edges: 0 };
  const ws = ch.workspaceId;
  const anchor = { type: 'chronology' as const, id: ch.id };
  const n = counter();
  const chron = n.node(await upsertNode({
    workspaceId: ws, kind: 'concept', externalKey: `chronology:${ch.id}`, label: `Chronology: ${ch.name}`,
    data: { subtype: 'chronology', url: `/chronologies/${ch.id}`, date: shortDate(ch.createdAt) }, anchors: [anchor],
  }));
  if (ch.matterId) {
    const [m] = await db.select().from(matters).where(and(eq(matters.id, ch.matterId), eq(matters.workspaceId, ws)));
    if (m) {
      const mn = n.node(await matterNode(m));
      n.edge(await upsertEdge({ workspaceId: ws, fromId: chron.id, toId: mn.id, kind: 'about', source: 'chronology', evidence: { source: 'Chronology', passage: `Chronology of matter ${m.name}` } }));
    }
  }
  const ents = await db.select().from(entities).where(eq(entities.chronologyId, ch.id)).limit(500);
  const entNode = new Map<string, KgNodeRow>();
  for (const e of ents) {
    const node = await entityNode(ws, e.name, anchor, { entityKind: e.kind, description: e.description || undefined, aliases: e.aliases.length ? e.aliases : undefined });
    if (node) entNode.set(e.id, n.node(node));
  }
  const fs = await db.select().from(facts).where(and(eq(facts.chronologyId, ch.id), ne(facts.status, 'rejected')))
    .orderBy(sql`case ${facts.significance} when 'key' then 0 when 'relevant' then 1 else 2 end`, facts.dateStart).limit(MAX_FACTS);
  const links = fs.length ? await db.select().from(factEntities).where(inArray(factEntities.factId, fs.map((f) => f.id))) : [];
  const fileIds = [...new Set(fs.map((f) => f.sourceFileId).filter((x): x is string => !!x))];
  const fileRows = fileIds.length ? await db.select({ id: files.id, name: files.name }).from(files).where(and(inArray(files.id, fileIds), eq(files.workspaceId, ws))) : [];
  const docNode = new Map<string, KgNodeRow>();
  for (const f of fileRows) {
    docNode.set(f.id, n.node(await upsertNode({
      workspaceId: ws, kind: 'document', externalKey: `file:${f.id}`, label: f.name, data: { fileId: f.id }, anchors: [{ type: 'file', id: f.id }],
    })));
  }
  for (const f of fs) {
    const date = f.dateText || shortDate(f.dateStart) || 'Undated';
    const fact = n.node(await upsertNode({
      workspaceId: ws, kind: 'concept', externalKey: `fact:${f.id}`, label: `${date}: ${f.description}`.slice(0, 300),
      data: { subtype: 'fact', date: shortDate(f.dateStart) ?? undefined, dateText: f.dateText || undefined, significance: f.significance, status: f.status, url: `/chronologies/${ch.id}?fact=${f.id}` },
      anchors: [anchor],
    }));
    n.edge(await upsertEdge({ workspaceId: ws, fromId: fact.id, toId: chron.id, kind: 'about', source: 'chronology', evidence: { source: 'Chronology', date: shortDate(f.dateStart) } }));
    for (const l of links.filter((x) => x.factId === f.id)) {
      const en = entNode.get(l.entityId);
      if (en) n.edge(await upsertEdge({ workspaceId: ws, fromId: fact.id, toId: en.id, kind: 'mentions', source: 'chronology', evidence: { source: 'Chronology', passage: f.description.slice(0, 1000), date: shortDate(f.dateStart) } }));
    }
    const doc = f.sourceFileId ? docNode.get(f.sourceFileId) : undefined;
    if (doc) {
      const quote = (f.citations ?? []).find((c) => c.target.kind === 'file' && c.target.fileId === f.sourceFileId)?.quote ?? null;
      n.edge(await upsertEdge({
        workspaceId: ws, fromId: fact.id, toId: doc.id, kind: 'based_on', source: 'chronology',
        evidence: { source: doc.label, passage: quote, date: shortDate(f.dateStart), url: null },
      }));
    }
  }
  return n.result();
}

/** Everything indexable in a workspace (capped per kind). */
export async function ingestWorkspace(workspaceId: string, opts: IngestResearchOptions = {}): Promise<IngestResult> {
  const db = getDb();
  let nodes = 0; let edges = 0;
  const add = (r: IngestResult) => { nodes += r.nodes; edges += r.edges; };
  for (const c of await db.select({ id: contracts.id }).from(contracts).where(eq(contracts.workspaceId, workspaceId)).orderBy(desc(contracts.updatedAt)).limit(300)) add(await ingestContract(c.id));
  for (const m of await db.select({ id: matters.id }).from(matters).where(eq(matters.workspaceId, workspaceId)).orderBy(desc(matters.updatedAt)).limit(200)) add(await ingestMatter(m.id));
  for (const ch of await db.select({ id: chronologies.id }).from(chronologies).where(eq(chronologies.workspaceId, workspaceId)).orderBy(desc(chronologies.updatedAt)).limit(100)) add(await ingestChronology(ch.id));
  for (const r of await db.select({ id: researchRuns.id }).from(researchRuns).where(and(eq(researchRuns.workspaceId, workspaceId), eq(researchRuns.status, 'done'))).orderBy(desc(researchRuns.updatedAt)).limit(200)) add(await ingestResearchRun(r.id, opts));
  return { nodes, edges };
}

/** Workspace objects changed since `since` (all workspaces), for the worker's incremental sync. */
export async function changedSince(since: Date, limit = 25, workspaceId?: string): Promise<{ source: GraphIngestSource; id: string; updatedAt: Date }[]> {
  const db = getDb();
  const [c, m, ch] = await Promise.all([
    db.select({ id: contracts.id, updatedAt: contracts.updatedAt }).from(contracts)
      .where(and(gt(contracts.updatedAt, since), workspaceId ? eq(contracts.workspaceId, workspaceId) : undefined)).orderBy(contracts.updatedAt).limit(limit),
    db.select({ id: matters.id, updatedAt: matters.updatedAt }).from(matters)
      .where(and(gt(matters.updatedAt, since), workspaceId ? eq(matters.workspaceId, workspaceId) : undefined)).orderBy(matters.updatedAt).limit(limit),
    db.select({ id: chronologies.id, updatedAt: chronologies.updatedAt }).from(chronologies)
      .where(and(gt(chronologies.updatedAt, since), workspaceId ? eq(chronologies.workspaceId, workspaceId) : undefined)).orderBy(chronologies.updatedAt).limit(limit),
  ]);
  return [
    ...c.map((x) => ({ source: 'contract' as const, ...x })),
    ...m.map((x) => ({ source: 'matter' as const, ...x })),
    ...ch.map((x) => ({ source: 'chronology' as const, ...x })),
  ].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime()).slice(0, limit);
}

/** Public acts whose EUR-Lex relations were never fetched or are older than `maxAgeDays`. */
export async function staleActs(maxAgeDays = 7, limit = 3): Promise<string[]> {
  const before = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();
  const rows = await getDb().select({ data: kgNodes.data }).from(kgNodes).where(and(
    isNull(kgNodes.workspaceId), eq(kgNodes.kind, 'act'), sql`${kgNodes.externalKey} like 'celex:%'`,
    or(sql`not (${kgNodes.data} ? 'refreshedAt')`, lt(sql`${kgNodes.data}->>'refreshedAt'`, before)),
    sql`coalesce(${kgNodes.data}->>'refreshFailedAt', '') < ${new Date(Date.now() - 86_400_000).toISOString()}`,
  )).orderBy(kgNodes.updatedAt).limit(limit);
  return rows.map((r) => String(r.data.celex ?? '')).filter(Boolean);
}

/** Record a failed refresh so the tick does not retry it for a day. */
export async function markRefreshFailed(celex: string, error: string): Promise<void> {
  await getDb().update(kgNodes).set({
    data: sql`${kgNodes.data} || ${JSON.stringify({ refreshFailedAt: new Date().toISOString(), refreshError: error.slice(0, 300) })}::jsonb`,
  }).where(and(isNull(kgNodes.workspaceId), eq(kgNodes.externalKey, `celex:${celex}`)));
}

// ───────────────────────── Jobs ─────────────────────────

export interface GraphJobOptions extends IngestResearchOptions { client?: EurlexGraphClient; signal?: AbortSignal }

/** Run one `graph` queue job. */
export async function runGraphJob(job: GraphJob, opts: GraphJobOptions = {}): Promise<IngestResult> {
  const id = job.sourceId ?? '';
  if (job.action === 'refresh') {
    let celex = normalizeCelex(id);
    if (!celex && job.nodeId) {
      const [node] = await getDb().select({ data: kgNodes.data }).from(kgNodes).where(eq(kgNodes.id, job.nodeId));
      celex = normalizeCelex(String(node?.data?.celex ?? ''));
    }
    if (!celex) return { nodes: 0, edges: 0 };
    try {
      return await ingestCelex(celex, { client: opts.client, signal: opts.signal });
    } catch (err) {
      await markRefreshFailed(celex, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }
  switch (job.source as GraphIngestSource | undefined) {
    case 'citecheck': return ingestCiteCheck(id);
    case 'research': return ingestResearchRun(id, opts);
    case 'contract': return ingestContract(id);
    case 'matter': return ingestMatter(id);
    case 'chronology': return ingestChronology(id);
    case 'celex': return runGraphJob({ action: 'refresh', sourceId: id }, opts);
    case 'workspace': return job.workspaceId ? ingestWorkspace(job.workspaceId, opts) : { nodes: 0, edges: 0 };
    default: throw new Error(`Unknown graph source: ${String(job.source)}`);
  }
}
