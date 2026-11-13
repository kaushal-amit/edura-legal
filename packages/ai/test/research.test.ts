import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ResearchPlanStep } from '@edura/shared';
import { courtlistener } from '@edura/sources';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import { caseNameBefore, extractCaseCitations } from '../src/citator/extract.js';
import { findReferencePassage } from '../src/citator/passages.js';
import { classifyTreatments, heuristicTreatment, CITATOR_TREATMENT_SCHEMA } from '../src/citator/treatment.js';
import { aggregateTreatments, courtRank } from '../src/citator/flag.js';
import { checkCitations, memoryTreatmentCache } from '../src/citator/check.js';
import { availableResearchSources, mockResearchPlan, normalizeResearchPlan } from '../src/research/plan.js';
import { conductResearch, resolveBudget, type ResearchSearcher } from '../src/research/run.js';
import type { CitationRegistry } from '../src/citations.js';
import { startFakeCourtListener, type FakeCourtListener } from '../../sources/test/fake-courtlistener.js';

class Recorder implements LLMProvider {
  readonly name = 'mock' as const;
  requests: ChatRequest[] = [];
  private inner = new MockProvider();
  async chat(req: ChatRequest): Promise<ChatResponse> { this.requests.push(req); return this.inner.chat(req); }
}
let llm: Recorder;
beforeEach(() => { llm = new Recorder(); setLLMForTesting(llm); setUsageSinkForTesting(async () => undefined); });
afterEach(() => { setLLMForTesting(null); setUsageSinkForTesting(null); });

const usage = { workspaceId: '', userId: null, feature: 'citator' };

describe('citation extraction (regex fallback)', () => {
  it('finds common US reporters with case names, pins and parentheticals', () => {
    const text = 'See Bell Atlantic Corp. v. Twombly, 550 U.S. 544, 570 (2007); Starr v. Baca, 652 F.3d 1202, 1216 (9th Cir. 2011). '
      + 'Compare Doe v. Acme Corp., 380 F. Supp. 3d 100 (S.D.N.Y. 2019), with People v. Smith, 44 Cal. 4th 937 (2008), and 127 S.Ct. 1955. '
      + 'The statute is 42 U.S.C. § 1983, and see id. at 5.';
    const hits = extractCaseCitations(text);
    expect(hits.map((h) => h.normalized)).toEqual(['550 U.S. 544', '652 F.3d 1202', '380 F. Supp. 3d 100', '44 Cal. 4th 937', '127 S. Ct. 1955']);
    expect(hits[0]).toMatchObject({ caseName: 'Bell Atlantic Corp. v. Twombly', pin: '570', year: '2007', text: '550 U.S. 544' });
    expect(hits[1]).toMatchObject({ caseName: 'Starr v. Baca', court: '9th Cir.', year: '2011' });
    expect(hits[2]!.caseName).toBe('Doe v. Acme Corp.');
    expect(hits[3]!.caseName).toBe('People v. Smith');
    for (const h of hits) expect(text.slice(h.start, h.end)).toBe(h.text);
  });
  it('reads "In re" names and ignores text without citations', () => {
    expect(caseNameBefore('As held in In re Marriage of Bonds, ', 'As held in In re Marriage of Bonds, '.length)).toBe('In re Marriage of Bonds');
    expect(extractCaseCitations('No cases here, only 12 apples and 3 pears.')).toEqual([]);
  });
});

