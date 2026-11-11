import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { Citation } from '@edura/shared';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import { detectChronologyDate, normalizeChronologyDate, sameChronologyPeriod } from '../src/chronology/dates.js';
import {
  chronologyWindows, chunkForSpan, descriptionSimilarity, detectOrganizations, detectPeople, normalizeEntityName, validateChronologyQuote,
} from '../src/chronology/text.js';
import { chronologyInconsistencyHints, inconsistencyKey, isDuplicateChronologyFact, mergeChronologyDuplicates } from '../src/chronology/merge.js';
import { extractChronologyFacts, mockChronologyFacts, validateChronologyFacts } from '../src/chronology/extract.js';
import { clusterChronologyEntities, detectChronologyInconsistencies, resolveChronologyEntities, suggestChronologyIssues } from '../src/chronology/analyze.js';
import { generateChronologyDraft } from '../src/chronology/drafts.js';
import { buildChronologyCsv, buildChronologyDocx, csvField } from '../src/chronology/export.js';
import { CHRONOLOGY_ENTITIES_SCHEMA, CHRONOLOGY_EXTRACT_SCHEMA, CHRONOLOGY_INCONSISTENCY_SCHEMA, CHRONOLOGY_ISSUES_SCHEMA } from '../src/chronology/prompts.js';

/** Records requests and answers with the mock. */
class Recorder implements LLMProvider {
  readonly name = 'mock' as const;
  requests: ChatRequest[] = [];
  private inner = new MockProvider();
  async chat(req: ChatRequest): Promise<ChatResponse> { this.requests.push(req); return this.inner.chat(req); }
}

let llm: Recorder;
beforeEach(() => {
  llm = new Recorder();
  setLLMForTesting(llm);
  setUsageSinkForTesting(async () => undefined);
});
afterEach(() => {
  setLLMForTesting(null);
  setUsageSinkForTesting(null);
});

const RECORD = `WITNESS STATEMENT OF PRIYA PATEL

1. I am the Chief Financial Officer of Contoso Legal LLP. I make this statement about our dispute with Northwind Analytics Inc.
2. On 3 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.
3. On 15 February 2024 Daniel Okafor of Northwind Analytics Inc. sent the first invoice for USD 120,000.
4. Contoso Legal LLP paid the first invoice on 1 March 2024.
5. In April 2024 the service suffered three outages, which Ms Patel reported to Daniel Okafor by email.
6. On 20 May 2024 Daniel Okafor confirmed by email that the outages had been fixed.
7. Northwind Analytics Inc. sent a notice of termination on 30 September 2024, citing non-payment of the second invoice.
`;

