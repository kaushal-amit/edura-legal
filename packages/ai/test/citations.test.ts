import { describe, expect, it } from 'vitest';
import {
  bestQuote, buildCitations, CitationRegistry, claimAround, formatCitable, lexicalVerdict, MarkerStreamFilter,
  parseCitables, sanitizeMarkers, stripMarkers,
} from '../src/citations.js';
import { extractJson } from '../src/json.js';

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
    expect(claimAround(table, table.indexOf('[[c:5]]'))).toBe('Agreements with a 90-day window | MSA-1005 |');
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
