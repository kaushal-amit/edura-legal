import { bestPassage, clampLimit, getJson, getText, htmlToPlain, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

interface EftsHit {
  _id: string;
  _score?: number;
  _source: {
    ciks?: string[];
    display_names?: string[];
    form?: string;
    root_forms?: string[];
    file_date?: string;
    period_ending?: string;
    file_type?: string;
    file_description?: string | null;
    adsh?: string;
    items?: string[];
  };
}
interface EftsResponse { hits?: { hits?: EftsHit[] } }

const EFTS = 'https://efts.sec.gov/LATEST/search-index';

function userAgent(): string {
  return process.env.SEC_USER_AGENT?.trim() || 'EduraLegal research contact@example.com';
}

/** https://www.sec.gov/Archives/edgar/data/{cik}/{adsh without dashes}/{file} */
export function edgarDocUrl(hit: EftsHit): string | null {
  const [adshFromId, file] = hit._id.split(':');
  const adsh = hit._source.adsh ?? adshFromId;
  const cik = hit._source.ciks?.[0];
  if (!adsh || !cik || !file) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${adsh.replace(/-/g, '')}/${file}`;
}

function companyName(hit: EftsHit): string {
  const n = hit._source.display_names?.[0] ?? 'Unknown filer';
  return n.replace(/\s+\(CIK \d+\)\s*$/, '').replace(/\s{2,}/g, ' ').trim();
}

/** EFTS search URL with optional form-type and filing-date filters (Phase 7 saved filters). */
export function edgarSearchUrl(q: string, filters?: { forms?: string[]; dateFrom?: string; dateTo?: string }): string {
  let url = `${EFTS}?q=${encodeURIComponent(q)}`;
  if (filters?.forms?.length) url += `&forms=${encodeURIComponent(filters.forms.join(','))}`;
  if (filters?.dateFrom || filters?.dateTo) {
    url += `&dateRange=custom&startdt=${filters.dateFrom ?? '2001-01-01'}&enddt=${filters.dateTo ?? new Date().toISOString().slice(0, 10)}`;
  }
  return url;
}

export const edgar: KnowledgeSource = {
  id: 'edgar',
  name: 'SEC EDGAR',
  description: 'Full-text search of SEC filings (10-K, 10-Q, 8-K, exhibits such as material contracts) since 2001.',
  jurisdiction: 'US',
  configured: () => true,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 10);
    const headers = { 'User-Agent': userAgent(), Accept: 'application/json' };
    try {
      const q = query.trim();
      const data = await getJson<EftsResponse>(edgarSearchUrl(q, opts?.filters), { headers });
      const hits = (data.hits?.hits ?? []).slice(0, limit);
      // Fetch the top few documents for real passages; the rest get metadata-only text.
      const FETCH_N = Math.min(3, hits.length);
      const results = await Promise.all(hits.map(async (hit, i): Promise<SourceResult | null> => {
        const url = edgarDocUrl(hit);
        if (!url) return null;
        const s = hit._source;
        const form = s.form ?? s.root_forms?.[0] ?? 'Filing';
        const desc = s.file_description || s.file_type || '';
        const title = `${companyName(hit)} — ${form}${desc ? ` (${desc})` : ''}${s.file_date ? `, filed ${s.file_date}` : ''}`;
        let text = `${companyName(hit)} filed a ${form} on ${s.file_date ?? 'an unknown date'}${desc ? `; document: ${desc}` : ''}${s.items?.length ? `; items ${s.items.join(', ')}` : ''}.`;
        if (i < FETCH_N) {
          try {
            const raw = await getText(url, { headers: { 'User-Agent': userAgent() } });
            const plain = /<html|<body|<p[\s>]|<div/i.test(raw) ? htmlToPlain(raw) : raw;
            const passage = bestPassage(plain, query, 1500);
            if (passage) text = passage;
          } catch (err) { warn('edgar', err); }
        }
        return {
          title,
          url,
          text,
          citation: `SEC EDGAR, ${companyName(hit)}, Form ${form}, Accession No. ${s.adsh ?? hit._id.split(':')[0]}`,
          date: s.file_date,
          metadata: { cik: s.ciks?.[0], form, adsh: s.adsh, fileType: s.file_type, score: hit._score },
        };
      }));
      return results.filter((r): r is SourceResult => r !== null);
    } catch (err) {
      warn('edgar', err);
      return [];
    }
  },
};