describe('date normalisation', () => {
  it('normalises ISO dates of day, month and year precision', () => {
    expect(normalizeChronologyDate('2024-03-12')).toMatchObject({ iso: '2024-03-12', precision: 'day' });
    expect(normalizeChronologyDate('2024-03')).toMatchObject({ iso: '2024-03', precision: 'month' });
    expect(normalizeChronologyDate('2024')).toMatchObject({ iso: '2024', precision: 'year' });
    expect(normalizeChronologyDate('2024-03-12')!.dateStart!.toISOString()).toBe('2024-03-12T00:00:00.000Z');
    expect(normalizeChronologyDate('2024-03')!.dateStart!.toISOString()).toBe('2024-03-01T00:00:00.000Z');
  });

  it('lets a coarser stated precision win and rejects invalid dates', () => {
    expect(normalizeChronologyDate('2024-03-01', 'month')).toMatchObject({ iso: '2024-03', precision: 'month' });
    expect(normalizeChronologyDate('2024-03-01', 'year')).toMatchObject({ iso: '2024', precision: 'year' });
    // A finer stated precision than the text supports does not invent a day.
    expect(normalizeChronologyDate('2024-03', 'day')).toMatchObject({ iso: '2024-03', precision: 'month' });
    for (const bad of ['2024-02-30', '2024-13', '0024', 'March 2024', '', null, '12/03/2024']) {
      expect(normalizeChronologyDate(bad as string | null)).toEqual({ dateStart: null, precision: 'unknown', iso: null });
    }
    expect(normalizeChronologyDate('2024-02-29').iso).toBe('2024-02-29');
    expect(normalizeChronologyDate('2023-02-29').iso).toBeNull();
  });

  it('detects dates written out in text', () => {
    expect(detectChronologyDate('On 3 January 2024 the parties signed.')).toMatchObject({ iso: '2024-01-03', precision: 'day', text: '3 January 2024' });
    expect(detectChronologyDate('It was paid on March 1, 2024.')).toMatchObject({ iso: '2024-03-01', precision: 'day' });
    expect(detectChronologyDate('Filed 2024-05-20 at noon')).toMatchObject({ iso: '2024-05-20', precision: 'day' });
    expect(detectChronologyDate('In April 2024 the service failed.')).toMatchObject({ iso: '2024-04', precision: 'month' });
    expect(detectChronologyDate('Sometime in 2022 they met.')).toMatchObject({ iso: '2022', precision: 'year' });
    expect(detectChronologyDate('The 21st of May, 2023 was a Sunday.')).toMatchObject({ iso: '2023-05-21' });
    expect(detectChronologyDate('Clause 12 applies to 2,000 units.')).toBeNull();
    expect(detectChronologyDate('on 03/04/2024')).toBeNull();
  });

  it('compares periods at the coarser precision', () => {
    expect(sameChronologyPeriod({ iso: '2024-03-12' }, { iso: '2024-03' })).toBe(true);
    expect(sameChronologyPeriod({ iso: '2024-03-12' }, { iso: '2024-04' })).toBe(false);
    expect(sameChronologyPeriod({ iso: null }, { iso: '2024' })).toBe(false);
  });
});

describe('quote validation', () => {
  it('returns the verbatim span of the full text, tolerating whitespace and quote marks', () => {
    const text = 'Intro.\n\nOn 3 January 2024 the parties signed  the "Agreement".\nEnd.';
    const exact = validateChronologyQuote(text, 'On 3 January 2024 the parties signed  the "Agreement".');
    expect(exact).toEqual({ quote: 'On 3 January 2024 the parties signed  the "Agreement".', start: 8, end: 62 });
    const loose = validateChronologyQuote(text, 'On 3 January 2024 the parties signed the “Agreement”.');
    expect(loose!.quote).toBe(text.slice(loose!.start, loose!.end));
    expect(text.indexOf(loose!.quote)).toBe(8);
    // Surrounding quote marks the model added are removed.
    expect(validateChronologyQuote(text, '"the parties signed  the"')!.quote).toBe('the parties signed  the');
  });

  it('rejects paraphrases and very short quotes', () => {
    expect(validateChronologyQuote(RECORD, 'Contoso paid the invoice in March')).toBeNull();
    expect(validateChronologyQuote(RECORD, 'paid')).toBeNull();
  });

  it('maps window-relative matches to full-text offsets', () => {
    const windows = chronologyWindows(RECORD.repeat(40), 4000, 300);
    expect(windows.length).toBeGreaterThan(2);
    const w = windows[1]!;
    const q = validateChronologyQuote(RECORD.repeat(40), 'Contoso Legal LLP paid the first invoice on 1 March 2024.', w)!;
    expect(q.start).toBeGreaterThanOrEqual(w.start);
    expect(RECORD.repeat(40).slice(q.start, q.end)).toBe('Contoso Legal LLP paid the first invoice on 1 March 2024.');
  });

  it('windows cover the whole text with overlap', () => {
    const text = 'Sentence one is here. '.repeat(5000);
    const ws = chronologyWindows(text, 10_000, 500);
    expect(ws[0]!.start).toBe(0);
    for (let i = 1; i < ws.length; i++) expect(ws[i]!.start).toBeLessThan(ws[i - 1]!.start + ws[i - 1]!.text.length);
    const last = ws[ws.length - 1]!;
    expect(last.start + last.text.length).toBe(text.length);
    expect(chronologyWindows('short')).toEqual([{ start: 0, text: 'short' }]);
    expect(chronologyWindows('   ')).toEqual([]);
  });

  it('finds the tightest chunk containing a span', () => {
    const chunks = [
      { id: 'a', charStart: 0, charEnd: 100, page: 1 },
      { id: 'b', charStart: 80, charEnd: 200, page: 2 },
      { id: 'c', charStart: 90, charEnd: 120, page: 2 },
    ];
    expect(chunkForSpan(chunks, 10, 50)!.id).toBe('a');
    expect(chunkForSpan(chunks, 95, 110)!.id).toBe('c');
    expect(chunkForSpan(chunks, 150, 250)!.id).toBe('b');
    expect(chunkForSpan([], 0, 1)).toBeNull();
  });
});

