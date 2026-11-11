import { clampLimit, getJson, getText, htmlToPlain, queryTerms, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

const SPARQL = 'https://publications.europa.eu/webapi/rdf/sparql';
/** Cellar content negotiation: the act's text as XHTML. (The eur-lex.europa.eu site answers bots with a WAF challenge.) */
const CELLAR_CELEX = 'https://publications.europa.eu/resource/celex/';

interface SparqlBinding { [k: string]: { type: string; value: string } | undefined }
interface SparqlResponse { results?: { bindings?: SparqlBinding[] } }

/** Words that say what kind of act or where in it, not what it is about: they make title matches fail. */
const GENERIC = new Set(('regulation regulations directive directives decision decisions implementing delegated commission council parliament european ' +
  'union eu ec eec euratom article articles chapter chapters recital recitals paragraph annex law laws legal requirement requirements rules rule ' +
  'case judgment court the and for under with from into what which when does must should').split(' '));

/** Build a Virtuoso bif:contains expression: 'a' AND 'b' AND ... (alphanumeric terms only). */
export function eurlexContainsExpr(query: string, maxTerms = 6): string | null {
  const terms = queryTerms(query)
    .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !GENERIC.has(t.toLowerCase()))
    .slice(0, maxTerms);
  if (!terms.length) return null;
  return terms.map((t) => `'${t}'`).join(' AND ');
}

export function eurlexQuery(expr: string, limit: number): string {
  return `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT DISTINCT ?celex ?title ?date WHERE {
  ?expr cdm:expression_title ?title .
  ?title bif:contains "${expr}" .
  ?expr cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ;
        cdm:expression_belongs_to_work ?work .
  ?work cdm:resource_legal_id_celex ?celex .
  OPTIONAL { ?work cdm:work_date_document ?date }
} ORDER BY DESC(?date) LIMIT ${limit * 3}`;
}

/** Title and date of known CELEX numbers (exact lookup). */
export function eurlexCelexQuery(celexes: string[]): string {
  const values = celexes.map((c) => `"${c.replace(/[^0-9A-Z()]/gi, '')}"`).join(' ');
  return `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT DISTINCT ?celex ?title ?date WHERE {
  VALUES ?id { ${values} }
  ?work cdm:resource_legal_id_celex ?celex .
  FILTER(str(?celex) = ?id)
  ?expr cdm:expression_belongs_to_work ?work ;
        cdm:expression_title ?title ;
        cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> .
  OPTIONAL { ?work cdm:work_date_document ?date }
}`;
}

const TYPE_LETTER: Record<string, string> = { regulation: 'R', directive: 'L', decision: 'D' };

/**
 * CELEX numbers named in a query: "Regulation (EU) 2016/679", "Implementing Decision (EU) 2021/914",
 * "Directive 95/46/EC", "Regulation (EC) No 45/2001", "GDPR", and CJEU cases "C-311/18".
 */
export function eurlexIdentifiers(query: string): string[] {
  const out: string[] = [];
  const add = (c: string) => { if (!out.includes(c)) out.push(c); };
  if (/\bGDPR\b/i.test(query)) add('32016R0679');
  const act = /\b(?:implementing\s+|delegated\s+)?(regulation|directive|decision)\s*(?:\((?:EU|EC|EEC|Euratom)\)\s*)?(?:No\.?\s*)?(\d{1,4})\/(\d{1,4})(?:\/(?:EU|EC|EEC))?/gi;
  for (const m of query.matchAll(act)) {
    const letter = TYPE_LETTER[m[1]!.toLowerCase()]!;
    const a = m[2]!; const b = m[3]!;
    // New style is year/number (2016/679); old style regulations are number/year (45/2001); old directives year/number (95/46).
    let year: string; let num: string;
    if (a.length === 4) { year = a; num = b; } else if (b.length === 4) { year = b; num = a; } else { year = (Number(a) > 50 ? '19' : '20') + a.padStart(2, '0'); num = b; }
    add(`3${year}${letter}${num.padStart(4, '0')}`);
  }
  for (const m of query.matchAll(/\b([CT])[-‑–](\d{1,4})\/(\d{2})\b/g)) {
    const yy = Number(m[3]);
    add(`6${yy > 50 ? '19' : '20'}${m[3]}${m[1] === 'C' ? 'CJ' : 'TJ'}${m[2]!.padStart(4, '0')}`);
  }
  return out.slice(0, 5);
}

