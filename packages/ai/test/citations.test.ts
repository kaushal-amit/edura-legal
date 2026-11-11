import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import { MockProvider } from '../src/llm/mock.js';
import {
  bestQuote, buildCitations, CitationRegistry, claimAround, formatCitable, lexicalVerdict, MarkerStreamFilter,
  parseCitables, sanitizeMarkers, sentenceSpans, stripMarkers,
} from '../src/citations.js';
import { extractJson } from '../src/json.js';
import { combineVerdicts, verifyCitations } from '../src/verify.js';

const chunk = (id: string, text: string, page = 1) => ({ chunkId: id, fileId: 'f-' + id, fileName: `Doc ${id}.pdf`, page, section: 'Term', text });

describe('CitationRegistry', () => {
  it('dedupes chunks and keeps stable 1-based indices', () => {
    const r = new CitationRegistry();
    const a = r.addChunk(chunk('a', 'alpha'));
    const b = r.addChunk(chunk('b', 'beta'));
    expect([a.index, b.index]).toEqual([1, 2]);
    expect(r.addChunk(chunk('a', 'alpha')).index).toBe(1);
    const s = r.addSnippet({ snippetId: 's1', sourceId: 'ecfr', title: '17 CFR 240.13d-3', url: 'https://x', text: 'beneficial owner' });
    expect(s.index).toBe(3);
    const restored = new CitationRegistry(r.toJSON());
    expect(restored.get(3)?.target).toEqual(s.target);
    expect(restored.addChunk(chunk('c', 'gamma')).index).toBe(4);
  });

  it('formats citables that round-trip through parseCitables', () => {
    const r = new CitationRegistry();
    const it1 = r.addChunk(chunk('a', 'The term is "three" years.'));
    const parsed = parseCitables(formatCitable(it1));
    expect(parsed).toEqual([{ index: 1, title: 'Doc a.pdf, p. 1 — Term', text: 'The term is "three" years.' }]);
  });
});

describe('marker post-processing', () => {
  it('strips markers that point at nothing and splits comma lists', () => {
    const valid = (n: number) => n === 1 || n === 2;
    expect(sanitizeMarkers('A [[c:1]] B [[c:9]] C [[c:1, 2]].', valid)).toBe('A [[c:1]] B C [[c:1]][[c:2]].');
    expect(stripMarkers('Claim [[c:1]][[c:2]].')).toBe('Claim.');
  });

  it('filters markers across streaming deltas', () => {
    const f = new MarkerStreamFilter((n) => n === 3);
    const parts = ['The cap is $1m [', '[c:', '3]] and the term [[c', ':7]] is short [[c:3', ']].'];
    const out = parts.map((p) => f.push(p)).join('') + f.flush();
    expect(out).toBe('The cap is $1m [[c:3]] and the term is short [[c:3]].');
  });

  it('passes ordinary brackets through', () => {
    const f = new MarkerStreamFilter(() => true);
    expect(f.push('See [Schedule 1] and [') + f.push('note]') + f.flush()).toBe('See [Schedule 1] and [note]');
  });

  it('builds citations with exact quotes from the cited passage', () => {
    const r = new CitationRegistry();
    r.addChunk(chunk('a', 'This Agreement starts on the Effective Date. The total liability of either party shall not exceed USD 1,000,000. Notices must be in writing.'));
    r.addChunk(chunk('b', 'This Agreement is governed by the laws of Delaware.'));
    const text = 'Liability is capped at USD 1,000,000 [[c:1]]. Delaware law governs [[c:2]]. Bogus [[c:5]].';
    const build = buildCitations(text, r);
    expect(build.text).toBe('Liability is capped at USD 1,000,000 [[c:1]]. Delaware law governs [[c:2]]. Bogus.');
    expect(build.citations.map((c) => c.index)).toEqual([1, 2]);
    expect(build.citations[0]!.quote).toContain('shall not exceed USD 1,000,000');
    expect(r.get(1)!.text).toContain(build.citations[0]!.quote);
    expect(build.citations[0]!.target).toMatchObject({ kind: 'file', chunkId: 'a', fileName: 'Doc a.pdf' });
    expect(build.citations.every((c) => c.verification === 'unchecked')).toBe(true);
    expect(build.claims.get(2)).toEqual(['Delaware law governs.']);
  });

  it('claimAround finds the sentence before a marker', () => {
    const t = 'First point. Second point is here [[c:1]]. Third.';
    expect(claimAround(t, t.indexOf('[[c:1]]'))).toBe('Second point is here.');
  });

  it('bestQuote returns an exact substring', () => {
    const src = 'Clause 1. Definitions apply.\nClause 2. The Supplier may terminate on 30 days notice.';
    const q = bestQuote('supplier can terminate with 30 days notice', src);
    expect(src).toContain(q);
    expect(q).toContain('terminate on 30 days');
  });

  it('lexicalVerdict grades support', () => {
    expect(lexicalVerdict('The supplier may terminate on 30 days notice', 'The Supplier may terminate on 30 days notice.')).toBe('verified');
    expect(lexicalVerdict('The customer owns all intellectual property', 'Payment is due within 30 days.')).toBe('unsupported');
  });
});