describe('names', () => {
  it('detects people and organisations', () => {
    const orgs = detectOrganizations(RECORD);
    expect(orgs).toEqual(expect.arrayContaining(['Contoso Legal LLP', 'Northwind Analytics Inc.']));
    const people = detectPeople(RECORD, orgs);
    expect(people).toEqual(expect.arrayContaining(['Daniel Okafor', 'Ms Patel']));
    expect(people.some((p) => /March|January|Master|Chief/.test(p))).toBe(false);
    expect(detectPeople('Priya Patel wrote. Later Ms Patel called.')).toEqual(['Priya Patel']);
    // "Ms Patel" is the same person as Priya Patel and is not listed again.
    expect(people.filter((p) => p.includes('Patel'))).toHaveLength(1);
  });

  it('normalises names for matching', () => {
    expect(normalizeEntityName('Northwind Analytics, Inc.')).toBe('northwind analytics');
    expect(normalizeEntityName('Ms. Priya Patel')).toBe('priya patel');
  });

  it('clusters name variants deterministically', () => {
    const clusters = clusterChronologyEntities([
      { name: 'Patel', kind: 'person', sample: '' },
      { name: 'Priya Patel', kind: 'person', sample: '' },
      { name: 'Northwind', kind: 'organization', sample: '' },
      { name: 'Northwind Analytics Inc.', kind: 'organization', sample: '' },
      { name: 'Daniel Okafor', kind: 'person', sample: '' },
      { name: 'D. Okafor', kind: 'person', sample: '' },
    ], [{ name: 'Daniel Okafor', kind: 'person', aliases: [] }]);
    const patel = clusters.find((c) => c.name === 'Priya Patel')!;
    expect(patel.names).toEqual([1, 2]);
    expect(clusters.find((c) => c.name === 'Northwind Analytics Inc.')!.names).toEqual([3, 4]);
    expect(clusters.find((c) => c.existing === 1)!.names).toContain(5);
    // Every name is in exactly one cluster.
    expect(clusters.flatMap((c) => c.names).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('does not join a surname shared by two different people', () => {
    const clusters = clusterChronologyEntities([
      { name: 'Priya Patel', kind: 'person', sample: '' },
      { name: 'Raj Patel', kind: 'person', sample: '' },
      { name: 'Patel', kind: 'person', sample: '' },
    ]);
    expect(clusters).toHaveLength(3);
  });
});

describe('duplicate merging', () => {
  const base = { iso: '2024-03-01', people: ['Priya Patel'], organizations: ['Contoso Legal LLP'], quotes: ['q1'] };
  it('merges facts with the same date, same entities and overlapping descriptions', () => {
    const a = { ...base, description: 'Contoso paid the first invoice of Northwind.' };
    const b = { ...base, description: 'Contoso paid the first Northwind invoice in full.', quotes: ['q2'] };
    expect(isDuplicateChronologyFact(a, b)).toBe(true);
    expect(isDuplicateChronologyFact(a, { ...b, iso: '2024-03-02' })).toBe(false);
    expect(isDuplicateChronologyFact(a, { ...b, people: ['Daniel Okafor'] })).toBe(false);
    expect(isDuplicateChronologyFact(a, { ...b, description: 'Northwind suspended the service.' })).toBe(false);
    // Contradictory accounts are not merged (they are flagged as inconsistencies instead).
    expect(isDuplicateChronologyFact(a, { ...b, description: 'Contoso did not pay the first invoice of Northwind.' })).toBe(false);
  });

  it('merges facts resting on the same quote (window overlaps)', () => {
    const a = { ...base, iso: null, description: 'The service was suspended.' };
    const b = { ...base, iso: null, description: 'Service suspended by the supplier.', quotes: ['q1'] };
    expect(isDuplicateChronologyFact(a, b)).toBe(true);
  });

  it('keeps the first fact and unions what the merge function combines', () => {
    const facts = [
      { ...base, description: 'Contoso paid the first invoice.', quotes: ['A'], id: 1 },
      { ...base, description: 'Northwind sent a notice.', iso: '2024-09-30', quotes: ['B'], id: 2 },
      { ...base, description: 'Contoso paid the first invoice in full.', quotes: ['C'], id: 3 },
    ];
    const out = mergeChronologyDuplicates(facts, (k, d) => ({ ...k, quotes: [...k.quotes, ...d.quotes] }));
    expect(out.map((f) => f.id)).toEqual([1, 2]);
    expect(out[0]!.quotes).toEqual(['A', 'C']);
  });

  it('scores description similarity', () => {
    expect(descriptionSimilarity('(mock) Contoso paid the invoice', 'Contoso paid the invoice')).toBe(1);
    expect(descriptionSimilarity('Contoso paid', 'Northwind terminated')).toBe(0);
  });
});

describe('inconsistency hints', () => {
  it('flags date mismatches, conflicts, challenges and gaps', () => {
    const hints = chronologyInconsistencyHints([
      { n: 1, iso: '2024-01-03', description: 'Contoso signed the Master Services Agreement with Northwind', status: 'accepted', entities: ['Contoso'] },
      { n: 2, iso: '2024-01-10', description: 'Contoso signed the Master Services Agreement with Northwind', status: 'accepted', entities: ['Contoso'] },
      { n: 3, iso: '2024-03-01', description: 'Contoso paid the first invoice', status: 'accepted', entities: ['Contoso'] },
      { n: 4, iso: '2024-03-01', description: 'Contoso did not pay the first invoice', status: 'proposed', entities: ['Contoso'] },
      { n: 5, iso: '2024-03-15', description: 'Weekly status call held', status: 'accepted', entities: [] },
      { n: 6, iso: '2025-06-01', description: 'Northwind sent a notice of termination', status: 'accepted', entities: ['Northwind'] },
    ]);
    expect(hints.find((h) => h.kind === 'date_mismatch')).toMatchObject({ facts: [1, 2] });
    expect(hints.find((h) => h.kind === 'challenge')).toMatchObject({ facts: [3, 4] });
    expect(hints.find((h) => h.kind === 'gap')).toMatchObject({ facts: [5, 6] });
  });

  it('flags a conflict between two unconfirmed accounts', () => {
    const hints = chronologyInconsistencyHints([
      { n: 1, iso: '2024-04-02', description: 'Ms Patel reported the outages to Daniel Okafor', status: 'proposed', entities: ['Priya Patel'] },
      { n: 2, iso: null, description: 'Ms Patel never reported the outages to Daniel Okafor', status: 'proposed', entities: ['Priya Patel'] },
    ]);
    expect(hints).toEqual([expect.objectContaining({ kind: 'conflict', facts: [1, 2] })]);
  });

  it('ignores rejected facts and unrelated pairs', () => {
    expect(chronologyInconsistencyHints([
      { n: 1, iso: '2024-01-03', description: 'Contoso signed the agreement', status: 'rejected', entities: [] },
      { n: 2, iso: '2024-01-10', description: 'Contoso signed the agreement', status: 'accepted', entities: [] },
      { n: 3, iso: '2024-01-11', description: 'Northwind hired a new engineer', status: 'accepted', entities: [] },
    ])).toEqual([]);
  });

  it('keys inconsistencies by their fact set', () => {
    expect(inconsistencyKey(['b', 'a', 'a'])).toBe(inconsistencyKey(['a', 'b']));
  });
});

describe('mock extraction flow', () => {
  it('extracts dated facts with exact quotes and normalised dates from the real text', async () => {
    const { facts, dropped } = await extractChronologyFacts({
      workspaceId: 'ws', fileName: 'statement.txt', fullText: RECORD, window: { start: 0, text: RECORD }, perspective: 'We act for Contoso.',
    });
    expect(dropped).toBe(0);
    expect(facts.length).toBe(6);
    for (const f of facts) {
      expect(RECORD.slice(f.quote.start, f.quote.end)).toBe(f.quote.quote);
      expect(f.description.startsWith('(mock) ')).toBe(true);
    }
    const signed = facts.find((f) => f.iso === '2024-01-03')!;
    expect(signed).toMatchObject({ precision: 'day', significance: 'key', dateText: '3 January 2024' });
    expect(signed.organizations).toEqual(expect.arrayContaining(['Contoso Legal LLP', 'Northwind Analytics Inc.']));
    expect(facts.find((f) => f.iso === '2024-04')).toMatchObject({ precision: 'month' });
    expect(facts.find((f) => f.iso === '2024-02-15')!.people).toContain('Daniel Okafor');
    // Structured output: standard tier, the schema, untrusted text delimited.
    const req = llm.requests[0]!;
    expect(req).toMatchObject({ task: 'chronology', tier: 'standard', jsonSchema: CHRONOLOGY_EXTRACT_SCHEMA });
    expect(JSON.stringify(req.messages)).toContain('<document>');
    expect(req.system).toMatch(/untrusted/i);
  });

  it('drops facts whose quote is not in the text and repairs dates from the stated date', () => {
    const { facts, dropped } = validateChronologyFacts([
      { dateText: '1 March 2024', dateIso: null, precision: 'unknown', description: 'Paid', significance: 'key', people: [], organizations: [], issues: [], quote: 'Contoso Legal LLP paid the first invoice on 1 March 2024.' },
      { dateText: '', dateIso: '2024-03-01', precision: 'day', description: 'Invented', significance: 'weird', people: [], organizations: [], issues: [], quote: 'This sentence is not in the record at all.' },
    ], RECORD);
    expect(dropped).toBe(1);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ iso: '2024-03-01', precision: 'day', significance: 'key' });
  });

  it('mock facts are deterministic', () => {
    expect(mockChronologyFacts(RECORD)).toEqual(mockChronologyFacts(RECORD));
  });
});

describe('mock analysis', () => {
  const pf = (n: number, iso: string | null, description: string, status: 'accepted' | 'proposed' = 'proposed', issues: string[] = []) => ({
    n, iso, dateText: iso ?? '', description, status, significance: 'relevant', entities: ['Contoso Legal LLP'], issues, source: 'a.txt', quote: description,
  });

  it('resolves entities with the fast tier and covers every name', async () => {
    const out = await resolveChronologyEntities({
      workspaceId: 'ws', names: [{ name: 'Priya Patel', kind: 'person', sample: 'x' }, { name: 'Ms Patel', kind: 'person', sample: 'y' }], existing: [],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: 'Priya Patel', names: [1, 2] });
    expect(llm.requests[0]).toMatchObject({ tier: 'fast', jsonSchema: CHRONOLOGY_ENTITIES_SCHEMA });
  });

  it('suggests issues from extraction labels with the deep tier', async () => {
    const out = await suggestChronologyIssues({ workspaceId: 'ws', facts: [pf(1, '2024-01-01', 'a', 'proposed', ['Payment']), pf(2, '2024-02-01', 'b', 'proposed', ['Payment', 'Notice'])] });
    expect(out[0]).toMatchObject({ name: 'Payment', facts: [1, 2] });
    expect(out[0]!.description.startsWith('(mock) ')).toBe(true);
    expect(llm.requests[0]).toMatchObject({ tier: 'deep', jsonSchema: CHRONOLOGY_ISSUES_SCHEMA });
  });

  it('detects inconsistencies from the hints and maps fact numbers', async () => {
    const out = await detectChronologyInconsistencies({
      workspaceId: 'ws',
      facts: [pf(7, '2024-03-01', 'Contoso paid the first invoice', 'accepted'), pf(8, '2024-03-01', 'Contoso did not pay the first invoice')],
    });
    expect(out).toEqual([expect.objectContaining({ kind: 'challenge', facts: [7, 8], origin: 'rule' })]);
    expect(llm.requests[0]).toMatchObject({ tier: 'deep', jsonSchema: CHRONOLOGY_INCONSISTENCY_SCHEMA });
  });

  it('drops fact numbers the model invents', async () => {
    setLLMForTesting({
      name: 'mock',
      chat: async () => ({ content: [], text: JSON.stringify({ inconsistencies: [{ kind: 'conflict', facts: [1, 99], explanation: 'x' }, { kind: 'gap', facts: [42], explanation: 'y' }] }), toolUses: [], stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 }, model: 'm' }),
    });
    const out = await detectChronologyInconsistencies({ workspaceId: 'ws', facts: [pf(1, '2024-01-01', 'a'), pf(2, '2024-01-02', 'b')] });
    expect(out).toEqual([{ kind: 'conflict', facts: [1], explanation: 'x', origin: 'ai' }]);
  });
});