describe('reference passages and treatment', () => {
  const ref = { caseName: 'Bell Atlantic Corp. v. Twombly', caseNameShort: 'Twombly', citations: ['550 U.S. 544', '127 S. Ct. 1955'] };
  it('cuts an exact passage around the reference, preferring sentences with a signal', () => {
    const text = 'Background facts are long. Courts have cited Twombly, 550 U.S. at 556, many times. We distinguish Twombly here because it was an antitrust case. The end.';
    const p = findReferencePassage(text, ref)!;
    expect(text.includes(p.passage)).toBe(true);
    expect(p.focus).toContain('We distinguish Twombly');
    expect(findReferencePassage('Nothing relevant at all.', ref)).toBeNull();
  });
  it('keyword fallback classifies the mention sentences', () => {
    expect(heuristicTreatment('Conley was abrogated by Twombly.').treatment).toBe('overruled');
    expect(heuristicTreatment('We distinguish Twombly on its facts.').treatment).toBe('distinguished');
    expect(heuristicTreatment('We follow Twombly.').treatment).toBe('followed');
    expect(heuristicTreatment('See Twombly, 550 U.S. at 570.').treatment).toBe('cited');
  });
  it('classifies with the standard tier, a JSON schema and a deterministic (mock) reply', async () => {
    const out = await classifyTreatments({
      cited: { caseName: 'Twombly', citation: '550 U.S. 544' },
      items: [{ index: 1, citingCaseName: 'Starr v. Baca', passage: 'We distinguish Twombly.', focus: 'We distinguish Twombly.' }],
      usage,
    });
    expect(out).toEqual([{ index: 1, treatment: 'distinguished', reason: expect.stringMatching(/^\(mock\) /) }]);
    const req = llm.requests[0]!;
    expect(req).toMatchObject({ task: 'citator', tier: 'standard' });
    expect(req.jsonSchema).toEqual(CITATOR_TREATMENT_SCHEMA);
    expect(String(req.messages[0]!.content)).toContain('<passage index="1"');
  });
  it('aggregates flags with court hierarchy', () => {
    expect(courtRank('scotus')).toBe(3);
    expect(courtRank('ca9')).toBe(2);
    expect(courtRank('nysd')).toBe(1);
    expect(aggregateTreatments('scotus', [{ treatment: 'overruled', courtId: 'scotus' }]).flag).toBe('red');
    expect(aggregateTreatments('scotus', [{ treatment: 'overruled', courtId: 'nysd' }]).flag).toBe('amber');
    expect(aggregateTreatments('ca9', [{ treatment: 'followed', courtId: 'ca9' }, { treatment: 'limited', courtId: 'nysd' }]).flag).toBe('amber');
    expect(aggregateTreatments('ca9', [{ treatment: 'followed', courtId: 'nysd' }, { treatment: 'cited' }]).flag).toBe('green');
    expect(aggregateTreatments('ca9', [{ treatment: 'cited' }]).flag).toBe('grey');
    expect(aggregateTreatments('ca9', []).flag).toBe('grey');
  });
});

