import { clampLimit, getJson, queryTerms, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

const SPARQL = 'https://publications.europa.eu/webapi/rdf/sparql';

interface SparqlBinding { [k: string]: { type: string; value: string } | undefined }
interface SparqlResponse { results?: { bindings?: SparqlBinding[] } }

/** Build a Virtuoso bif:contains expression: 'a' AND 'b' AND ... (alphanumeric terms only). */
export function eurlexContainsExpr(query: string): string | null {
  const terms = queryTerms(query)
    .map((t) => t.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((t) => t.length >= 3)
    .slice(0, 6);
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

export const eurlex: KnowledgeSource = {
  id: 'eurlex',
  name: 'EUR-Lex',
  description: 'EU legislation, case law of the CJEU and preparatory acts via the Publications Office CELLAR SPARQL endpoint.',
  jurisdiction: 'EU',
  configured: () => true,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 15);
    const expr = eurlexContainsExpr(query);
    if (!expr) return [];
    try {
      const url = `${SPARQL}?query=${encodeURIComponent(eurlexQuery(expr, limit))}&format=${encodeURIComponent('application/sparql-results+json')}`;
      const data = await getJson<SparqlResponse>(url, { headers: { Accept: 'application/sparql-results+json' } });
      const seen = new Set<string>();
      const out: SourceResult[] = [];
      for (const b of data.results?.bindings ?? []) {
        const celex = b.celex?.value;
        const rawTitle = b.title?.value;
        if (!celex || !rawTitle) continue;
        // Skip derived docs (e.g. "_RES" summaries) and duplicates.
        if (celex.includes('_') || seen.has(celex)) continue;
        seen.add(celex);
        const title = rawTitle.replace(/#/g, ' — ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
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
    } catch (err) {
      warn('eurlex', err);
      return [];
    }
  },
};
