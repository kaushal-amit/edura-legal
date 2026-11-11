// Phase 7 — D: unit tests for the playbook review upgrades (pure helpers and mock-LLM paths; no database).
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CONTRACT = `MASTER SUBSCRIPTION AGREEMENT

2. Fees and Payment
2.1 The Customer shall pay each invoice within 7 days of the invoice date. Late payments bear interest of 2 percent per month.

3. Limitation of Liability
3.1 Each party's aggregate liability is capped at the fees paid in the 12 months before the claim.

4. Governing Law
4.1 This Agreement is governed by the laws of the State of New York.`;

vi.mock('@edura/retrieval', () => ({
  hybridSearch: vi.fn(async () => []),
  getFileText: vi.fn(async () => null),
  getFileChunks: vi.fn(async () => []),
}));

import {
  readFindingP7, readReviewParams, ruleColumns, ruleStructure, matchedPositionLabel, PlaybookRuleP7InputSchema,
  type BuilderRule, type ReviewRule,
} from '@edura/shared';
import { mockRuleFinding } from '../src/contracts/heuristics.js';
import {
  analyzeTextRuleP7, applyReviewPolicy, classifyClause, DEFAULT_P7_CONTEXT, effectiveRule, mockRuleFindingP7, textPassages,
} from '../src/playbook-p7/analyze.js';
import { builderPassages, mockBuilderTurn, normaliseBuilderRules, testDraftPlaybook, builderTurn } from '../src/playbook-p7/builder.js';
import { buildReviewMemoDocx, reviewMemoMarkdown } from '../src/playbook-p7/memo.js';
import { mockAlternatives, runWordCustomAgent, suggestAddinAlternatives, validateAlternatives } from '../src/playbook-p7/addin.js';
import { MockProvider } from '../src/llm/mock.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';

const LIABILITY: ReviewRule = {
  title: 'Limitation of liability',
  standardPosition: "Each party's aggregate liability is capped at the greater of the fees paid in the 12 months before the claim and USD 1,000,000, with uncapped liability for data protection breaches.",
  fallbackPositions: ['Liability capped at the fees paid in the 12 months before the claim.'],
  redFlags: ['no liability for data breaches'],
  guidance: '', severity: 'high',
  fallbacks: [{ position: 'Liability capped at the fees paid in the 12 months before the claim.', note: 'Partner approval' }],
  unacceptable: [{ deviation: 'no liability for data breaches', reason: 'Data risk sits with the supplier.' }],
  absenceAcceptable: false,
};
const ESCROW: ReviewRule = {
  title: 'Source code escrow', standardPosition: 'The Supplier deposits the source code with an escrow agent.',
  fallbackPositions: [], redFlags: [], guidance: '', severity: 'low', fallbacks: [], unacceptable: [], absenceAcceptable: true,
};
const passages = textPassages(CONTRACT).map((text, i) => ({ index: i + 1, text }));

beforeEach(() => { setLLMForTesting(new MockProvider()); setUsageSinkForTesting(async () => undefined); });
afterEach(() => { setLLMForTesting(null); setUsageSinkForTesting(null); });

describe('rule structure (D2)', () => {
  it('merges notes into the legacy lists, which stay the source of truth', () => {
    const s = ruleStructure({
      fallbackPositions: ['A', 'B (added by precedent)'], redFlags: ['X'],
      fallbacks: [{ position: 'a', note: 'only for strategic customers' }], unacceptable: [{ deviation: 'X', reason: 'never' }],
      absenceAcceptable: true,
    });
    expect(s.fallbacks).toEqual([{ position: 'A', note: 'only for strategic customers' }, { position: 'B (added by precedent)', note: '' }]);
    expect(s.unacceptable).toEqual([{ deviation: 'X', reason: 'never' }]);
    expect(s.absenceAcceptable).toBe(true);
    // An unmigrated (Phase 2) row: no structured columns at all.
    expect(ruleStructure({ fallbackPositions: ['F1'], redFlags: [] })).toEqual({ fallbacks: [{ position: 'F1', note: '' }], unacceptable: [], absenceAcceptable: false });
  });

  it('writes the legacy columns in sync with the structured ones', () => {
    const input = PlaybookRuleP7InputSchema.parse({
      title: 'Liability', standardPosition: 'Cap at 12 months fees.',
      fallbacks: [{ position: 'Cap at 6 months fees.', note: 'with approval' }], unacceptable: [{ deviation: 'Uncapped' }],
      sources: [{ sourceId: 's1', fileName: 'Template.docx', quote: '9.1 Liability is capped.' }],
    });
    const cols = ruleColumns(input);
    expect(cols.fallbackPositions).toEqual(['Cap at 6 months fees.']);
    expect(cols.redFlags).toEqual(['Uncapped']);
    expect(cols.unacceptable).toEqual([{ deviation: 'Uncapped', reason: '' }]);
    expect(cols.metadata).toEqual({ sources: [{ sourceId: 's1', fileId: null, fileName: 'Template.docx', quote: '9.1 Liability is capped.' }] });
  });

  it('reads lenient review params and finding detail', () => {
    expect(readReviewParams({ strictness: 'nope' }).strictness).toBe('balanced');
    expect(readReviewParams({ party: 'Customer', round: 3 })).toMatchObject({ party: 'Customer', round: 3, paper: 'unknown' });
    const d = readFindingP7('f1', { p7: { matched: { kind: 'fallback', fallbackIndex: 0 }, mode: 'redline_only', agreedChanges: 2 }, p7Override: { kind: 'custom', text: 'X', instruction: 'keep it short' } });
    expect(d).toEqual({ findingId: 'f1', matched: { kind: 'fallback', fallbackIndex: 0 }, target: { kind: 'custom', fallbackIndex: null, text: 'X' }, instruction: 'keep it short', mode: 'redline_only', agreedChanges: 2 });
    expect(matchedPositionLabel({ kind: 'fallback', fallbackIndex: 1 })).toBe('Meets fallback 2');
  });
});

