import { XMLParser } from 'fast-xml-parser';
import { clampLimit, getText, stripTags, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, textNodeName: '#text' });

type XmlNode = Record<string, unknown>;
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function text(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (typeof v === 'object' && '#text' in (v as XmlNode)) return String((v as XmlNode)['#text']);
  return '';
}
function attr(v: unknown, name: string): string | undefined {
  if (v && typeof v === 'object') {
    const a = (v as XmlNode)['@' + name];
    return a == null ? undefined : String(a);
  }
  return undefined;
}

/** Parse a legislation.gov.uk Atom search feed into SourceResults. */
export function parseUkAtom(xml: string, limit: number): SourceResult[] {
  const doc = parser.parse(xml) as XmlNode;
  const feed = (doc.feed ?? {}) as XmlNode;
  return arr(feed.entry as XmlNode | XmlNode[]).slice(0, limit).map((e): SourceResult => {
    const title = stripTags(text(e.title)) || 'Untitled legislation';
    const links = arr(e.link as XmlNode | XmlNode[]);
    const self = links.find((l) => attr(l, 'rel') === 'self') ?? links.find((l) => !attr(l, 'rel') || attr(l, 'rel') === 'alternate') ?? links[0];
    const id = text(e.id);
    let url = attr(self, 'href') ?? id.replace('/id/', '/');
    url = url.replace(/^http:\/\//, 'https://').replace(/\/data\.(feed|xml)$/, '');
    const year = attr(e.Year, 'Value');
    const number = attr(e.Number, 'Value');
    const docType = attr(e.DocumentMainType, 'Value');
    const summary = stripTags(text(e.summary) || text(e.content));
    const date = text(e.published) || text(e.updated) || undefined;
    return {
      title,
      url,
      text: summary || `${title}${docType ? ` (${docType.replace(/([a-z])([A-Z])/g, '$1 $2')})` : ''}${year ? `, ${year}` : ''}${number ? ` No. ${number}` : ''}.`,
      citation: [title, year && number ? `${year} c. ${number}` : null].filter(Boolean).join(', '),
      date: date?.slice(0, 10),
      metadata: { id, year, number, documentType: docType },
    };
  });
}

export const ukLegislation: KnowledgeSource = {
  id: 'uk_legislation',
  name: 'legislation.gov.uk',
  description: 'UK primary and secondary legislation (Acts, Statutory Instruments) from The National Archives.',
  jurisdiction: 'UK',
  configured: () => true,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 20);
    try {
      const url = `https://www.legislation.gov.uk/all/data.feed?text=${encodeURIComponent(query)}&results-count=${limit}`;
      const xml = await getText(url, { headers: { Accept: 'application/atom+xml', 'User-Agent': 'EduraLegal/0.1 (legal research)' } });
      if (!xml.trim().startsWith('<')) return [];
      return parseUkAtom(xml, limit);
    } catch (err) {
      warn('uk_legislation', err);
      return [];
    }
  },
};