describe('drafts', () => {
  const cite = (chunkId: string, quote: string): Citation => ({
    index: 1, target: { kind: 'file', fileId: 'f1', fileName: 'statement.txt', chunkId, page: 1 }, quote, verification: 'verified',
  });
  it('drafts a chronology memo from the facts only, citing their exact quotes', async () => {
    const q1 = 'On 3 January 2024 Contoso Legal LLP signed the Master Services Agreement with Northwind Analytics Inc. for analytics services.';
    const q2 = 'Contoso Legal LLP paid the first invoice on 1 March 2024.';
    const out = await generateChronologyDraft({
      workspaceId: 'ws', kind: 'chronology_memo', chronologyName: 'Contoso v Northwind', passages: new Map([['ch1', RECORD]]),
      facts: [
        { id: 'a', iso: '2024-01-03', precision: 'day', dateText: '3 January 2024', description: 'Contoso signed the MSA with Northwind.', significance: 'key', status: 'accepted', entities: [], issues: [], citations: [cite('ch1', q1)] },
        { id: 'b', iso: '2024-03-01', precision: 'day', dateText: '1 March 2024', description: 'Contoso paid the first invoice.', significance: 'relevant', status: 'proposed', entities: [], issues: [], citations: [cite('ch1', q2)] },
      ],
    });
    expect(out.title).toBe('Chronology memo: Contoso v Northwind');
    expect(out.markdown).toContain('(mock)');
    expect(out.markdown).toContain('(unconfirmed)');
    expect(out.markdown).toMatch(/\[\[c:1\]\]/);
    // Both facts share one chunk, but each fact is its own citable: one citation per fact, each quoting
    // that fact's exact passage (never a re-extracted sentence).
    expect(out.citations).toHaveLength(2);
    expect(out.citations.map((c) => c.quote).sort()).toEqual([q1, q2].sort());
    const req = llm.requests.find((r) => r.task === 'chronology')!;
    expect(req.tier).toBe('deep');
    expect(String(req.messages[0]!.content)).toContain('<source cite="c:1"');
  });
});