describe('review policy (D1, D3)', () => {
  it('with default parameters the mock gives exactly the Phase 2 result', () => {
    for (const rule of [LIABILITY, { ...ESCROW, absenceAcceptable: false }]) {
      const legacy = mockRuleFinding(rule, passages);
      const p7 = mockRuleFindingP7(rule, passages, DEFAULT_P7_CONTEXT);
      expect(p7.label).toBe(legacy.label);
      expect(p7.suggestedRedline).toBe(legacy.suggestedRedline);
      expect(p7.explanation).toBe(legacy.explanation);
      expect(p7.clauseText).toBe(legacy.clauseText);
    }
  });

  it('places the clause on the ladder', () => {
    const r = mockRuleFindingP7(LIABILITY, passages, DEFAULT_P7_CONTEXT);
    expect(r.matchedPosition.kind).toBe(r.label === 'aligned' ? 'standard' : 'fallback');
    expect(classifyClause(LIABILITY, 'needs_review', '9.1 Liability capped at the fees paid in the 12 months before the claim.')).toEqual({ kind: 'fallback', fallbackIndex: 0 });
    expect(classifyClause(LIABILITY, 'deviates', 'The Supplier shall have no liability for data breaches.')).toEqual({ kind: 'unacceptable', fallbackIndex: null });
    expect(classifyClause(LIABILITY, 'not_found', null)).toEqual({ kind: 'missing', fallbackIndex: null });
  });

  it('absence acceptable: a missing clause is aligned with no redline', () => {
    const r = mockRuleFindingP7(ESCROW, passages, DEFAULT_P7_CONTEXT);
    expect(r).toMatchObject({ label: 'aligned', matchedPosition: { kind: 'absent_ok' }, suggestedRedline: null });
  });

  it('strictness changes the label of a fallback match; redline-only drops redlines for acceptable positions', () => {
    const base = { label: 'needs_review' as const, matched: { kind: 'fallback' as const, fallbackIndex: 0 }, suggestedRedline: 'new text' };
    expect(applyReviewPolicy(base, LIABILITY, { params: { ...DEFAULT_P7_CONTEXT.params, strictness: 'lenient' }, mode: 'full' }))
      .toMatchObject({ label: 'aligned', suggestedRedline: null });
    expect(applyReviewPolicy(base, LIABILITY, { params: DEFAULT_P7_CONTEXT.params, mode: 'redline_only' }))
      .toMatchObject({ label: 'needs_review', suggestedRedline: null });
    expect(applyReviewPolicy({ ...base, matched: { kind: 'outside', fallbackIndex: null } }, LIABILITY, { params: { ...DEFAULT_P7_CONTEXT.params, strictness: 'strict' }, mode: 'full' }))
      .toMatchObject({ label: 'deviates', suggestedRedline: 'new text' });
    expect(applyReviewPolicy({ ...base, matched: { kind: 'outside', fallbackIndex: null } }, LIABILITY, { params: DEFAULT_P7_CONTEXT.params, mode: 'redline_only' }))
      .toMatchObject({ label: 'needs_review', suggestedRedline: 'new text' });
  });

  it('a follow-up target replaces the standard position (fallback targets drop the fallbacks above them)', () => {
    const eff = effectiveRule(LIABILITY, { kind: 'fallback', fallbackIndex: 0, text: LIABILITY.fallbacks[0]!.position });
    expect(eff.standardPosition).toBe(LIABILITY.fallbacks[0]!.position);
    expect(eff.fallbacks).toEqual([]);
    const r = mockRuleFindingP7(LIABILITY, passages, { ...DEFAULT_P7_CONTEXT, target: { kind: 'fallback', fallbackIndex: 0, text: LIABILITY.fallbacks[0]!.position } });
    expect(r.explanation).toContain('fallback 1');
  });

  it('analyses a rule over plain text (builder test path)', async () => {
    const r = await analyzeTextRuleP7({ workspaceId: 'w', fileId: '00000000-0000-0000-0000-000000000000', fileName: 'sample.txt', text: CONTRACT, rule: LIABILITY, ctx: DEFAULT_P7_CONTEXT });
    expect(r.clauseText).toContain('aggregate liability');
    expect(r.clauseExact).toBe(true);
    expect(['standard', 'fallback']).toContain(r.matched.kind);
    expect(r.citations.length).toBeGreaterThan(0);
  });
});

