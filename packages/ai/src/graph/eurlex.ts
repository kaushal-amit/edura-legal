/**
 * EUR-Lex relations for the knowledge graph, from the Publications Office Cellar SPARQL endpoint.
 *
 * For one act (CELEX number): its title and date; the acts that amend or repeal it (and those it amends or
 * repeals); the acts based on it and its own legal basis; and the CJEU judgments that interpret it. Article
 * level locations come from the OWL annotations Cellar attaches to those links
 * (`annotation:reference_to_modified_location`, e.g. "A46P1" or "{AR|…} 31").
 *
 * The endpoint is configurable (`EURLEX_SPARQL_URL`, or the `endpoint` option) so tests use a local fake.
 */
import { normalizeCelex } from '@edura/shared';

export const EURLEX_SPARQL_DEFAULT = 'https://publications.europa.eu/webapi/rdf/sparql';

const CDM = 'http://publications.europa.eu/ontology/cdm#';
export const CDM_RELATIONS = {
  amends: `${CDM}resource_legal_amends_resource_legal`,
  repeals: `${CDM}resource_legal_repeals_resource_legal`,
  implicitlyRepeals: `${CDM}resource_legal_implicitly_repeals_resource_legal`,
  interprets: `${CDM}case-law_interpretes_resource_legal`,
  basedOn: `${CDM}resource_legal_based_on_resource_legal`,
} as const;

export type ActRelationKind = 'amends' | 'repeals' | 'interprets' | 'based_on';

export interface ActRelation {
  /** Graph direction: `in` = other → act (other amends / repeals / interprets / is based on the act); `out` = act → other. */
  direction: 'in' | 'out';
  kind: ActRelationKind;
  celex: string;
  title: string | null;
  date: string | null;
  /** Articles of the act the link concerns (incoming links only), e.g. ["46", "45"]. */
  articles: string[];
  /** Raw Cellar location codes, e.g. ["A46P1"]. */
  locations: string[];
  /** Start of validity of an amendment, when Cellar states it. */
  validFrom: string | null;
}

export interface ActInfo { celex: string; title: string | null; date: string | null; relations: ActRelation[] }

interface Binding { [k: string]: { type: string; value: string } | undefined }
interface SparqlJson { results?: { bindings?: Binding[] } }

export interface EurlexGraphClient {
  readonly endpoint: string;
  act(celex: string, opts?: { signal?: AbortSignal }): Promise<ActInfo | null>;
}

const lit = (celex: string) => `"${celex.replace(/[^0-9A-Z()]/gi, '')}"`;
const ENG = '<http://publications.europa.eu/resource/authority/language/ENG>';

/** Title and date of the act. */
export function actInfoQuery(celex: string): string {
  return `PREFIX cdm: <${CDM}>
SELECT ?title ?date WHERE {
  ?w cdm:resource_legal_id_celex ?c . FILTER(str(?c) = ${lit(celex)})
  OPTIONAL { ?w cdm:work_date_document ?date }
  OPTIONAL { ?e cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language ${ENG} ; cdm:expression_title ?title }
} LIMIT 1`;
}

/** Incoming and outgoing amends / repeals / based-on links and incoming interpretations, with title and date. */
export function actRelationsQuery(celex: string, limit = 400): string {
  const r = CDM_RELATIONS;
  return `PREFIX cdm: <${CDM}>
SELECT DISTINCT ?rel ?dir ?other ?date ?title WHERE {
  ?w cdm:resource_legal_id_celex ?c . FILTER(str(?c) = ${lit(celex)})
  { ?o ?rel ?w . BIND("in" AS ?dir) FILTER(?rel IN (<${r.amends}>, <${r.repeals}>, <${r.implicitlyRepeals}>, <${r.interprets}>, <${r.basedOn}>)) }
  UNION
  { ?w ?rel ?o . BIND("out" AS ?dir) FILTER(?rel IN (<${r.amends}>, <${r.repeals}>, <${r.implicitlyRepeals}>, <${r.basedOn}>)) }
  ?o cdm:resource_legal_id_celex ?other .
  OPTIONAL { ?o cdm:work_date_document ?date }
  OPTIONAL { ?e cdm:expression_belongs_to_work ?o ; cdm:expression_uses_language ${ENG} ; cdm:expression_title ?title }
} LIMIT ${limit}`;
}

/** Article-level locations of incoming links (OWL annotations on amends / repeals / interprets). */
export function actLocationsQuery(celex: string, limit = 1500): string {
  const r = CDM_RELATIONS;
  return `PREFIX cdm: <${CDM}>
PREFIX owl: <http://www.w3.org/2002/07/owl#>
PREFIX ann: <http://publications.europa.eu/ontology/annotation#>
SELECT DISTINCT ?rel ?other ?loc ?valid WHERE {
  ?w cdm:resource_legal_id_celex ?c . FILTER(str(?c) = ${lit(celex)})
  ?a owl:annotatedTarget ?w ; owl:annotatedSource ?o ; owl:annotatedProperty ?rel .
  FILTER(?rel IN (<${r.amends}>, <${r.repeals}>, <${r.implicitlyRepeals}>, <${r.interprets}>))
  ?o cdm:resource_legal_id_celex ?other .
  OPTIONAL { ?a ann:reference_to_modified_location ?loc }
  OPTIONAL { ?a ann:start_of_validity ?valid }
} LIMIT ${limit}`;
}