describe('extractJson', () => {
  it('handles fences and prose', () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Result: [{"x":"a]b"}] done')).toEqual([{ x: 'a]b' }]);
    expect(extractJson('nothing')).toBeNull();
  });
});

describe('claims on terse list items', () => {
  const answer = [
    '**Terminate on written notice within 60 days of the Change of Control (2):**',
    '- MSA-1001 [[c:1]]',
    '- MSA-1004 [[c:2]]',
    '',
    'Points to check:',
    '- The 60-day window is a deadline for giving notice, not a notice period [[c:1]].',
  ].join('\n');

  it('borrows the lead-in line so the claim says what the item asserts', () => {
    const pos = answer.indexOf('[[c:2]]');
    expect(claimAround(answer, pos)).toBe('Terminate on written notice within 60 days of the Change of Control MSA-1004');
  });

  it('uses the heading above a markdown table for terse rows', () => {
    const table = '## Agreements with a 90-day window (16)\n| Agreement | Source |\n|---|---|\n| MSA-1002 | [[c:4]] |\n| MSA-1005 | [[c:5]] |';
    expect(claimAround(table, table.indexOf('[[c:5]]'))).toBe('Agreements with a 90-day window — Agreement: MSA-1005');
  });

  it('treats an inline run of identifiers as terse and uses the heading above', () => {
    const t = '## Agreements with no change of control right (17)\nMSA-1000 [[c:1]], 1003 [[c:2]], 1006 [[c:3]]';
    expect(claimAround(t, t.indexOf('[[c:2]]'))).toBe('Agreements with no change of control right MSA-1000, 1003,');
  });

  it('leaves full-sentence bullets alone', () => {
    const pos = answer.lastIndexOf('[[c:1]]');
    expect(claimAround(answer, pos)).toBe('The 60-day window is a deadline for giving notice, not a notice period.');
  });

  it('picks the change-of-control clause, not the first termination clause', () => {
    const source = '2.3 Termination for Cause. Either party may terminate immediately if the other party materially breaches. ' +
      '3.1 Change of Control. In the event of a Change of Control of Supplier, Customer may terminate this Agreement upon written notice within 60 days of such Change of Control.';
    const r = new CitationRegistry();
    r.addChunk(chunk('a', source));
    r.addChunk(chunk('b', source));
    const build = buildCitations(answer, r);
    expect(build.citations.find((c) => c.index === 2)!.quote).toContain('Change of Control of Supplier');
  });
});