describe('exports', () => {
  const rows = [{
    date: '3 January 2024', dateIso: '2024-01-03', dateText: 'on 3 Jan', description: 'Contoso signed, "finally".', significance: 'key', status: 'accepted',
    entities: ['Contoso Legal LLP'], issues: ['Formation'], sources: [{ fileName: 'a.pdf', page: 2, quote: 'signed\nthe MSA' }],
  }, {
    date: 'Undated', dateIso: '', dateText: '', description: '=HYPERLINK("x")', significance: 'background', status: 'proposed', entities: [], issues: [], sources: [],
  }];

  it('writes CSV with quoting and formula neutralisation', () => {
    const csv = buildChronologyCsv(rows);
    expect(csv.startsWith('﻿Date,Date (ISO)')).toBe(true);
    expect(csv).toContain('"Contoso signed, ""finally""."');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain(',a.pdf,2,signed the MSA');
    expect(csvField('-1')).toBe("'-1");
  });

  it('writes a docx with a real table', async () => {
    const buf = await buildChronologyDocx({ title: 'Chronology', subtitle: 'Test', rows });
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('<w:tbl>');
    expect((xml.match(/<w:tr[ >]/g) ?? []).length).toBe(3);
    expect(xml).toContain('Contoso signed, &quot;finally&quot;.');
    expect(xml).toContain('w:orient="landscape"');
  });
});