describe('checkCitations against the fake CourtListener', () => {
  let fake: FakeCourtListener;
  beforeAll(async () => { fake = await startFakeCourtListener(); });
  afterAll(async () => { await fake.close(); });
  const BRIEF = 'Plaintiffs must plead plausibility. Bell Atlantic Corp. v. Twombly, 550 U.S. 544 (2007). The old rule of Conley v. Gibson, 355 U.S. 41 (1957), '
    + 'no longer applies. See also Twombly, 550 U.S. 544. Made-up authority: Nobody v. Nothing, 999 F.3d 1 (2d Cir. 2020).';

  it('resolves, gathers capped citing passages, classifies, caches and flags', async () => {
    const client = courtlistener.client({ baseUrl: fake.url, token: fake.token });
    const cache = memoryTreatmentCache();
    const events: string[] = [];
    const out = await checkCitations({ text: BRIEF, client, cache, citingCap: 25, model: 'mock', usage, emit: (e) => { events.push(e.type); } });
    expect(out.tokenConfigured).toBe(true);
    expect(out.notes).toEqual([]);
    const tw = out.results.find((r) => r.normalized === '550 U.S. 544')!;
    expect(tw).toMatchObject({ resolution: 'resolved', occurrences: 2, flag: 'amber', citingChecked: 3, citingTotal: 3 });
    expect(tw.case).toMatchObject({ caseName: 'Bell Atlantic Corp. v. Twombly', courtId: 'scotus', url: 'https://www.courtlistener.com/opinion/91145730/twombly/' });
    expect(tw.counts).toMatchObject({ followed: 1, distinguished: 1, cited: 1 });
    // Evidence: exact passages of the citing opinions, newest first, linked to CourtListener.
    expect(tw.evidence.map((e) => e.caseName)).toEqual(['Doe v. Acme Corp.', 'Starr v. Baca', 'Ashcroft v. Iqbal']);
    expect(tw.evidence[0]!.treatment).toBe('cited'); // the injected instruction in the citing text is ignored
    expect(tw.evidence[1]!.passage).toContain('we distinguish Twombly');
    expect(tw.evidence[2]!.url).toBe('https://www.courtlistener.com/opinion/91200001/iqbal/');
    const conley = out.results.find((r) => r.normalized === '355 U.S. 41')!;
    expect(conley.flag).toBe('red');
    expect(conley.flagReason).toMatch(/Overruled or abrogated/);
    const fakeCase = out.results.find((r) => r.normalized === '999 F.3d 1')!;
    expect(fakeCase).toMatchObject({ resolution: 'not_found', flag: 'grey' });
    expect(events).toContain('progress');
    expect(cache.rows.size).toBe(5);
    expect(llm.requests.filter((r) => r.task === 'citator')).toHaveLength(2);

    // Second run: treatments come from the cache, no opinion text is fetched and no model call is made.
    const before = fake.requests.length;
    llm.requests = [];
    const again = await checkCitations({ text: BRIEF, client, cache, model: 'mock', usage });
    expect(fake.requests.slice(before).some((r) => r.path.startsWith('/api/rest/v4/opinions/'))).toBe(false);
    expect(llm.requests).toHaveLength(0);
    expect(again.results.find((r) => r.normalized === '550 U.S. 544')!.evidence.every((e) => e.cached)).toBe(true);
  });

  it('caps the citing opinions per case', async () => {
    const client = courtlistener.client({ baseUrl: fake.url, token: fake.token });
    const out = await checkCitations({ text: 'Twombly, 550 U.S. 544.', client, cache: memoryTreatmentCache(), citingCap: 1, model: 'mock', usage });
    expect(out.results[0]).toMatchObject({ citingChecked: 1, citingTotal: 3 });
    expect(out.results[0]!.evidence[0]!.caseName).toBe('Doe v. Acme Corp.');
  });

  it('without a token: pattern extraction only, grey flags and the token note; no request is sent', async () => {
    const before = fake.requests.length;
    const out = await checkCitations({ text: BRIEF, client: courtlistener.client({ baseUrl: fake.url, token: '' }), cache: memoryTreatmentCache(), model: 'mock', usage });
    expect(fake.requests.length).toBe(before);
    expect(out.tokenConfigured).toBe(false);
    expect(out.notes[0]).toMatch(/Case law is not connected/);
    expect(out.results.map((r) => [r.normalized, r.resolver, r.resolution, r.flag])).toEqual([
      ['550 U.S. 544', 'regex', 'unresolved', 'grey'], ['355 U.S. 41', 'regex', 'unresolved', 'grey'], ['999 F.3d 1', 'regex', 'unresolved', 'grey'],
    ]);
    expect(out.results[0]!.caseName).toBe('Bell Atlantic Corp. v. Twombly');
  });

  it('on a 429 falls back to the pattern results with a rate-limit note', async () => {
    fake.rateLimited = true;
    try {
      const out = await checkCitations({ text: BRIEF, client: courtlistener.client({ baseUrl: fake.url, token: fake.token }), cache: memoryTreatmentCache(), model: 'mock', usage });
      expect(out.notes[0]).toMatch(/rate limit/);
      expect(out.results.every((r) => r.resolution === 'rate_limited' && r.flag === 'grey')).toBe(true);
    } finally {
      fake.rateLimited = false;
    }
  });
});

describe('research planning', () => {
  it('keeps only enabled and configured sources, with notes for the rest', () => {
    const out = availableResearchSources(
      { sources: ['courtlistener', 'ecfr', 'edgar'], projectIds: ['p1'] },
      { enabledSources: ['courtlistener', 'ecfr'] },
      (id) => id !== 'courtlistener',
    );
    expect(out.available).toEqual(['ecfr', 'vault']);
    expect(out.notes.join(' ')).toMatch(/is not connected in this workspace, so case-law/);
    expect(out.notes.join(' ')).toMatch(/SEC EDGAR is not enabled/);
  });
  it('normalises plans: unknown sources dropped, duplicates removed, budget enforced, ids kept', () => {
    const plan = normalizeResearchPlan([
      { id: 'q1', question: ' Rule? ', searches: [{ source: 'ecfr', query: 'a' }, { source: 'ecfr', query: 'A' }, { source: 'web', query: 'b' }, { source: 'vault', query: 'c' }] },
      { question: 'Second', searches: [{ source: 'vault', query: 'd' }, { source: 'ecfr', query: 'e' }] },
    ], ['ecfr', 'vault'], 3);
    expect(plan.map((s) => s.id)).toEqual(['q1', 'q2']);
    expect(plan.flatMap((s) => s.searches.map((x) => `${x.source}:${x.query}`))).toEqual(['ecfr:a', 'vault:c', 'vault:d']);
    expect(resolveBudget({ maxSearches: 500 })).toEqual({ maxSearches: 40, maxTokens: 120_000 });
  });
  it('mock plan covers the question per available source, plus Vault', () => {
    const p = mockResearchPlan('What notice is required to terminate a franchise agreement?', ['US'], ['ecfr', 'vault'], 12);
    expect(p.steps).toHaveLength(3);
    expect(p.steps[0]!.question).toMatch(/in US\?$/);
    expect(p.steps[2]!.searches[0]!.source).toBe('vault');
  });
});