describe('sentence boundaries and heading markers', () => {
  it('ends a sentence at a closing quote after the full stop', () => {
    const t = 'Clause 4 says the term is "five years." Either party may terminate for convenience [[c:2]].';
    expect(claimAround(t, t.indexOf('[[c:2]]'))).toBe('Either party may terminate for convenience.');
  });

  it('ends a sentence when the previous sentence carries its own marker after the full stop', () => {
    const t = 'The fee is fixed.[[c:1]] Late payments accrue interest at 1.5% per month [[c:2]].';
    expect(claimAround(t, t.indexOf('[[c:2]]'))).toBe('Late payments accrue interest at 1.5% per month.');
  });

  it('keeps a marker placed after the full stop with its own sentence', () => {
    const t = 'First point. Second point is here. [[c:1]]';
    expect(claimAround(t, t.indexOf('[[c:1]]'))).toBe('Second point is here.');
  });

  it('includes a closing quote that follows the marker', () => {
    const t = 'The clause reads "Supplier may assign freely [[c:3]]." Next sentence.';
    expect(claimAround(t, t.indexOf('[[c:3]]'))).toBe('The clause reads "Supplier may assign freely."');
  });

  it('gives a marker on a markdown heading the paragraph under it', () => {
    const t = '## Points to check [[c:2]]\nThe 60-day window runs from the Change of Control, not from notice.\n\n## Other';
    expect(claimAround(t, t.indexOf('[[c:2]]')))
      .toBe('Points to check The 60-day window runs from the Change of Control, not from notice.');
  });

  it('gives a marker on a bold or colon heading the list under it', () => {
    const t = '**Termination rights:** [[c:1]]\n- Customer may terminate on 30 days notice [[c:1]].\n- Supplier may not terminate for convenience.\n\nDone.';
    expect(claimAround(t, t.indexOf('[[c:1]]')))
      .toBe('Termination rights Customer may terminate on 30 days notice. Supplier may not terminate for convenience.');
  });
});

describe('table cell claims', () => {
  const table = [
    '## Ranking',
    '| Rank | Agreement | Parties | Cap | CoC risk |',
    '|---|---|---|---|---|',
    '| 1= | **MSA-1003** | Cedar Health / Northwind Logistics [[c:17]] | Fixed USD 5,000,000 per party, aggregate [[c:8]] | **Low**: no CoC restriction [[c:8]] |',
  ].join('\n');

  it('claims only the cell, labelled with the row and the column header', () => {
    expect(claimAround(table, table.indexOf('[[c:17]]'))).toBe('MSA-1003 — Parties: Cedar Health / Northwind Logistics');
    expect(claimAround(table, table.indexOf('[[c:8]]'))).toBe('MSA-1003 — Cap: Fixed USD 5,000,000 per party, aggregate');
    expect(claimAround(table, table.lastIndexOf('[[c:8]]'))).toBe('MSA-1003 — CoC risk: Low: no CoC restriction');
  });

  it('records each cell as a separate claim for the same source', () => {
    const r = new CitationRegistry();
    for (let i = 1; i <= 17; i++) r.addChunk(chunk(String(i), `Passage ${i}.`));
    expect(buildCitations(table, r).claims.get(8)).toEqual([
      'MSA-1003 — Cap: Fixed USD 5,000,000 per party, aggregate',
      'MSA-1003 — CoC risk: Low: no CoC restriction',
    ]);
  });
});

