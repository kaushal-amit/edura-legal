import type { KnowledgeSourceId } from '@edura/shared';
import { courtlistener } from './courtlistener.js';
import { ecfr } from './ecfr.js';
import { edgar } from './edgar.js';
import { eurlex } from './eurlex.js';
import { ukLegislation } from './ukLegislation.js';
import { web } from './web.js';
import type { KnowledgeSource } from './types.js';

export type { KnowledgeSource, SourceResult, SearchOptions } from './types.js';
export * from './courtlistener-client.js';
export * from './caselaw-p14.js'; // Phase 14 — P3
export { searchWithFilters, filterQuery, filterResults, describeFilters } from './filters.js';
export { edgarSearchUrl } from './edgar.js';
export { courtListenerSearchUrl } from './courtlistener.js';
export { edgar, eurlex, courtlistener, ecfr, ukLegislation, web };

const REGISTRY: Record<KnowledgeSourceId, KnowledgeSource> = {
  edgar,
  eurlex,
  courtlistener,
  ecfr,
  uk_legislation: ukLegislation,
  web,
};

export function listSources(): KnowledgeSource[] {
  return Object.values(REGISTRY);
}

export function getSource(id: KnowledgeSourceId): KnowledgeSource {
  const s = REGISTRY[id];
  if (!s) throw new Error(`Unknown knowledge source: ${id}`);
  return s;
}

// ───────────────────────── Reachability ─────────────────────────

/**
 * A cheap request per public source that tells whether the service is reachable from this deployment.
 * Some sites answer automated requests with an empty 202 bot challenge (legislation.gov.uk does today);
 * their searches then return nothing, so research shows the source as unavailable instead of failing quietly.
 * Sources that need a key (CourtListener, web search) report on their `configured()` state instead.
 */
const HEALTH_URLS: Partial<Record<KnowledgeSourceId, string>> = {
  eurlex: 'https://publications.europa.eu/webapi/rdf/sparql?query=ASK%20%7B%7D&format=application%2Fsparql-results%2Bjson',
  ecfr: 'https://www.ecfr.gov/api/versioner/v1/titles.json',
  edgar: 'https://efts.sec.gov/LATEST/search-index?q=%22annual%20report%22&forms=10-K',
  uk_legislation: 'https://www.legislation.gov.uk/all/data.feed?text=contract&results-count=1',
};

export interface SourceHealth { ok: boolean; message: string | null; checkedAt: string }
const HEALTH_TTL_MS = 10 * 60 * 1000;
const healthCache = new Map<KnowledgeSourceId, { at: number; value: Promise<SourceHealth> }>();

/** Whether a public source is reachable right now (cached for 10 minutes; never throws). */
export function sourceHealth(id: KnowledgeSourceId): Promise<SourceHealth> {
  const url = HEALTH_URLS[id];
  // Phase 8 — S: tests simulate an outage with SOURCES_HEALTH_CHECK=fail:<id>,<id> (no network involved).
  const forced = /^fail:(.*)$/.exec(process.env.SOURCES_HEALTH_CHECK ?? '');
  if (forced) {
    const down = forced[1]!.split(',').map((s) => s.trim());
    return Promise.resolve(down.includes(id)
      ? { ok: false, message: 'The service is refusing automated requests from this server (bot protection). Searches return nothing until it allows access.', checkedAt: new Date().toISOString() }
      : { ok: true, message: null, checkedAt: new Date().toISOString() });
  }
  // Tests (and air-gapped deployments) turn the live probe off.
  if (process.env.SOURCES_HEALTH_CHECK === 'off') return Promise.resolve({ ok: true, message: null, checkedAt: new Date().toISOString() });
  if (!url) return Promise.resolve({ ok: true, message: null, checkedAt: new Date().toISOString() });
  const hit = healthCache.get(id);
  if (hit && Date.now() - hit.at < HEALTH_TTL_MS) return hit.value;
  const value = (async (): Promise<SourceHealth> => {
    const checkedAt = new Date().toISOString();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    try {
      const res = await fetch(url, { signal: ac.signal, headers: { 'User-Agent': 'EduraLegal/0.6 (legal research)', Accept: '*/*' } });
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 202) return { ok: false, message: 'The service is refusing automated requests from this server (bot protection). Searches return nothing until it allows access.', checkedAt };
      if (!res.ok) return { ok: false, message: `The service answered HTTP ${res.status}.`, checkedAt };
      return { ok: true, message: null, checkedAt };
    } catch (err) {
      return { ok: false, message: ac.signal.aborted ? 'The service did not answer within 8 seconds.' : `Could not reach the service (${err instanceof Error ? err.message : String(err)}).`, checkedAt };
    } finally {
      clearTimeout(timer);
    }
  })();
  healthCache.set(id, { at: Date.now(), value });
  return value;
}