describe('conductResearch', () => {
  const PASSAGES: Record<string, { title: string; text: string }[]> = {
    ecfr: [{ title: '16 CFR 436.5', text: 'A franchisor must disclose the conditions under which the franchise agreement may be terminated. The disclosure must be given fourteen days before signing.' }],
    vault: [],
  };
  const searcher = (calls: string[]): ResearchSearcher => async ({ source, query, registry }: { source: string; query: string; registry: CitationRegistry }) => {
    calls.push(`${source}:${query}`);
    return (PASSAGES[source] ?? []).map((p, i) => registry.addSnippet({ snippetId: `${source}-${i}-${query}`, sourceId: source, title: p.title, url: `https://example.test/${source}/${i}`, text: p.text }));
  };
  const plan = (): ResearchPlanStep[] => normalizeResearchPlan([
    { question: 'What must a franchisor disclose about termination?', searches: [{ source: 'ecfr', query: 'franchise termination disclosure' }] },
    { question: 'What do our franchise agreements say about notice?', searches: [{ source: 'vault', query: 'notice of termination' }] },
  ], ['ecfr', 'vault'], 12);

  it('runs the searches, follows up on empty steps, writes a cited and verified report, and streams progress', async () => {
    const calls: string[] = [];
    const events: string[] = [];
    const out = await conductResearch({
      workspaceId: '', question: 'Franchise termination notice requirements', jurisdictions: ['US'], title: 'Franchise termination',
      plan: plan(), available: ['ecfr', 'vault'], projectIds: ['p'], budget: resolveBudget({ maxSearches: 5 }),
      usage: { searches: 0, inputTokens: 0, outputTokens: 0 }, notes: ['CourtListener needs an API token: case-law searches were skipped.'],
      search: searcher(calls), emit: (e) => { events.push(e.type); },
    });
    expect(out.cancelled).toBe(false);
    // The empty Vault step got one follow-up with a broader query.
    expect(calls[0]).toBe('ecfr:franchise termination disclosure');
    expect(calls[1]).toBe('vault:notice of termination');
    expect(calls).toHaveLength(3);
    expect(out.plan[1]!.searches[1]).toMatchObject({ followUp: true, status: 'done' });
    expect(out.usage.searches).toBe(3);
    for (const h of ['## Summary', '## Analysis', '## Authorities', '## Open questions', '## Next steps']) expect(out.report).toContain(h);
    expect(out.report).toMatch(/^# Franchise termination/);
    expect(out.report).toContain('CourtListener needs an API token');
    expect(out.citations.length).toBeGreaterThan(0);
    expect(out.citations.every((c) => c.verification === 'verified')).toBe(true);
    expect(PASSAGES.ecfr![0]!.text).toContain(out.citations[0]!.quote);
    expect(events).toEqual(expect.arrayContaining(['research.step', 'research.plan', 'research.delta']));
    const reportReq = llm.requests.find((r) => r.task === 'research' && r.tier === 'deep')!;
    expect(String(reportReq.messages[0]!.content)).toContain('<source cite="c:1"');
    const followReq = llm.requests.find((r) => r.task === 'research' && r.tier === 'standard')!;
    expect(followReq.jsonSchema).toBeTruthy();
  });

  it('respects the search budget and stops when cancelled', async () => {
    const calls: string[] = [];
    const out = await conductResearch({
      workspaceId: '', question: 'q', jurisdictions: [], title: 't', plan: plan(), available: ['ecfr', 'vault'], projectIds: [],
      budget: resolveBudget({ maxSearches: 1 }), usage: { searches: 0, inputTokens: 0, outputTokens: 0 }, notes: [], search: searcher(calls),
    });
    expect(calls).toHaveLength(1);
    expect(out.plan[1]!.searches[0]).toMatchObject({ status: 'skipped', note: 'Search budget reached.' });

    const stopped = await conductResearch({
      workspaceId: '', question: 'q', jurisdictions: [], title: 't', plan: plan(), available: ['ecfr', 'vault'], projectIds: [],
      budget: resolveBudget({}), usage: { searches: 0, inputTokens: 0, outputTokens: 0 }, notes: [], search: searcher([]),
      isCancelled: async () => true,
    });
    expect(stopped).toMatchObject({ cancelled: true, report: '' });
  });
});