describe('verifyCitations', () => {
  const usage = { workspaceId: 'w', userId: 'u' } as never;
  // Always the deterministic mock, even when ANTHROPIC_API_KEY is set in .env.
  beforeEach(() => { setLLMForTesting(new MockProvider()); setUsageSinkForTesting(async () => undefined); });
  afterEach(() => { setLLMForTesting(null); setUsageSinkForTesting(null); });

  it('combines per-claim verdicts: all supported, some, none', () => {
    expect(combineVerdicts(['verified', 'verified'])).toBe('verified');
    expect(combineVerdicts(['verified', 'unsupported'])).toBe('partial');
    expect(combineVerdicts(['partial'])).toBe('partial');
    expect(combineVerdicts(['unsupported', 'unsupported'])).toBe('unsupported');
  });

  it('judges each claim against the passage on its own (mock model)', async () => {
    const r = new CitationRegistry();
    r.addChunk(chunk('a', 'Liability of each party is capped at USD 5,000,000 in aggregate. Customer may terminate within 60 days of a Change of Control of Supplier.'));
    const answer = 'The liability cap is USD 5,000,000 in aggregate [[c:1]]. Customer may terminate within 60 days of a Change of Control [[c:1]].';
    const [c] = await verifyCitations(buildCitations(answer, r), r, { usage });
    expect(c!.verification).toBe('verified');
    const mixed = answer + ' The agreement is governed by Delaware law and renews yearly [[c:1]].';
    const [m] = await verifyCitations(buildCitations(mixed, r), r, { usage });
    expect(m!.verification).toBe('partial');
  });

  it('returns each statement with its own verdict in checks', async () => {
    const r = new CitationRegistry();
    r.addChunk(chunk('a', 'Liability of each party is capped at USD 5,000,000 in aggregate. Customer may terminate within 60 days of a Change of Control of Supplier.'));
    const answer = 'The liability cap is USD 5,000,000 in aggregate [[c:1]]. The agreement is governed by Delaware law and renews yearly [[c:1]].';
    const [c] = await verifyCitations(buildCitations(answer, r), r, { usage });
    expect(c!.verification).toBe('partial');
    expect(c!.checks).toEqual([
      { claim: 'The liability cap is USD 5,000,000 in aggregate.', verification: 'verified' },
      { claim: 'The agreement is governed by Delaware law and renews yearly.', verification: 'unsupported' },
    ]);
  });
});

describe('several markers in one sentence', () => {
  const t = '- Governing law is confirmed for: MSA-1003 (California) [[c:18]], MSA-1009 (Delaware) [[c:30]], and MSA-1000 and MSA-1004 (New York) [[c:12]][[c:20]].';

  it('gives each marker the stretch since the previous one, with the lead-in', () => {
    expect(claimAround(t, t.indexOf('[[c:18]]'))).toBe('Governing law is confirmed for: MSA-1003 (California),');
    expect(claimAround(t, t.indexOf('[[c:30]]'))).toBe('Governing law is confirmed for: MSA-1009 (Delaware),');
  });

  it('treats adjacent markers as one group', () => {
    expect(claimAround(t, t.indexOf('[[c:20]]'))).toBe('Governing law is confirmed for: MSA-1000 and MSA-1004 (New York).');
  });

  it('uses the stretch alone in prose when it says enough, else the whole sentence', () => {
    const p = 'The cap is USD 5,000,000 [[c:1]] and the notice period for termination is sixty days [[c:2]].';
    expect(claimAround(p, p.indexOf('[[c:2]]'))).toBe('the notice period for termination is sixty days.');
    const q = 'The cap is USD 5,000,000 [[c:1]] and USD 1m [[c:2]].';
    expect(claimAround(q, q.indexOf('[[c:2]]'))).toBe('The cap is USD 5,000,000 and USD 1m.');
  });
});

