import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSource, listSources } from '../src/index.js';
import { edgarDocUrl } from '../src/edgar.js';
import { eurlexContainsExpr, eurlexIdentifiers, eurlexPassages } from '../src/eurlex.js';
import { ecfrUrl } from '../src/ecfr.js';
import { parseUkAtom } from '../src/ukLegislation.js';
import { bestPassage } from '../src/http.js';

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;
function mockFetch(handler: Handler) {
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const savedEnv = { ...process.env };
beforeEach(() => { process.env = { ...savedEnv }; });
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...savedEnv }; });

describe('registry', () => {
  it('exposes all six sources', () => {
    expect(listSources().map((s) => s.id).sort()).toEqual(['courtlistener', 'ecfr', 'edgar', 'eurlex', 'uk_legislation', 'web']);
    expect(getSource('uk_legislation').jurisdiction).toBe('UK');
  });
});

describe('edgar', () => {
  it('builds archive URLs and fetches passages with the SEC user agent', async () => {
    process.env.SEC_USER_AGENT = 'Test Agent test@example.com';
    const f = mockFetch((url) => {
      if (url.startsWith('https://efts.sec.gov/')) {
        return json({ hits: { hits: [{ _id: '0000006292-08-000054:ex10-2.htm', _score: 5, _source: { ciks: ['0000006292'], display_names: ['ANALYSTS INTERNATIONAL CORP  (CIK 0000006292)'], form: '8-K', file_date: '2008-08-12', file_description: 'CHANGE OF CONTROL AGREEMENT', adsh: '0000006292-08-000054' } }] } });
      }
      return new Response('<html><body><p>Preamble.</p><p>A Change of Control means the acquisition of 50% of voting stock.</p></body></html>');
    });
    const res = await getSource('edgar').search('change of control', { limit: 2 });
    expect(res).toHaveLength(1);
    expect(res[0].url).toBe('https://www.sec.gov/Archives/edgar/data/6292/000000629208000054/ex10-2.htm');
    expect(res[0].title).toContain('ANALYSTS INTERNATIONAL CORP — 8-K');
    expect(res[0].text).toContain('Change of Control means');
    const headers = f.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('Test Agent test@example.com');
  });
  it('returns [] on failure', async () => {
    mockFetch(() => new Response('nope', { status: 500 }));
    expect(await getSource('edgar').search('x')).toEqual([]);
  });
  it('edgarDocUrl handles missing data', () => {
    expect(edgarDocUrl({ _id: 'abc', _source: {} })).toBeNull();
  });
});

describe('eurlex', () => {
  it('builds a bif:contains expression and maps CELEX links', async () => {
    expect(eurlexContainsExpr('What is "personal data" processing?')).toBe("'personal' AND 'data' AND 'processing'");
    expect(eurlexContainsExpr('a ?')).toBeNull();
    const f = mockFetch(() => json({ results: { bindings: [
      { celex: { type: 'literal', value: '32016R0679' }, title: { type: 'literal', value: 'Regulation (EU) 2016/679#GDPR' }, date: { type: 'literal', value: '2016-04-27' } },
      { celex: { type: 'literal', value: '32016R0679' }, title: { type: 'literal', value: 'dup' } },
      { celex: { type: 'literal', value: '62024CJ0798_RES' }, title: { type: 'literal', value: 'summary' } },
    ] } }));
    const res = await getSource('eurlex').search('personal data processing');
    expect(res).toHaveLength(1);
    expect(res[0].url).toBe('https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32016R0679');
    expect(res[0].title).toBe('Regulation (EU) 2016/679 — GDPR');
    expect(res[0].text).toContain('Regulation');
    expect(String(f.mock.calls[0][0])).toContain('publications.europa.eu/webapi/rdf/sparql');
  });
});

describe('eurlex identifiers and passages', () => {
  it('turns acts and cases named in a query into CELEX numbers', () => {
    expect(eurlexIdentifiers('Regulation (EU) 2016/679 Chapter V transfers')).toEqual(['32016R0679']);
    expect(eurlexIdentifiers('Implementing Decision (EU) 2021/914 standard contractual clauses')).toEqual(['32021D0914']);
    expect(eurlexIdentifiers('Directive 95/46/EC and Regulation (EC) No 45/2001')).toEqual(['31995L0046', '32001R0045']);
    expect(eurlexIdentifiers('Schrems II, C-311/18, and the GDPR')).toEqual(['32016R0679', '62018CJ0311']);
    expect(eurlexIdentifiers('cross-border data transfers')).toEqual([]);
  });

  it('drops generic legal words so title searches can match', () => {
    expect(eurlexContainsExpr('Regulation (EU) 2016/679 Chapter V transfers third countries Article 44', 3)).toBe("'transfers' AND 'third' AND 'countries'");
  });

  it('keeps the paragraphs that match the question, in document order', () => {
    const text = [
      'Whereas the protection of natural persons is a fundamental right.',
      'Article 44 General principle for transfers. Any transfer of personal data to a third country shall take place only if the conditions are met.',
      'Article 5 Principles relating to processing of personal data, lawfulness and fairness of processing.',
      'Article 46 Transfers subject to appropriate safeguards. A controller may transfer personal data to a third country only if appropriate safeguards are provided.',
    ].join('\n\n');
    const out = eurlexPassages(text, 'appropriate safeguards for transfers to a third country', 400);
    expect(out).toContain('Article 46');
    expect(out.indexOf('Article 44')).toBeLessThan(out.indexOf('Article 46'));
    expect(out).not.toContain('fundamental right');
  });
});