/** The paragraphs of `text` that best match the query terms, in document order, up to `maxChars`. */
export function eurlexPassages(text: string, query: string, maxChars = 3500): string {
  const terms = [...new Set(queryTerms(query).map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')).filter((t) => t.length >= 4 && !GENERIC.has(t)))];
  const paras = text.split(/\n{2,}|\n(?=Article \d)/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter((p) => p.length >= 40);
  if (!paras.length) return text.slice(0, maxChars);
  const scored = paras.map((p, i) => {
    const low = p.toLowerCase();
    let score = 0;
    for (const t of terms) if (low.includes(t.slice(0, Math.max(5, t.length - 2)))) score += 1;
    if (/^Article \d+/.test(p)) score += 0.5; // operative provisions over recitals
    return { i, p, score };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score || x.i - y.i);
  const chosen: typeof scored = [];
  let size = 0;
  for (const x of scored) {
    const piece = x.p.length > 1200 ? x.p.slice(0, 1200) + ' …' : x.p;
    if (size + piece.length > maxChars) continue;
    chosen.push({ ...x, p: piece });
    size += piece.length + 2;
    if (size >= maxChars * 0.9) break;
  }
  if (!chosen.length) return paras.slice(0, 3).join('\n\n').slice(0, maxChars);
  return chosen.sort((x, y) => x.i - y.i).map((x) => x.p).join('\n\n');
}

/** The same passage selection, for any source that fetches a full legal text (eCFR sections, …). */
export const selectPassages = eurlexPassages;

/** Plain text of an act from Cellar, cached (acts don't change; a small LRU keeps memory bounded). */
const textCache = new Map<string, Promise<string | null>>();
async function actText(celex: string): Promise<string | null> {
  const hit = textCache.get(celex);
  if (hit) { textCache.delete(celex); textCache.set(celex, hit); return hit; }
  const p = (async () => {
    try {
      const html = await getText(CELLAR_CELEX + encodeURIComponent(celex), {
        headers: { Accept: 'application/xhtml+xml, text/html;q=0.9', 'Accept-Language': 'eng' }, timeoutMs: 25_000,
      });
      return html.length > 8_000_000 ? null : htmlToPlain(html);
    } catch (err) {
      warn('eurlex', err);
      return null;
    }
  })();
  textCache.set(celex, p);
  if (textCache.size > 40) textCache.delete(textCache.keys().next().value!);
  p.then((v) => { if (v === null) textCache.delete(celex); }).catch(() => textCache.delete(celex));
  return p;
}

/** Human label for the CELEX sector (first character). */
function celexKind(celex: string): string {
  switch (celex[0]) {
    case '3': return celex[5] === 'R' ? 'Regulation' : celex[5] === 'L' ? 'Directive' : celex[5] === 'D' ? 'Decision' : 'Legal act';
    case '6': return 'Case law';
    case '5': return 'Preparatory act';
    case '1': return 'Treaty';
    case '2': return 'International agreement';
    default: return 'Document';
  }
}

function toResults(data: SparqlResponse, limit: number, seen = new Set<string>()): SourceResult[] {
  const out: SourceResult[] = [];
  for (const b of data.results?.bindings ?? []) {
    const celex = b.celex?.value;
    const rawTitle = b.title?.value;
    if (!celex || !rawTitle) continue;
    // Skip derived docs (e.g. "_RES" summaries) and duplicates.
    if (celex.includes('_') || seen.has(celex)) continue;
    seen.add(celex);
    const title = rawTitle.replace(/#/g, ' — ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
    const date = b.date?.value;
    out.push({
      title: title.length > 240 ? title.slice(0, 237) + '…' : title,
      url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${encodeURIComponent(celex)}`,
      text: `${celexKind(celex)} (CELEX ${celex}${date ? `, ${date}` : ''}): ${title}`,
      citation: `CELEX ${celex}`,
      date,
      metadata: { celex, kind: celexKind(celex) },
    });
    if (out.length >= limit) break;
  }
  return out;
}

const sparql = (q: string) => getJson<SparqlResponse>(
  `${SPARQL}?query=${encodeURIComponent(q)}&format=${encodeURIComponent('application/sparql-results+json')}`,
  { headers: { Accept: 'application/sparql-results+json' }, timeoutMs: 20_000 },
);

/** How many top results get their text fetched (each is one Cellar request, cached). */
const FULL_TEXT_RESULTS = 2;

export const eurlex: KnowledgeSource = {
  id: 'eurlex',
  name: 'EUR-Lex',
  description: 'EU legislation, case law of the CJEU and preparatory acts via the Publications Office CELLAR SPARQL endpoint.',
  jurisdiction: 'EU',
  configured: () => true,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 15);
    try {
      const seen = new Set<string>();
      const out: SourceResult[] = [];
      // 1. Acts and cases named in the query, looked up directly.
      const ids = eurlexIdentifiers(query);
      if (ids.length) out.push(...toResults(await sparql(eurlexCelexQuery(ids)), limit, seen));
      // 2. Title search, relaxing the number of required terms until something matches.
      for (const n of [5, 3, 2]) {
        if (out.length >= limit) break;
        const expr = eurlexContainsExpr(query, n);
        if (!expr) break;
        const found = toResults(await sparql(eurlexQuery(expr, limit)), limit - out.length, seen);
        out.push(...found);
        if (found.length) break;
      }
      // 3. The best-matching passages of the top results, so answers can quote the act itself.
      await Promise.all(out.slice(0, FULL_TEXT_RESULTS).map(async (r) => {
        const celex = String(r.metadata?.celex ?? '');
        const text = celex ? await actText(celex) : null;
        if (text) {
          r.text = `${r.text}\n\n${eurlexPassages(text, query)}`;
          r.metadata = { ...r.metadata, fullText: true };
        }
      }));
      return out;
    } catch (err) {
      warn('eurlex', err);
      return [];
    }
  },
};