describe('context for terse claims and table rows', () => {
  it('a nested item borrows its parent bullet, not the section heading', () => {
    const t = '## 4. Other risks\n\n- **MSA-1007 (Atlas Retail / Bluefin Capital): Medium.**\n  - The term is 60 months [[c:1]], so a sale could unwind it.';
    expect(claimAround(t, t.indexOf('[[c:1]]'))).toBe('MSA-1007 (Atlas Retail / Bluefin Capital): Medium. The term is 60 months,');
  });

  it('a terse sentence borrows the previous sentence on its line', () => {
    const t = '**Method.**\n1. **Caps.** Every cap retrieved is a fixed aggregate amount in USD. Examples are MSA-1003 [[c:9]], MSA-1002 [[c:14]].';
    expect(claimAround(t, t.indexOf('[[c:9]]'))).toBe('Every cap retrieved is a fixed aggregate amount in USD. Examples are MSA-1003,');
  });

  it('a Source-column marker claims the whole row under the table lead-in', () => {
    const t = '**Documents reviewed.** Ten agreements were reviewed.\n\n| Agreement | Dated | Customer / Supplier | Source |\n|---|---|---|---|\n| MSA-1001 | 2 Mar 2025 | Acme Robotics / Orion Software | [[c:5]] |';
    expect(claimAround(t, t.indexOf('[[c:5]]')))
      .toBe('Documents reviewed. Ten agreements were reviewed. — Agreement: MSA-1001; Dated: 2 Mar 2025; Customer / Supplier: Acme Robotics / Orion Software');
  });

  it('labels a row from the left, skipping the rank column', () => {
    const t = '| Rank | Agreement | Cap |\n|---|---|---|\n| 4= *(provisional)* | **MSA-1005**: Helix / Summit [[c:4]] | USD 1,000,000 [[c:3]] |';
    expect(claimAround(t, t.indexOf('[[c:4]]'))).toBe('Agreement: MSA-1005: Helix / Summit');
    expect(claimAround(t, t.indexOf('[[c:3]]'))).toBe('MSA-1005: Helix / Summit — Cap: USD 1,000,000');
  });
});

describe('sentence splitting for quotes', () => {
  const src = [
    '4. LIMITATION OF LIABILITY',
    "4.1 Provider's liability shall not exceed the fees paid in the one (1) month preceding the claim.",
    '5.1 This Agreement is governed by the laws of the State of New York, U.S.A. and the courts of N.Y. have jurisdiction. See Smith v. Jones Inc. for more. It said "no." Then it ended!',
  ].join('\n');
  const parts = sentenceSpans(src).map(([s, e]) => src.slice(s, e));

  it('keeps clause numbers, initials and abbreviations inside their sentence', () => {
    expect(parts).toContain('4. LIMITATION OF LIABILITY');
    expect(parts).toContain("4.1 Provider's liability shall not exceed the fees paid in the one (1) month preceding the claim.");
    expect(parts).toContain('5.1 This Agreement is governed by the laws of the State of New York, U.S.A. and the courts of N.Y. have jurisdiction.');
    expect(parts).toContain('See Smith v. Jones Inc. for more.');
    expect(parts).toContain('It said "no."');
    expect(parts).toContain('Then it ended!');
  });

  it('quotes a clause from its number, as an exact substring', () => {
    const q = bestQuote('governed by the laws of New York', src);
    expect(q.startsWith('5.1 This Agreement')).toBe(true);
    expect(src.includes(q)).toBe(true);
  });
});

describe('sentenceSpans: legal abbreviations of the source language', () => {
  const split = (src: string) => sentenceSpans(src).map(([s, e]) => src.slice(s, e).trim());

  it('keeps German "Abs. 2" and "vgl." inside one sentence', () => {
    const de = 'Die Haftung des Lieferanten ist gemäß Abs. 2 der Vereinbarung begrenzt, vgl. die Anlage zu dem Vertrag. Der Kunde zahlt innerhalb von dreißig Tagen.';
    expect(split(de)).toEqual([
      'Die Haftung des Lieferanten ist gemäß Abs. 2 der Vereinbarung begrenzt, vgl. die Anlage zu dem Vertrag.',
      'Der Kunde zahlt innerhalb von dreißig Tagen.',
    ]);
  });

  it('does not apply other languages\' abbreviations to English text', () => {
    // "Abs." before a number is a German abbreviation only; in English text the period still ends the sentence.
    const en = 'The supplier shall keep the records for the customer and the auditors in the file marked Abs. 2 copies are kept by the customer for the year.';
    expect(split(en)).toEqual([
      'The supplier shall keep the records for the customer and the auditors in the file marked Abs.',
      '2 copies are kept by the customer for the year.',
    ]);
    // The same words in a German source stay together.
    expect(split('Die Unterlagen werden gemäß Abs. 2 der Vereinbarung für die Dauer des Vertrags aufbewahrt und sind nicht öffentlich.')).toHaveLength(1);
  });
});
