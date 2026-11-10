import { clampLimit, getJson, stripTags, warn } from './http.js';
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
      return (data.results ?? [])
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
    } catch (err) {
      warn('ecfr', err);
      return [];
    }
  },
};
