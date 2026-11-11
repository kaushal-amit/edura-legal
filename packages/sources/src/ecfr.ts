import { selectPassages } from './eurlex.js';
import { clampLimit, getJson, getText, htmlToPlain, stripTags, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

interface EcfrHierarchy { title?: string | null; part?: string | null; subpart?: string | null; section?: string | null; appendix?: string | null }
interface EcfrResult {
  starts_on?: string;
  ends_on?: string | null;
  type?: string;
  hierarchy?: EcfrHierarchy;
  hierarchy_headings?: Record<string, string | null>;
  headings?: Record<string, string | null>;
  full_text_excerpt?: string;
  score?: number;
  removed?: boolean;
  reserved?: boolean;
}
interface EcfrResponse { results?: EcfrResult[] }

export function ecfrUrl(h: EcfrHierarchy | undefined): string {
  if (!h?.title) return 'https://www.ecfr.gov/';
  const base = `https://www.ecfr.gov/current/title-${h.title}`;
  if (h.section) return `${base}/section-${h.section}`;
  if (h.appendix && h.part) return `${base}/part-${h.part}/appendix-${encodeURIComponent(h.appendix)}`;
  if (h.part) return `${base}/part-${h.part}`;
  return base;
}

const API = 'https://www.ecfr.gov/api';
/** How many top section results get their full text fetched (one request each, cached). */
const FULL_TEXT_RESULTS = 2;

/** Latest issue date per CFR title (the versioner needs a date); refreshed hourly. */
let titleDates: { at: number; dates: Promise<Map<string, string>> } | null = null;
function latestIssueDates(): Promise<Map<string, string>> {
  if (!titleDates || Date.now() - titleDates.at > 3_600_000) {
    const dates = getJson<{ titles?: { number: number; latest_issue_date?: string }[] }>(`${API}/versioner/v1/titles.json`, { timeoutMs: 15_000 })
      .then((j) => new Map((j.titles ?? []).filter((t) => t.latest_issue_date).map((t) => [String(t.number), t.latest_issue_date!])));
    titleDates = { at: Date.now(), dates };
    dates.catch(() => { titleDates = null; });
  }
  return titleDates.dates;
}

/** Plain text of one CFR section (current version), cached. Node's fetch sends Accept-Encoding, which the API requires. */
const sectionCache = new Map<string, Promise<string | null>>();
export function ecfrSectionText(title: string, section: string): Promise<string | null> {
  const key = `${title}:${section}`;
  const hit = sectionCache.get(key);
  if (hit) return hit;
  const p = (async () => {
    try {
      const date = (await latestIssueDates()).get(title);
      if (!date) return null;
      const part = section.split('.')[0];
      const xml = await getText(`${API}/versioner/v1/full/${date}/title-${encodeURIComponent(title)}.xml?part=${encodeURIComponent(part!)}&section=${encodeURIComponent(section)}`, { timeoutMs: 20_000 });
      const text = htmlToPlain(xml).trim();
      return text.length > 40 ? text : null;
    } catch (err) {
      warn('ecfr', err);
      return null;
    }
  })();
  sectionCache.set(key, p);
  if (sectionCache.size > 60) sectionCache.delete(sectionCache.keys().next().value!);
  p.then((v) => { if (v === null) sectionCache.delete(key); }).catch(() => sectionCache.delete(key));
  return p;
}

export const ecfr: KnowledgeSource = {
  id: 'ecfr',
  name: 'eCFR',
  description: 'Electronic Code of Federal Regulations — current US federal regulations.',
  jurisdiction: 'US',
  configured: () => true,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 20);
    try {
      const url = `https://www.ecfr.gov/api/search/v1/results?query=${encodeURIComponent(query)}&per_page=${limit * 2}&page=1`;
      const data = await getJson<EcfrResponse>(url);
      const results = (data.results ?? [])
        .filter((r) => !r.removed && !r.reserved && !r.ends_on)
        .map((r): SourceResult => {
          const h = r.hierarchy ?? {};
          const sectionHead = stripTags(r.headings?.section ?? r.headings?.appendix ?? r.headings?.part ?? '');
          const cite = h.section ? `${h.title} CFR § ${h.section}` : h.part ? `${h.title} CFR Part ${h.part}` : `${h.title ?? '?'} CFR`;
          return {
            title: sectionHead ? `${cite} — ${sectionHead}` : cite,
            url: ecfrUrl(h),
            text: stripTags(r.full_text_excerpt ?? '') || sectionHead || cite,
            citation: cite,
            date: r.starts_on,
            metadata: { hierarchy: h, title: stripTags(r.headings?.title ?? ''), score: r.score },
          };
        })
        .filter((r, i, all) => all.findIndex((x) => x.url === r.url) === i)
        .slice(0, limit);
      // The search excerpt is a short fragment; quote the regulation itself for the top sections.
      await Promise.all(results.slice(0, FULL_TEXT_RESULTS).map(async (r) => {
        const h = (r.metadata?.hierarchy ?? {}) as EcfrHierarchy;
        if (!h.title || !h.section) return;
        const text = await ecfrSectionText(h.title, h.section);
        if (text) {
          r.text = selectPassages(text, query, 3500);
          r.metadata = { ...r.metadata, fullText: true };
        }
      }));
      return results;
    } catch (err) {
      warn('ecfr', err);
      return [];
    }
  },
};
