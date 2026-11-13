import { clampLimit, getJson, stripTags, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';
import { CourtListenerClient, courtListenerBaseUrl, courtListenerToken, type CourtListenerClientOptions } from './courtlistener-client.js';

export * from './courtlistener-client.js';

const BASE = 'https://www.courtlistener.com';

interface ClOpinion { snippet?: string; id?: number; type?: string }
interface ClResult {
  caseName?: string;
  caseNameFull?: string;
  court?: string;
  court_citation_string?: string;
  dateFiled?: string;
  docketNumber?: string;
  absolute_url?: string;
  citation?: string[];
  cluster_id?: number;
  snippet?: string;
  opinions?: ClOpinion[];
}
interface ClResponse { results?: ClResult[] }

// Phase 14 — P3: the workspace's own token when one is set (withCaseLawScope), else the server-wide one.
const token = (): string => courtListenerToken();

/** The case-law source, plus a factory for the citator's REST client (citation lookup and the citing graph). */
export interface CourtListenerSource extends KnowledgeSource {
  /** A REST client on COURTLISTENER_BASE_URL (default www.courtlistener.com) with COURTLISTENER_TOKEN, unless overridden. */
  client(opts?: CourtListenerClientOptions): CourtListenerClient;
}

/** v4 opinion search URL with optional court and filing-date filters (Phase 7 saved filters). */
export function courtListenerSearchUrl(query: string, filters?: { court?: string; dateFrom?: string; dateTo?: string }): string {
  let url = `${courtListenerBaseUrl()}/api/rest/v4/search/?type=o&order_by=score%20desc&q=${encodeURIComponent(query)}`;
  if (filters?.court?.trim()) url += `&court=${encodeURIComponent(filters.court.trim())}`;
  // CourtListener expects MM/DD/YYYY for filed_after / filed_before.
  const us = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
  if (filters?.dateFrom) url += `&filed_after=${encodeURIComponent(us(filters.dateFrom))}`;
  if (filters?.dateTo) url += `&filed_before=${encodeURIComponent(us(filters.dateTo))}`;
  return url;
}

export const courtlistener: CourtListenerSource = {
  id: 'courtlistener',
  name: 'CourtListener',
  description: 'US federal and state case law (opinions) from the Free Law Project.',
  jurisdiction: 'US',
  // The v4 search API rejects anonymous requests (verified Nov 2026), so a token is required.
  configured: () => token().length > 0,
  client: (opts) => new CourtListenerClient(opts),
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 20);
    if (!token()) return [];
    try {
      const url = courtListenerSearchUrl(query, opts?.filters);
      const data = await getJson<ClResponse>(url, { headers: { Authorization: `Token ${token()}` } });
      return (data.results ?? []).slice(0, limit).map((r): SourceResult => {
        const name = r.caseName || r.caseNameFull || 'Unnamed case';
        const cite = r.citation?.[0];
        const snippet = stripTags(r.opinions?.find((o) => o.snippet)?.snippet ?? r.snippet ?? '');
        const year = r.dateFiled?.slice(0, 4);
        const citation = `${name}${cite ? `, ${cite}` : ''} (${[r.court_citation_string, year].filter(Boolean).join(' ')})`;
        return {
          title: name,
          url: r.absolute_url ? BASE + r.absolute_url : `${BASE}/?q=${encodeURIComponent(name)}`,
          text: snippet || `${name}, ${r.court ?? 'court unknown'}, decided ${r.dateFiled ?? 'date unknown'}${r.docketNumber ? `, docket ${r.docketNumber}` : ''}.`,
          citation,
          date: r.dateFiled,
          metadata: { court: r.court, docketNumber: r.docketNumber, clusterId: r.cluster_id, citations: r.citation ?? [] },
        };
      });
    } catch (err) {
      warn('courtlistener', err);
      return [];
    }
  },
};