/** "A46P1" → "46"; "{AR|http://…/AR} 31" → "31"; "A04PT2" → "4". Null for recitals, annexes and unknown codes. */
export function articleFromLocation(loc: string): string | null {
  const s = loc.trim();
  const a = /^A0*(\d{1,4}[A-Z]?)(?=P|$|L|PT|\b)/i.exec(s);
  if (a) return a[1]!.replace(/^0+/, '').toLowerCase();
  const b = /\{AR\|[^}]*\}\s*0*(\d{1,4}[a-z]?)/i.exec(s);
  if (b) return b[1]!.toLowerCase();
  return null;
}

/** "A46P1" → "Article 46(1)"; "A58P2LJ" → "Article 58(2)(j)"; "{AR|…} 31" → "Article 31". */
export function describeLocation(loc: string): string {
  const s = loc.trim();
  const m = /^A0*(\d{1,4}[A-Z]?)(?:P(?:T)?0*(\d{1,3}))?(?:L([A-Z0-9]{1,3}))?$/i.exec(s);
  if (m) return `Article ${m[1]}${m[2] ? `(${m[2]})` : ''}${m[3] ? `(${m[3].toLowerCase()})` : ''}`;
  const art = articleFromLocation(s);
  return art ? `Article ${art}` : s.replace(/\{[^}]*\}\s*/g, '').trim() || s;
}

const KIND_OF: Record<string, ActRelationKind> = {
  [CDM_RELATIONS.amends]: 'amends',
  [CDM_RELATIONS.repeals]: 'repeals',
  [CDM_RELATIONS.implicitlyRepeals]: 'repeals',
  [CDM_RELATIONS.interprets]: 'interprets',
  [CDM_RELATIONS.basedOn]: 'based_on',
};

const cleanTitle = (t: string | undefined) => (t ? t.replace(/#/g, ' — ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400) : null);

/** Parse the three query results into one ActInfo (pure; exported for tests). */
export function parseActResults(celex: string, info: SparqlJson, relations: SparqlJson, locations: SparqlJson): ActInfo | null {
  const head = info.results?.bindings?.[0];
  const rels = new Map<string, ActRelation>();
  for (const b of relations.results?.bindings ?? []) {
    const kind = KIND_OF[b.rel?.value ?? ''];
    const other = normalizeCelex(b.other?.value);
    const dir = b.dir?.value === 'out' ? 'out' : 'in';
    if (!kind || !other || other === celex || other.includes('_')) continue;
    // Only legislation is "based on" an act in a useful sense (skip opinions, resolutions, preparatory acts).
    if (kind === 'based_on' && dir === 'in' && !other.startsWith('3')) continue;
    if (kind === 'interprets' && !other.startsWith('6')) continue;
    const key = `${dir}:${kind}:${other}`;
    const prev = rels.get(key);
    if (prev) { prev.title ??= cleanTitle(b.title?.value); continue; }
    rels.set(key, { direction: dir, kind, celex: other, title: cleanTitle(b.title?.value), date: b.date?.value?.slice(0, 10) ?? null, articles: [], locations: [], validFrom: null });
  }
  for (const b of locations.results?.bindings ?? []) {
    const kind = KIND_OF[b.rel?.value ?? ''];
    const other = normalizeCelex(b.other?.value);
    if (!kind || !other) continue;
    const r = rels.get(`in:${kind}:${other}`);
    if (!r) continue;
    const loc = b.loc?.value;
    if (loc && !r.locations.includes(loc)) {
      r.locations.push(loc);
      const art = articleFromLocation(loc);
      if (art && !r.articles.includes(art)) r.articles.push(art);
    }
    if (b.valid?.value && !r.validFrom) r.validFrom = b.valid.value.slice(0, 10);
  }
  if (!head && !rels.size) return null;
  return { celex, title: cleanTitle(head?.title?.value), date: head?.date?.value?.slice(0, 10) ?? null, relations: [...rels.values()] };
}

export function eurlexGraphClient(opts: { endpoint?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): EurlexGraphClient {
  const endpoint = opts.endpoint ?? process.env.EURLEX_SPARQL_URL ?? EURLEX_SPARQL_DEFAULT;
  const f = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 45_000;
  async function query(q: string, signal?: AbortSignal): Promise<SparqlJson> {
    const url = `${endpoint}?query=${encodeURIComponent(q)}&format=${encodeURIComponent('application/sparql-results+json')}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort);
    try {
      const res = await f(url, { headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'EduraLegal/1.0 (knowledge graph)' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`EUR-Lex SPARQL returned ${res.status}`);
      return (await res.json()) as SparqlJson;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return {
    endpoint,
    async act(raw, o = {}) {
      const celex = normalizeCelex(raw);
      if (!celex) throw new Error(`Not a CELEX number: ${raw}`);
      const [info, relations, locations] = await Promise.all([
        query(actInfoQuery(celex), o.signal),
        query(actRelationsQuery(celex), o.signal),
        query(actLocationsQuery(celex), o.signal).catch(() => ({}) as SparqlJson),
      ]);
      return parseActResults(celex, info, relations, locations);
    },
  };
}