describe('review memo (D4)', () => {
  const finding = {
    ruleTitle: 'Limitation of liability', severity: 'high' as const, label: 'needs_review' as const, status: 'accepted' as const,
    matched: { kind: 'fallback' as const, fallbackIndex: 0 }, target: null,
    clauseText: '3.1 Liability is capped.', explanation: 'The cap is below standard [[c:2]].', suggestedRedline: '3.1 Liability is capped at USD 1m.',
    citations: [{ index: 2, target: { kind: 'file' as const, fileId: 'f', fileName: 'MSA.docx', chunkId: 'c1', page: 3 }, quote: 'Liability is capped.', verification: 'verified' as const }],
    error: null,
  };
  const input = {
    title: 'MSA', counterparty: 'Northwind', playbookName: 'SaaS MSA', versionNumber: 2,
    params: { party: 'Customer', paper: 'theirs' as const, round: 2, strictness: 'balanced' as const, precedentFileIds: [] },
    mode: 'full' as const, riskLevel: 'medium', summary: 'Overall fine [[c:1]].',
    summaryCitations: [{ index: 1, target: { kind: 'file' as const, fileId: 'f', fileName: 'MSA.docx', chunkId: 'c0' }, quote: 'Intro.', verification: 'verified' as const }],
    findings: [finding], preparedBy: 'Olive',
  };

  it('renumbers citations memo-wide and summarises each rule', () => {
    const { markdown, citations } = reviewMemoMarkdown(input);
    expect(citations.map((c) => c.index)).toEqual([1, 2]);
    expect(markdown).toContain('Overall fine [[c:1]]');
    expect(markdown).toContain('The cap is below standard [[c:2]]');
    expect(markdown).toContain('Meets fallback 1');
    expect(markdown).toContain('Agreed redline');
    expect(markdown).toContain("Counterparty's paper");
  });

  it('builds a .docx with footnoted citations', async () => {
    const { buffer } = await buildReviewMemoDocx(input);
    const zip = await JSZip.loadAsync(buffer);
    const doc = await zip.file('word/document.xml')!.async('string');
    const notes = await zip.file('word/footnotes.xml')!.async('string');
    expect(doc).toContain('Limitation of liability');
    expect(doc).toContain('Sources');
    expect(notes).toContain('MSA.docx, p. 3');
  });
});

