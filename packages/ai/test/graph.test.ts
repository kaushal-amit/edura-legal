/**
 * Knowledge graph: pure helpers (CELEX locations, authority keys, entity names) and, against the docker
 * Postgres, ingestion from EUR-Lex (a local fake SPARQL endpoint), the citator and workspace objects; flags,
 * node detail with the evolution timeline, and the one-hop research expansion. DB part skipped when
 * unreachable. Public nodes use fake ids (CELEX year 2099, CourtListener clusters above 9e9) and are deleted.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authorityKeyFor, normalizeCelex, type CiteCheckResult, type ResearchPlanStep } from '@edura/shared';
import { MockProvider } from '../src/llm/mock.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import { articleFromLocation, describeLocation, eurlexGraphClient, parseActResults } from '../src/graph/eurlex.js';
import { celexShortName, normalizeEntityName } from '../src/graph/ingest.js';
import { startFakeSparql, fakeCelexes, REL, type FakeSparql } from './fake-sparql.js';

describe('graph helpers', () => {
  it('reads article numbers from Cellar location codes', () => {
    expect(articleFromLocation('A46P1')).toBe('46');
    expect(articleFromLocation('A04PT2')).toBe('4');
    expect(articleFromLocation('A58P2LJ')).toBe('58');
    expect(articleFromLocation('{AR|http://publications.europa.eu/resource/authority/fd_370/AR} 31')).toBe('31');
    expect(articleFromLocation('{AR|http://x/AR} 3.1')).toBe('3');
    expect(articleFromLocation('RECITAL 12')).toBeNull();
    expect(describeLocation('A46P1')).toBe('Article 46(1)');
    expect(describeLocation('A58P2LJ')).toBe('Article 58(2)(j)');
    expect(describeLocation('A46')).toBe('Article 46');
  });

  it('keys cited authorities by CourtListener cluster or CELEX number', () => {
    expect(authorityKeyFor('https://www.courtlistener.com/opinion/2192183/bell-atlantic-corp-v-twombly/')).toEqual({ kind: 'case', externalKey: 'cl:cluster:2192183', clusterId: '2192183' });
    expect(authorityKeyFor('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679')).toMatchObject({ kind: 'act', externalKey: 'celex:32016R0679' });
    expect(authorityKeyFor('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A62018CJ0311')).toMatchObject({ kind: 'case', celex: '62018CJ0311' });
    expect(authorityKeyFor('https://example.test/x', 'Directive (CELEX 31995L0046, 1995-10-24)')).toMatchObject({ kind: 'act', celex: '31995L0046' });
    expect(authorityKeyFor('https://www.ecfr.gov/current/title-16')).toBeNull();
    expect(normalizeCelex(' 32016r0679 ')).toBe('32016R0679');
    expect(normalizeCelex('not celex')).toBeNull();
    expect(celexShortName('62018CJ0311')).toBe('C-311/18');
    expect(celexShortName('32016R0679')).toBe('Regulation 2016/679');
  });

  it('normalises organisation names so aliases merge', () => {
    expect(normalizeEntityName('Acme Ltd.')).toBe('acme');
    expect(normalizeEntityName('ACME Limited')).toBe('acme');
    expect(normalizeEntityName('The Acme Company, Inc.')).toBe('acme');
    expect(normalizeEntityName('Société Générale S.A.')).toBe('societe generale');
  });

  it('parses Cellar relations, skipping non-legislation "based on" links and unknown predicates', () => {
    const b = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { type: k === 'rel' ? 'uri' : 'literal', value: v }]));
    const info = parseActResults('32016R0679',
      { results: { bindings: [b({ title: 'GDPR', date: '2016-04-27' })] } },
      { results: { bindings: [
        b({ rel: REL.interprets, dir: 'in', other: '62018CJ0311', date: '2020-07-16', title: 'Schrems II' }),
        b({ rel: REL.basedOn, dir: 'in', other: '52020XX0101(01)', date: '2020-01-01', title: 'An opinion' }),
        b({ rel: REL.repeals, dir: 'out', other: '31995L0046', date: '1995-10-24', title: 'Directive 95/46' }),
        b({ rel: 'http://example.test/other', dir: 'in', other: '32020R0001', date: '2020-01-01', title: 'x' }),
      ] } },
      { results: { bindings: [b({ rel: REL.interprets, other: '62018CJ0311', loc: 'A46P1' }), b({ rel: REL.interprets, other: '62018CJ0311', loc: 'A45' })] } });
    expect(info!.title).toBe('GDPR');
    expect(info!.relations).toHaveLength(2);
    expect(info!.relations[0]).toMatchObject({ kind: 'interprets', direction: 'in', celex: '62018CJ0311', articles: ['46', '45'] });
    expect(info!.relations[1]).toMatchObject({ kind: 'repeals', direction: 'out', celex: '31995L0046' });
  });
});

// ───────────────────────── DB-backed ─────────────────────────

const db = await import('@edura/db');
db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from kg_nodes limit 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const hasDb = await dbReachable();

describe.skipIf(!hasDb)('knowledge graph (DB)', () => {
  const C = fakeCelexes();
  const cluster = (n: number) => String(9_000_000_000 + Math.floor(Math.random() * 1_000_000) * 10 + n);
  const CITED = cluster(1); const CITING_A = cluster(2); const CITING_B = cluster(3);
  const clUrl = (id: string) => `https://www.courtlistener.com/opinion/${id}/case-${id}/`;
  let fake: FakeSparql;
  let workspaceId: string; let userId: string;
  let graph: typeof import('../src/graph/ingest.js');
  let read: typeof import('../src/graph/read.js');
  const allVisible = async (rows: { id: string }[]) => new Set(rows.map((r) => r.id));

  beforeAll(async () => {
    setLLMForTesting(new MockProvider());
    setUsageSinkForTesting(async () => undefined);
    process.env.EDURA_GRAPH_AUTO_INGEST = 'off';
    fake = await startFakeSparql({
      [C.act]: {
        title: 'Regulation on test data flows', date: '2099-01-10',
        relations: [
          { rel: REL.amends, dir: 'in', other: C.amending, date: '2099-03-01', title: 'Amending regulation', locations: ['A46P1'], valid: '2099-04-01' },
          { rel: REL.interprets, dir: 'in', other: C.judgment, date: '2099-06-15', title: 'Judgment in Case C-1/99', locations: ['A46P1', 'A45'] },
          { rel: REL.repeals, dir: 'in', other: C.repealing, date: '2099-09-01', title: 'Repealing regulation' },
          { rel: REL.basedOn, dir: 'in', other: C.basedOn, date: '2099-02-01', title: 'Implementing decision' },
        ],
      },
    });
    graph = await import('../src/graph/ingest.js');
    read = await import('../src/graph/read.js');
    const d = db.getDb();
    const { DEFAULT_WORKSPACE_SETTINGS } = await import('@edura/shared');
    const stamp = randomUUID().slice(0, 8);
    const [u] = await d.insert(db.users).values({ email: `graph-${stamp}@ai-test.edura.test`, name: 'Graph Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Graph AI ${stamp}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
  }, 60_000);

  afterAll(async () => {
    setLLMForTesting(null);
    setUsageSinkForTesting(null);
    delete process.env.EDURA_GRAPH_AUTO_INGEST;
    await fake?.close();
    const d = db.getDb();
    const keys = [...Object.values(C).map((c) => `celex:${c}`), `celex:${C.act}:art46`, `celex:${C.act}:art45`, ...[CITED, CITING_A, CITING_B].map((c) => `cl:cluster:${c}`)];
    await d.delete(db.kgNodes).where(db.and(db.isNull(db.kgNodes.workspaceId), db.inArray(db.kgNodes.externalKey, keys)));
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* not opened */ }
  });

  it('ingests an act from EUR-Lex with provisions, flags it repealed and builds its timeline', async () => {
    const client = eurlexGraphClient({ endpoint: fake.url });
    const out = await graph.ingestCelex(C.act, { client });
    expect(out.acts).toEqual([C.act]);
    expect(fake.queries.length).toBe(3);
    // Idempotent: a second ingest creates nothing new.
    const again = await graph.ingestCelex(C.act, { client });
    expect(again.edges).toBe(out.edges);
    const [act] = await db.getDb().select().from(db.kgNodes).where(db.and(db.isNull(db.kgNodes.workspaceId), db.eq(db.kgNodes.externalKey, `celex:${C.act}`)));
    expect(act).toMatchObject({ kind: 'act', label: 'Regulation on test data flows' });
    expect(act!.data).toMatchObject({ status: 'repealed', amendmentCount: 1, interpretationCount: 1, date: '2099-01-10' });
    const count = await db.getDb().select({ n: db.sql<number>`count(*)::int` }).from(db.kgNodes)
      .where(db.and(db.isNull(db.kgNodes.workspaceId), db.eq(db.kgNodes.externalKey, `celex:${C.act}`)));
    expect(count[0]!.n).toBe(1);

    const detail = (await read.graphNodeDetail(act!.id, workspaceId, allVisible))!;
    expect(detail.flag).toMatchObject({ status: 'repealed', title: 'Repealed', aiAssessed: false });
    expect(detail.flag!.evidence[0]).toMatchObject({ label: 'Repealing regulation', source: 'EUR-Lex (Cellar)' });
    expect(detail.timeline.map((t) => t.type)).toEqual(['adopted', 'amended', 'interpreted', 'repealed']);
    expect(detail.timeline[1]).toMatchObject({ date: '2099-04-01', label: 'Amended by Amending regulation' });
    expect(detail.timeline[1]!.evidence.location).toBe('Article 46(1)');
    expect(detail.groups.find((g) => g.kind === 'based_on' && g.direction === 'in')!.items[0]!.node.externalKey).toBe(`celex:${C.basedOn}`);
    expect(detail.provisions.map((p) => p.externalKey)).toEqual([`celex:${C.act}:art45`, `celex:${C.act}:art46`]);

    // The provision: inherits the repeal, and its own timeline holds the amendment and the judgment.
    const art46 = detail.provisions.find((p) => p.externalKey.endsWith(':art46'))!;
    const pd = (await read.graphNodeDetail(art46.id, workspaceId, allVisible))!;
    expect(pd.parent!.id).toBe(act!.id);
    expect(pd.flag!.status).toBe('repealed');
    expect(pd.timeline.map((t) => t.type)).toEqual(['adopted', 'amended', 'interpreted', 'repealed']);
    expect(pd.timeline.find((t) => t.type === 'repealed')!.label).toContain('(the whole act)');

    // Flags by cited url, as Assist and research reports ask for them.
    const missing: string[] = [];
    const flags = await read.precedentFlags([
      { url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.act}` },
      { url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.amending}` },
      { url: 'https://example.test/not-an-authority' },
    ], { onMissingAct: (c) => { missing.push(c); } });
    expect(flags[`https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.act}`]!.status).toBe('repealed');
    // The amending act exists only as a neighbour (never refreshed): no flag yet, and it is queued.
    expect(missing).toEqual([C.amending]);
  });

  it('ingests cite check results as treatment edges and flags the cited case with its evidence', async () => {
    const results = [{
      key: 'x', citation: '999 F.4th 1', normalized: '999 F.4th 1', start: 0, end: 10, occurrences: 1, caseName: 'Cited v. Case', year: '2001',
      resolver: 'courtlistener', resolution: 'resolved', note: null,
      case: { clusterId: CITED, opinionId: null, caseName: 'Cited v. Case', court: 'Court of Appeals for the Ninth Circuit', courtId: 'ca9', dateFiled: '2001-01-01', url: clUrl(CITED), citations: ['999 F.4th 1'] },
      candidates: [], flag: 'amber', flagReason: 'Caution', counts: {}, citingTotal: 2, citingChecked: 2,
      evidence: [
        { citingOpinionId: '1', caseName: 'Later v. Court', court: 'Ninth Circuit', date: '2010-05-01', url: clUrl(CITING_A), treatment: 'criticized', passage: 'We have doubts about Cited v. Case and decline to extend it.', reason: 'Expresses doubt', cached: false },
        { citingOpinionId: '2', caseName: 'Other v. Party', court: 'Ninth Circuit', date: '2012-02-02', url: clUrl(CITING_B), treatment: 'followed', passage: 'Following Cited v. Case, we hold...', reason: 'Applies it', cached: false },
      ],
    }] as unknown as CiteCheckResult[];
    const out = await graph.ingestCiteResults(results);
    expect(out).toMatchObject({ nodes: 3, edges: 2 });
    const flags = await read.precedentFlags([{ url: clUrl(CITED) }]);
    const f = flags[clUrl(CITED)]!;
    expect(f).toMatchObject({ status: 'amber', title: 'Caution', aiAssessed: true });
    expect(f.evidence[0]).toMatchObject({ label: 'Later v. Court', note: 'criticized', passage: 'We have doubts about Cited v. Case and decline to extend it.', source: 'CourtListener', aiAssessed: true });
    const [cited] = await db.getDb().select().from(db.kgNodes).where(db.and(db.isNull(db.kgNodes.workspaceId), db.eq(db.kgNodes.externalKey, `cl:cluster:${CITED}`)));
    const detail = (await read.graphNodeDetail(cited!.id, workspaceId, allVisible))!;
    expect(detail.groups[0]).toMatchObject({ kind: 'treats', direction: 'in' });
    expect(detail.groups[0]!.items.map((i) => i.edge.treatment)).toEqual(['criticized', 'followed']);
    expect(detail.timeline.map((t) => t.type)).toEqual(['decided', 'treated', 'treated']);
  });

  it('expands research one hop through the graph within the search budget (and not when disabled or empty)', async () => {
    const { conductResearch, resolveBudget } = await import('../src/research/run.js');
    const { normalizeResearchPlan } = await import('../src/research/plan.js');
    const plan = (): ResearchPlanStep[] => normalizeResearchPlan([{ question: 'Is Cited v. Case still good law?', searches: [{ source: 'courtlistener', query: 'cited v case' }] }], ['courtlistener'], 12);
    const search = async ({ registry }: { registry: import('../src/citations.js').CitationRegistry }) => {
      const [row] = await db.getDb().insert(db.sourceSnippets).values({ workspaceId, sourceId: 'courtlistener', title: 'Cited v. Case', url: clUrl(CITED), text: 'Cited v. Case holds that notice must be written.' }).returning();
      return [registry.addSnippet({ snippetId: row!.id, sourceId: 'courtlistener', title: 'Cited v. Case', url: clUrl(CITED), text: 'Cited v. Case holds that notice must be written.' })];
    };
    const base = { workspaceId, question: 'Is Cited v. Case still good law?', jurisdictions: ['US'], title: 'Good law', available: ['courtlistener' as const], projectIds: [], usage: { searches: 0, inputTokens: 0, outputTokens: 0 }, notes: [], search };
    const out = await conductResearch({ ...base, plan: plan(), budget: resolveBudget({ maxSearches: 3 }) });
    const g = out.plan[0]!.searches.find((s) => s.query.startsWith('Knowledge graph'))!;
    expect(g).toMatchObject({ status: 'done', resultCount: 2, followUp: true, source: 'courtlistener' });
    expect(out.usage.searches).toBe(2);
    // The criticizing case comes first, and the report cites it.
    expect(out.report).toContain('Later v. Court');
    expect(out.citations.some((c) => c.target.kind === 'source' && c.target.url === clUrl(CITING_A))).toBe(true);

    const off = await conductResearch({ ...base, plan: plan(), budget: resolveBudget({ maxSearches: 3 }), graphExpand: false });
    expect(off.plan[0]!.searches.some((s) => s.query.startsWith('Knowledge graph'))).toBe(false);
    // No budget left: no expansion.
    const tight = await conductResearch({ ...base, plan: plan(), budget: resolveBudget({ maxSearches: 1 }) });
    expect(tight.usage.searches).toBe(1);
    expect(tight.plan[0]!.searches).toHaveLength(1);
  });

  it('indexes contracts, matters, chronologies and research runs as workspace nodes with anchors', async () => {
    const d = db.getDb();
    const retrieval = await import('@edura/retrieval');
    const f = await retrieval.saveUpload({ workspaceId, userId, name: 'supply.txt', mimeType: 'text/plain', buffer: Buffer.from('On 3 March 2024 Acme Ltd terminated the supply agreement.') });
    const [m] = await d.insert(db.matters).values({ workspaceId, ownerId: userId, name: 'Acme dispute', clientName: 'Beta GmbH' }).returning();
    const [c] = await d.insert(db.contracts).values({ workspaceId, ownerId: userId, fileId: f.id, title: 'Supply agreement', counterparty: 'Acme Ltd.', matterId: m!.id, status: 'signed' }).returning();
    const [ch] = await d.insert(db.chronologies).values({ workspaceId, ownerId: userId, name: 'Termination', matterId: m!.id }).returning();
    const [ent] = await d.insert(db.entities).values({ chronologyId: ch!.id, name: 'ACME Limited', kind: 'organization' }).returning();
    const quote = 'On 3 March 2024 Acme Ltd terminated the supply agreement.';
    const [fact] = await d.insert(db.facts).values({
      chronologyId: ch!.id, description: 'Acme terminated the supply agreement.', dateText: '3 March 2024', dateStart: new Date('2024-03-03'), sourceFileId: f.id,
      citations: [{ index: 1, target: { kind: 'file', fileId: f.id, fileName: 'supply.txt', chunkId: 'x' }, quote, verification: 'verified' }],
    }).returning();
    await d.insert(db.factEntities).values({ factId: fact!.id, entityId: ent!.id });

    await graph.ingestContract(c!.id);
    await graph.ingestChronology(ch!.id);
    await graph.ingestMatter(m!.id);
    const nodes = await d.select().from(db.kgNodes).where(db.eq(db.kgNodes.workspaceId, workspaceId));
    const acme = nodes.filter((n) => n.kind === 'entity' && n.externalKey === 'entity:acme');
    expect(acme).toHaveLength(1);
    // One organisation, reachable through the contract and the chronology.
    expect((acme[0]!.metadata.anchors as { type: string }[]).map((a) => a.type).sort()).toEqual(['chronology', 'contract']);
    expect(nodes.some((n) => n.kind === 'entity' && n.externalKey === 'entity:beta')).toBe(true);
    const factNode = nodes.find((n) => n.externalKey === `fact:${fact!.id}`)!;
    const fd = (await read.graphNodeDetail(factNode.id, workspaceId, allVisible))!;
    const basedOn = fd.groups.find((g) => g.kind === 'based_on')!;
    expect(basedOn.items[0]!.node.label).toBe('supply.txt');
    expect(basedOn.items[0]!.edge.evidence.passage).toBe(quote);
    expect(fd.groups.find((g) => g.kind === 'mentions')!.items[0]!.node.externalKey).toBe('entity:acme');

    // A visibility filter that hides the contract anchor hides the contract node and its links.
    const contractNode = nodes.find((n) => n.externalKey === `contract:${c!.id}`)!;
    const noContract = async (rows: typeof nodes) => new Set(rows.filter((r) => r.workspaceId === null || !(r.metadata.anchors as { type: string }[]).every((a) => a.type === 'contract')).map((r) => r.id));
    expect(await read.graphNodeDetail(contractNode.id, workspaceId, noContract)).toBeNull();
    const md = (await read.graphNodeDetail(nodes.find((n) => n.externalKey === `matter:${m!.id}`)!.id, workspaceId, noContract))!;
    expect(md.groups.flatMap((g) => g.items.map((i) => i.node.kind))).not.toContain('contract');
    // Another workspace never sees these nodes.
    expect(await read.graphNodeDetail(contractNode.id, randomUUID(), allVisible)).toBeNull();

    // Re-ingest after the counterparty changes: the old party link is pruned.
    await d.update(db.contracts).set({ counterparty: 'Gamma LLC' }).where(db.eq(db.contracts.id, c!.id));
    await graph.ingestContract(c!.id);
    const cd = (await read.graphNodeDetail(contractNode.id, workspaceId, allVisible))!;
    expect(cd.groups.find((g) => g.kind === 'party_to')!.items.map((i) => i.node.label)).toEqual(['Gamma LLC']);

    // Research run citations → a report node citing public authorities and Vault files.
    const [run] = await d.insert(db.researchRuns).values({
      workspaceId, userId, question: 'Termination notice', status: 'done',
      citations: [
        { index: 1, target: { kind: 'source', sourceId: 'eurlex', title: 'Regulation on test data flows', url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${C.act}`, snippetId: randomUUID() }, quote: 'Article 46', verification: 'verified' },
        { index: 2, target: { kind: 'file', fileId: f.id, fileName: 'supply.txt', chunkId: 'x' }, quote, verification: 'verified' },
        { index: 3, target: { kind: 'source', sourceId: 'web', title: 'A blog', url: 'https://example.test/blog', snippetId: randomUUID() }, quote: 'x', verification: 'unchecked' },
      ],
    }).returning();
    const refreshed: string[] = [];
    const r = await graph.ingestResearchRun(run!.id, { refreshAct: async (cx) => { refreshed.push(cx); } });
    expect(r.edges).toBe(2);
    expect(refreshed).toEqual([C.act]);
    const reportNode = (await d.select().from(db.kgNodes).where(db.and(db.eq(db.kgNodes.workspaceId, workspaceId), db.eq(db.kgNodes.externalKey, `research:${run!.id}`))))[0]!;
    const rd = (await read.graphNodeDetail(reportNode.id, workspaceId, allVisible))!;
    expect(rd.groups[0]!.items.map((i) => i.node.kind).sort()).toEqual(['act', 'document']);

    const found = await read.searchGraphNodes({ workspaceId, q: 'acme', isVisible: allVisible });
    expect(found.map((n) => n.externalKey)).toContain('entity:acme');
    // The graph home lists recent nodes with an empty query (no constant sort key).
    const recent = await read.searchGraphNodes({ workspaceId, q: '', isVisible: allVisible });
    expect(recent.length).toBeGreaterThan(0);
    const stats = await read.graphStats(workspaceId);
    expect(stats.workspaceNodes).toBeGreaterThan(5);
  });
});
