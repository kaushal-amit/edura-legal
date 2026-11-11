import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { courtlistener, getSource } from '../src/index.js';
import { CourtListenerClient, CourtListenerError, idFromRef } from '../src/courtlistener-client.js';
import { startFakeCourtListener, type FakeCourtListener } from './fake-courtlistener.js';

let fake: FakeCourtListener;
let client: CourtListenerClient;
beforeAll(async () => {
  fake = await startFakeCourtListener();
  client = courtlistener.client({ baseUrl: fake.url, token: fake.token });
});
afterAll(async () => { await fake.close(); });

describe('CourtListener client (fake server)', () => {
  it('parses ids from API references', () => {
    expect(idFromRef('https://www.courtlistener.com/api/rest/v4/opinions/123/')).toBe(123);
    expect(idFromRef(77)).toBe(77);
    expect(idFromRef('nope')).toBeNull();
  });

  it('is unconfigured without a token and never sends a request', async () => {
    const before = fake.requests.length;
    const anon = new CourtListenerClient({ baseUrl: fake.url, token: '' });
    expect(anon.configured).toBe(false);
    await expect(anon.citationLookup('550 U.S. 544')).rejects.toBeInstanceOf(CourtListenerError);
    expect(fake.requests.length).toBe(before);
  });

  it('looks up citations by POSTing the text with the token, mapping clusters and offsets', async () => {
    const text = 'See Bell Atlantic Corp. v. Twombly, 550 U.S. 544 (2007); and 999 F.3d 1 (made up).';
    const res = await client.citationLookup(text);
    const req = fake.requests.at(-1)!;
    expect(req).toMatchObject({ method: 'POST', path: '/api/rest/v4/citation-lookup/', auth: `Token ${fake.token}` });
    expect(new URLSearchParams(req.body).get('text')).toBe(text);
    expect(res).toHaveLength(2);
    const [tw, missing] = res;
    expect(tw!.status).toBe(200);
    expect(text.slice(tw!.start, tw!.end)).toBe('550 U.S. 544');
    expect(tw!.clusters[0]).toMatchObject({
      id: 91145730, caseName: 'Bell Atlantic Corp. v. Twombly', caseNameShort: 'Twombly', dateFiled: '2007-05-21',
      opinionIds: [91145730], docketId: 9001, url: 'https://www.courtlistener.com/opinion/91145730/twombly/',
    });
    expect(tw!.clusters[0]!.citations).toEqual(['550 U.S. 544', '127 S. Ct. 1955']);
    expect(missing).toMatchObject({ status: 404, clusters: [] });
  });

  it('splits text over 64,000 characters and maps offsets back', async () => {
    const pad = 'word '.repeat(14_000); // 70,000 characters
    const text = `${pad}Twombly, 550 U.S. 544.`;
    const before = fake.requests.length;
    const res = await client.citationLookup(text);
    expect(fake.requests.length - before).toBe(2);
    expect(res).toHaveLength(1);
    expect(text.slice(res[0]!.start, res[0]!.end)).toBe('550 U.S. 544');
  });

  it('reports a 429 as a CourtListenerError with the status', async () => {
    fake.rateLimited = true;
    try {
      await expect(client.citationLookup('550 U.S. 544')).rejects.toMatchObject({ status: 429 });
    } finally {
      fake.rateLimited = false;
    }
  });

  it('follows cursor pages of the opinions-cited graph on its own base URL, newest id first, capped', async () => {
    const before = fake.requests.length;
    const all = await client.citingOpinions(91145730);
    expect(all.edges.map((e) => e.citingOpinionId)).toEqual([91300003, 91300002, 91300001]);
    expect(all.total).toBe(3);
    // page size 2 → two requests, the second from the `next` link rewritten onto the fake's origin
    const reqs = fake.requests.slice(before);
    expect(reqs.map((r) => r.path)).toEqual([
      '/api/rest/v4/opinions-cited/?cited_opinion=91145730',
      '/api/rest/v4/opinions-cited/?cited_opinion=91145730&cursor=2',
    ]);
    const capped = await client.citingOpinions(91145730, { scanMax: 2 });
    expect(capped.edges).toHaveLength(2);
  });

  it('fetches opinion text (plain or HTML), cluster and court', async () => {
    const plain = await client.opinion(91300001);
    expect(plain).toMatchObject({ id: 91300001, clusterId: 91200001 });
    expect(plain.text).toContain('We follow Twombly');
    const html = await client.opinion(91300002);
    expect(html.text).toContain('we distinguish Twombly');
    expect(html.text).not.toContain('<p>');
    const info = await client.caseInfo(91200002);
    expect(info).toMatchObject({ caseName: 'Starr v. Baca', courtId: 'ca9', court: '9th Cir.', dateFiled: '2011-07-25' });
    const before = fake.requests.length;
    await client.docketCourt(9102); // cached
    expect(fake.requests.length).toBe(before);
  });

  it('keeps the search source on its documented behaviour, honouring COURTLISTENER_BASE_URL', async () => {
    const saved = { ...process.env };
    try {
      process.env.COURTLISTENER_TOKEN = fake.token;
      process.env.COURTLISTENER_BASE_URL = fake.url;
      const res = await getSource('courtlistener').search('plausibility', { limit: 3 });
      expect(res[0]).toMatchObject({ title: 'Ashcroft v. Iqbal', url: 'https://www.courtlistener.com/opinion/91200001/iqbal/' });
      expect(res[0]!.citation).toBe('Ashcroft v. Iqbal, 556 U.S. 662 (U.S. 2009)');
    } finally {
      process.env = saved;
    }
  });
});
