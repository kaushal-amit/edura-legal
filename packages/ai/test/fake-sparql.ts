/**
 * A local fake of the Cellar SPARQL endpoint for knowledge-graph tests (never the real EU servers).
 * It recognises the three queries of `eurlexGraphClient` (act info, relations, article locations) by their
 * shape, reads the CELEX number from `FILTER(str(?c) = "…")`, and answers from the given fixtures in the
 * SPARQL JSON results format.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const CDM = 'http://publications.europa.eu/ontology/cdm#';
export const REL = {
  amends: `${CDM}resource_legal_amends_resource_legal`,
  repeals: `${CDM}resource_legal_repeals_resource_legal`,
  interprets: `${CDM}case-law_interpretes_resource_legal`,
  basedOn: `${CDM}resource_legal_based_on_resource_legal`,
};

export interface FakeAct {
  title: string;
  date: string;
  relations: { rel: string; dir: 'in' | 'out'; other: string; date: string; title: string; locations?: string[]; valid?: string }[];
}

export interface FakeSparql { url: string; queries: string[]; close(): Promise<void> }

const lit = (value: string) => ({ type: 'literal', value });

export async function startFakeSparql(acts: Record<string, FakeAct>): Promise<FakeSparql> {
  const queries: string[] = [];
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = u.searchParams.get('query') ?? '';
    queries.push(q);
    const celex = /str\(\?c\) = "([^"]+)"/.exec(q)?.[1] ?? '';
    const act = acts[celex];
    let bindings: Record<string, { type: string; value: string }>[] = [];
    if (act) {
      if (q.includes('ann:reference_to_modified_location')) {
        bindings = act.relations.filter((r) => r.dir === 'in').flatMap((r) => (r.locations ?? []).map((loc) => ({
          rel: { type: 'uri', value: r.rel }, other: lit(r.other), loc: lit(loc), ...(r.valid ? { valid: lit(r.valid) } : {}),
        })));
      } else if (q.includes('?rel ?dir')) {
        bindings = act.relations.map((r) => ({ rel: { type: 'uri', value: r.rel }, dir: lit(r.dir), other: lit(r.other), date: lit(r.date), title: lit(r.title) }));
      } else {
        bindings = [{ title: lit(act.title), date: lit(act.date) }];
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/sparql-results+json' });
    res.end(JSON.stringify({ head: { vars: [] }, results: { bindings } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/sparql`, queries, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** Unique fake CELEX numbers (year 2099 never collides with real acts). */
export function fakeCelexes(seed = Math.floor(Math.random() * 9000) + 1000) {
  return {
    act: `32099R${seed}`,
    amending: `32099R${String(seed + 1).slice(-4)}`,
    repealing: `32099R${String(seed + 2).slice(-4)}`,
    judgment: `62099CJ${seed}`,
    basedOn: `32099D${seed}`,
  };
}