describe('courtlistener', () => {
  it('is unconfigured without a token and returns []', async () => {
    delete process.env.COURTLISTENER_TOKEN;
    const f = mockFetch(() => json({}));
    expect(getSource('courtlistener').configured()).toBe(false);
    expect(await getSource('courtlistener').search('x')).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });
  it('maps v4 opinion results with the token header', async () => {
    process.env.COURTLISTENER_TOKEN = 'tok';
    const f = mockFetch(() => json({ results: [{ caseName: 'Smith v. Jones', court: 'Supreme Court of California', court_citation_string: 'Cal.', dateFiled: '2008-08-07', absolute_url: '/opinion/1/smith-v-jones/', citation: ['44 Cal. 4th 937'], opinions: [{ snippet: 'noncompetition <mark>agreements</mark> are void' }] }] }));
    const res = await getSource('courtlistener').search('noncompete');
    expect(res[0]).toMatchObject({ title: 'Smith v. Jones', url: 'https://www.courtlistener.com/opinion/1/smith-v-jones/', text: 'noncompetition agreements are void' });
    expect(res[0].citation).toBe('Smith v. Jones, 44 Cal. 4th 937 (Cal. 2008)');
    expect((f.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Token tok');
  });
});

describe('ecfr', () => {
  it('maps results, strips highlight markup and dedupes', async () => {
    const r = { type: 'Section', hierarchy: { title: '17', part: '240', section: '240.13d-3' }, headings: { section: 'Determination of <strong>beneficial</strong> owner.' }, full_text_excerpt: 'a <strong>beneficial</strong> owner of a security', starts_on: '2020-01-01' };
    mockFetch(() => json({ results: [r, r, { ...r, ends_on: '2019-01-01' }] }));
    const res = await getSource('ecfr').search('beneficial owner');
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ url: 'https://www.ecfr.gov/current/title-17/section-240.13d-3', citation: '17 CFR § 240.13d-3', text: 'a beneficial owner of a security' });
    expect(ecfrUrl({ title: '12', part: '1026' })).toBe('https://www.ecfr.gov/current/title-12/part-1026');
  });
});

describe('uk_legislation', () => {
  const atom = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:ukm="http://www.legislation.gov.uk/namespaces/metadata">
  <entry>
    <id>http://www.legislation.gov.uk/id/ukpga/2018/12</id>
    <title>Data Protection Act 2018</title>
    <link rel="self" href="http://www.legislation.gov.uk/ukpga/2018/12"/>
    <updated>2024-01-01T00:00:00Z</updated>
    <published>2018-05-23T00:00:00Z</published>
    <ukm:DocumentMainType Value="UnitedKingdomPublicGeneralAct"/>
    <ukm:Year Value="2018"/><ukm:Number Value="12"/>
    <summary>An Act to make provision for the regulation of the processing of information relating to individuals.</summary>
  </entry>
</feed>`;
  it('parses Atom entries', () => {
    const [r] = parseUkAtom(atom, 5);
    expect(r).toMatchObject({ title: 'Data Protection Act 2018', url: 'https://www.legislation.gov.uk/ukpga/2018/12', citation: 'Data Protection Act 2018, 2018 c. 12', date: '2018-05-23' });
    expect(r.text).toContain('processing of information');
  });
  it('treats a 202 WAF challenge as empty', async () => {
    mockFetch(() => new Response('', { status: 202 }));
    expect(await getSource('uk_legislation').search('data protection')).toEqual([]);
  });
});

describe('web', () => {
  it('is unconfigured without a key', async () => {
    delete process.env.WEB_SEARCH_API_KEY;
    expect(getSource('web').configured()).toBe(false);
    expect(await getSource('web').search('x')).toEqual([]);
  });
  it('uses Brave when configured', async () => {
    process.env.WEB_SEARCH_API_KEY = 'k';
    process.env.WEB_SEARCH_PROVIDER = 'brave';
    const f = mockFetch(() => json({ web: { results: [{ title: 'A <b>b</b>', url: 'https://a.example', description: 'desc' }] } }));
    const res = await getSource('web').search('q');
    expect(res[0]).toMatchObject({ title: 'A b', url: 'https://a.example', text: 'desc' });
    expect((f.mock.calls[0][1]?.headers as Record<string, string>)['X-Subscription-Token']).toBe('k');
  });
  it('uses Tavily when configured', async () => {
    process.env.WEB_SEARCH_API_KEY = 'tvly-x';
    process.env.WEB_SEARCH_PROVIDER = 'tavily';
    mockFetch(() => json({ results: [{ title: 'T', url: 'https://t.example', content: 'body' }] }));
    expect((await getSource('web').search('q'))[0]).toMatchObject({ title: 'T', text: 'body' });
  });
});

describe('bestPassage', () => {
  it('centres on the matching region', () => {
    const text = 'filler '.repeat(500) + 'the indemnification cap is ten million dollars ' + 'filler '.repeat(500);
    expect(bestPassage(text, 'indemnification cap', 300)).toContain('indemnification cap');
  });
});
