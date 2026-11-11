import type { KnowledgeSourceId, SourceFilterValues } from '@edura/shared';
import type { KnowledgeSource, SearchOptions, SourceResult } from './types.js';

/**
 * Phase 7 — saved knowledge-source filters.
 * Sources with native filter parameters (EDGAR forms / dates, CourtListener court / dates) read `opts.filters`;
 * for every source the query is narrowed where the search syntax allows it (web `site:`), and results are
 * post-filtered on their date and URL so a filter is never silently ignored.
 */

const NATIVE: Partial<Record<KnowledgeSourceId, (keyof SourceFilterValues)[]>> = {
  edgar: ['forms', 'dateFrom', 'dateTo'],
  courtlistener: ['court', 'dateFrom', 'dateTo'],
};

function cleanDomain(d: string): string {
  return d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
}

/** The query sent to the source (web search gets `site:` operators for domain filters). */
export function filterQuery(sourceId: KnowledgeSourceId, query: string, filters?: SourceFilterValues): string {
  const domains = (filters?.domains ?? []).map(cleanDomain).filter(Boolean);
  if (sourceId === 'web' && domains.length) {
    const sites = domains.map((d) => `site:${d}`).join(' OR ');
    return `${query} (${sites})`;
  }
  return query;
}

function hostMatches(url: string, domains: string[]): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

/** Parse a result date (YYYY-MM-DD, YYYY, or anything Date understands) to YYYY-MM-DD, or null. */
function normDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
  if (m) return `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}`;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Drop results outside the date range or the allowed domains. Undated results are kept (cannot be judged). */
export function filterResults(results: SourceResult[], filters?: SourceFilterValues): SourceResult[] {
  if (!filters) return results;
  const domains = (filters.domains ?? []).map(cleanDomain).filter(Boolean);
  const forms = (filters.forms ?? []).map((f) => f.trim().toUpperCase()).filter(Boolean);
  return results.filter((r) => {
    if (domains.length && !hostMatches(r.url, domains)) return false;
    const date = normDate(r.date);
    if (date && filters.dateFrom && date < filters.dateFrom) return false;
    if (date && filters.dateTo && date > filters.dateTo) return false;
    const form = typeof r.metadata?.form === 'string' ? r.metadata.form.toUpperCase() : null;
    if (forms.length && form && !forms.includes(form)) return false;
    return true;
  });
}

/** Human-readable summary of a filter ("court: scotus; 2020-01-01 to 2024-12-31"). */
export function describeFilters(filters?: SourceFilterValues): string {
  if (!filters) return '';
  const parts: string[] = [];
  if (filters.court) parts.push(`court: ${filters.court}`);
  if (filters.forms?.length) parts.push(`forms: ${filters.forms.join(', ')}`);
  if (filters.domains?.length) parts.push(`domains: ${filters.domains.join(', ')}`);
  if (filters.dateFrom || filters.dateTo) parts.push(`dates: ${filters.dateFrom ?? 'any'} to ${filters.dateTo ?? 'today'}`);
  return parts.join('; ');
}

/** Search a source with a saved filter applied (native parameters + query narrowing + post-filter). */
export async function searchWithFilters(
  source: KnowledgeSource, query: string, filters: SourceFilterValues | undefined, opts: SearchOptions = {},
): Promise<SourceResult[]> {
  if (!filters || !Object.values(filters).some((v) => (Array.isArray(v) ? v.length : v))) return source.search(query, opts);
  const limit = opts.limit ?? 5;
  const native = NATIVE[source.id] ?? [];
  // Ask for a few more when post-filtering may drop results.
  const needsPost = Object.keys(filters).some((k) => !native.includes(k as keyof SourceFilterValues));
  const results = await source.search(filterQuery(source.id, query, filters), {
    ...opts, limit: needsPost ? Math.min(limit * 2, 10) : limit, filters,
  });
  return filterResults(results, filters).slice(0, limit);
}
