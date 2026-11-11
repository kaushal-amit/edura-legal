import { describe, expect, it } from 'vitest';
import type { KnowledgeSource, SourceResult } from '../src/types.js';
import { describeFilters, filterQuery, filterResults, searchWithFilters } from '../src/filters.js';
import { edgarSearchUrl } from '../src/edgar.js';
import { courtListenerSearchUrl } from '../src/courtlistener.js';

const r = (url: string, date?: string, form?: string): SourceResult => ({ title: url, url, text: 't', date, metadata: form ? { form } : {} });

describe('Phase 7 saved source filters', () => {
  it('builds native EDGAR and CourtListener parameters', () => {
    const e = edgarSearchUrl('merger', { forms: ['10-K', '8-K'], dateFrom: '2020-01-01', dateTo: '2021-12-31' });
    expect(e).toContain('forms=10-K%2C8-K');
    expect(e).toContain('startdt=2020-01-01&enddt=2021-12-31');
    const c = courtListenerSearchUrl('fair use', { court: 'scotus', dateFrom: '2010-02-03' });
    expect(c).toContain('court=scotus');
    expect(c).toContain('filed_after=02%2F03%2F2010');
  });

  it('narrows web queries to domains and post-filters by host and date', () => {
    expect(filterQuery('web', 'gdpr fines', { domains: ['https://www.edpb.europa.eu/news'] })).toBe('gdpr fines (site:edpb.europa.eu)');
    expect(filterQuery('edgar', 'x', { domains: ['a.com'] })).toBe('x');
    const out = filterResults([
      r('https://edpb.europa.eu/a', '2023-05-01'), r('https://sub.edpb.europa.eu/b', '2019-01-01'),
      r('https://other.org/c', '2023-05-01'), r('https://edpb.europa.eu/d'),
    ], { domains: ['edpb.europa.eu'], dateFrom: '2020-01-01' });
    expect(out.map((x) => x.url)).toEqual(['https://edpb.europa.eu/a', 'https://edpb.europa.eu/d']);
    expect(filterResults([r('https://sec.gov/x', '2022', '10-Q')], { forms: ['10-K'] })).toEqual([]);
  });

  it('passes filters to the source and trims to the limit', async () => {
    const seen: unknown[] = [];
    const src: KnowledgeSource = {
      id: 'web', name: 'Web', description: '', jurisdiction: 'Global', configured: () => true,
      async search(q, opts) { seen.push({ q, opts }); return [r('https://a.com/1', '2024-01-01'), r('https://b.com/2', '2024-01-01'), r('https://a.com/3', '2018-01-01')]; },
    };
    const out = await searchWithFilters(src, 'q', { domains: ['a.com'], dateFrom: '2020-01-01' }, { limit: 5 });
    expect(out.map((x) => x.url)).toEqual(['https://a.com/1']);
    expect((seen[0] as { q: string }).q).toBe('q (site:a.com)');
    // No filter: plain search.
    const plain = await searchWithFilters(src, 'q', undefined, { limit: 5 });
    expect(plain).toHaveLength(3);
    expect(describeFilters({ court: 'ca9', dateTo: '2020-01-01' })).toBe('court: ca9; dates: any to 2020-01-01');
  });
});