describe('playbook builder (D5)', () => {
  const TEMPLATE = `OUR SAAS TEMPLATE

9. Limitation of Liability
9.1 Each party's liability is capped at the fees paid in the 12 months before the claim.

10. Governing Law
10.1 This Agreement is governed by English law.`;
  const sources = [{ id: 'src1', fileId: null, fileName: 'Template.docx', text: TEMPLATE }];
  const ps = builderPassages(sources);

  it('drafts rules that cite the exact source clauses', () => {
    const out = mockBuilderTurn({ message: 'Draft a playbook from this', draft: [], passages: ps, partySide: 'customer' });
    expect(out.rules.map((r) => r.title)).toEqual(['Limitation of Liability', 'Governing Law']);
    for (const r of out.rules) {
      expect(r.sources).toHaveLength(1);
      expect(TEMPLATE).toContain(r.sources[0]!.quote);
    }
  });

  it('applies conversational edits', () => {
    const draft = mockBuilderTurn({ message: 'draft', draft: [], passages: ps, partySide: '' }).rules as BuilderRule[];
    const sev = mockBuilderTurn({ message: 'Make governing law high severity', draft, passages: ps, partySide: '' });
    expect(sev.rules.find((r) => r.title === 'Governing Law')!.severity).toBe('high');
    const opt = mockBuilderTurn({ message: 'Governing law may be omitted', draft, passages: ps, partySide: '' });
    expect(opt.rules.find((r) => r.title === 'Governing Law')!.absenceAcceptable).toBe(true);
    const fb = mockBuilderTurn({ message: 'Fallback for limitation of liability: Cap at 6 months fees', draft, passages: ps, partySide: '' });
    expect(fb.rules.find((r) => r.title === 'Limitation of Liability')!.fallbacks).toEqual([{ position: 'Cap at 6 months fees.', note: '' }]);
    const add = mockBuilderTurn({ message: 'Add a rule on governing law jurisdiction', draft, passages: ps, partySide: '' });
    expect(add.rules).toHaveLength(3);
    const rm = mockBuilderTurn({ message: 'Remove governing law', draft, passages: ps, partySide: '' });
    expect(rm.rules.map((r) => r.title)).toEqual(['Limitation of Liability']);
  });

  it('normalises model drafts: cites become exact source quotes, unknown cites are dropped', () => {
    const rules = normaliseBuilderRules([
      { key: 'a', title: 'Liability', standardPosition: 'Cap at 12 months.', fallbacks: [], unacceptable: [], severity: 'high', sourceCites: [1, 99] },
      { key: 'a', title: 'Dup key', standardPosition: 'x', sourceCites: [] },
      { title: '', standardPosition: 'dropped' },
    ], [], ps);
    expect(rules).toHaveLength(2);
    expect(rules[1]!.key).not.toBe('a');
    expect(rules[0]!.sources).toHaveLength(1);
    expect(TEMPLATE).toContain(rules[0]!.sources[0]!.quote);
  });

  it('a builder turn and a test run work with the mock model', async () => {
    const turn = await builderTurn({ workspaceId: 'w', name: 'P', contractType: 'MSA', partySide: 'customer', sources, draft: [], history: [], message: 'Draft the rules' });
    expect(turn.rules.length).toBe(2);
    const results = await testDraftPlaybook({ workspaceId: 'w', fileName: 'sample.txt', text: CONTRACT, rules: turn.rules });
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.error === null && r.label)).toBe(true);
    expect(results.find((r) => r.ruleTitle === 'Limitation of Liability')!.clauseText).toContain('aggregate liability');
  });
});

describe('Word add-in (D7)', () => {
  const DOC = 'In the event that the Supplier fails to deliver, the Customer may terminate this Agreement.\n\nThe Supplier shall utilise reasonable efforts prior to delivery.';

  it('mock alternatives are distinct from each other and from the original', () => {
    const alts = mockAlternatives('The Customer may terminate this Agreement.', { replacement: 'The Customer may end this Agreement.', rationale: 'r' }, 3);
    expect(alts).toHaveLength(3);
    expect(new Set(alts.map((a) => a.replacement)).size).toBe(3);
    expect(alts.some((a) => a.replacement === 'The Customer may terminate this Agreement.')).toBe(false);
  });

  it('validates alternatives against the document text', () => {
    const out = validateAlternatives(DOC, [
      { original: 'the Customer may terminate this Agreement', alternatives: [{ label: 'A', replacement: 'the Customer may end it', rationale: '' }, { label: 'B', replacement: 'the Customer may end it', rationale: '' }, { label: 'C', replacement: 'the Customer can terminate', rationale: '' }] },
      { original: 'not in the document', alternatives: [{ label: 'X', replacement: 'y', rationale: '' }] },
    ], 3);
    expect(out.suggestions).toHaveLength(1);
    expect(out.suggestions[0]!.alternatives.map((a) => a.label)).toEqual(['A', 'C']);
    expect(DOC.slice(out.suggestions[0]!.start, out.suggestions[0]!.start + out.suggestions[0]!.original.length)).toBe(out.suggestions[0]!.original);
    expect(out.dropped).toBe(1);
  });

  it('suggests 2-3 options per edit with the mock model', async () => {
    const out = await suggestAddinAlternatives({ workspaceId: 'w', userId: null, text: DOC, scope: 'document', instruction: 'Plain English please', count: 2 });
    expect(out.suggestions.length).toBeGreaterThan(0);
    for (const s of out.suggestions) {
      expect(s.alternatives.length).toBeGreaterThanOrEqual(1);
      expect(s.alternatives.length).toBeLessThanOrEqual(2);
      expect(DOC).toContain(s.original);
    }
  });

  it('runs a custom agent over the document with passage citations', async () => {
    const out = await runWordCustomAgent({
      workspaceId: 'w', userId: null, text: DOC, scope: 'document', task: 'Summarise risks', inputs: { party: 'Customer' },
      config: { name: 'Risk spotter', description: 'Finds risks', instructions: 'List the risks.', inputs: [], knowledge: { sources: [], projectIds: [], fileIds: [] }, outputTemplate: '## Risks\n## Next steps', nudges: { requiredInputs: [], confirmBefore: [] }, parallel: { enabled: false, maxWorkers: 3, splitBy: 'document' } },
    });
    expect(out.markdown).toContain('## Risks');
    expect(out.markdown).toMatch(/\[\[p:1\]\]/);
    expect(out.passages[0]!.index).toBe(1);
  });
});
