import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockProvider } from '../src/llm/mock.js';
import { setLLMForTesting } from '../src/llm/index.js';
import { BUILT_IN_SETS } from '../src/evals/sets/index.js';
import { containsFact, labelMatches, normalizeText, quoteIsExact, valuesMatch } from '../src/evals/normalize.js';
import { buildJudgeRequest, judgeCacheKey, mockJudgeReply, parseJudgeReply, judgeSchema } from '../src/evals/judge.js';
import { MockBatchClient, type EvalBatchRequest } from '../src/evals/batch.js';
import { estimateCaseUsd, usdForTokens, BATCH_DISCOUNT } from '../src/evals/pricing.js';
import { diffEvalMetrics, computeEvalTotals } from '../src/evals/runner.js';
import { rubricVersion, RUBRICS } from '../src/evals/rubrics.js';
import { rubricDTO } from '../src/evals/types.js';
import { ASSIST_RUBRIC } from '../src/evals/rubrics.js';
import { chronologyWindows } from '../src/chronology/text.js';
import { judgeSignals } from '../src/evals/cases.js';

beforeEach(() => { setLLMForTesting(new MockProvider()); });
afterEach(() => { setLLMForTesting(null); });

describe('normalisation', () => {
  it('matches facts across case, dashes, thousands separators and quotes', () => {
    expect(containsFact('The fee is USD 120,000 a year.', 'usd 120000')).toBe(true);
    expect(containsFact('Notice of 60 days–written', '60 days-written')).toBe(true);
    expect(containsFact('the “First” invoice', 'first invoice')).toBe(true);
    expect(containsFact('nothing here', '60 days')).toBe(false);
    expect(containsFact('anything', '   ')).toBe(false);
    expect(normalizeText('A  B C')).toBe('a b c');
  });

  it('checks quotes as verbatim substrings of the document text', () => {
    const doc = 'Each party pays USD 120,000.\nInvoices are payable within 30 days.';
    expect(quoteIsExact(doc, 'Invoices are payable within 30 days.')).toBe(true);
    expect(quoteIsExact(doc, 'invoices are payable within 30 days.')).toBe(false);
    expect(quoteIsExact(doc, '')).toBe(false);
  });

  it('compares grid values by type', () => {
    expect(valuesMatch('currency', 'USD98000', 'USD 98,000')).toBe(true);
    expect(valuesMatch('date', '2024-03-01', '2024-03-01')).toBe(true);
    expect(valuesMatch('date', '2024-03-02', '2024-03-01')).toBe(false);
    expect(valuesMatch('text', 'Governed by the laws of Ireland', 'Ireland')).toBe(true);
    expect(valuesMatch('yes_no', 'Yes', 'No')).toBe(false);
    expect(valuesMatch('text', null, null)).toBe(true);
    expect(valuesMatch('text', null, 'Ireland')).toBe(false);
    expect(valuesMatch('text', 'Ireland', null)).toBe(false);
  });

  it('compares labels case-insensitively', () => {
    expect(labelMatches('Deviates', 'deviates')).toBe(true);
    expect(labelMatches(null, 'aligned')).toBe(false);
  });
});

describe('built-in golden sets', () => {
  it('ships four sets with five to ten small cases each', () => {
    expect(BUILT_IN_SETS.map((s) => s.slug).sort()).toEqual(
      ['assist-basic', 'chronology-facts-basic', 'contract-review-basic', 'grid-extraction-basic'],
    );
    for (const s of BUILT_IN_SETS) {
      expect(s.cases.length).toBeGreaterThanOrEqual(5);
      expect(s.cases.length).toBeLessThanOrEqual(10);
      for (const c of s.cases) {
        expect(c.fixtures.length).toBeGreaterThan(0);
        expect(c.rubric.length).toBeGreaterThan(0);
        for (const f of c.fixtures) expect(f.text.length).toBeLessThan(2_000);
      }
    }
  });

  it('keeps every fixture name unique within a case and every referenced document seeded', () => {
    for (const s of BUILT_IN_SETS) {
      for (const c of s.cases) {
        const names = c.fixtures.map((f) => f.name);
        expect(new Set(names).size).toBe(names.length);
        const doc = c.input.document;
        if (doc !== undefined) expect(names).toContain(doc);
        for (const n of (c.expected.citeFileNames as string[] | undefined) ?? []) expect(names).toContain(n);
      }
    }
  });

  it('has a value or label expectation for every column, rule or fact in the grid, contract and chronology sets', () => {
    const grid = BUILT_IN_SETS.find((s) => s.feature === 'grid')!;
    for (const c of grid.cases) {
      const cols = (c.input.columns as { title: string }[]).map((x) => x.title);
      expect(Object.keys(c.expected.values as object).sort()).toEqual([...cols].sort());
    }
    const contract = BUILT_IN_SETS.find((s) => s.feature === 'contract_review')!;
    for (const c of contract.cases) {
      const rules = (c.input.rules as { title: string }[]).map((x) => x.title);
      expect(Object.keys(c.expected.labels as object).sort()).toEqual([...rules].sort());
    }
    const chron = BUILT_IN_SETS.find((s) => s.feature === 'chronology')!;
    for (const c of chron.cases) expect((c.expected.facts as unknown[]).length).toBeGreaterThan(0);
  });

  it('keeps chronology fixtures inside one analysis window', () => {
    for (const c of BUILT_IN_SETS.find((s) => s.feature === 'chronology')!.cases) {
      expect(chronologyWindows(c.fixtures[0]!.text)).toHaveLength(1);
    }
  });

  it('gives every rubric criterion five anchored levels', () => {
    for (const criteria of Object.values(RUBRICS)) {
      for (const c of criteria) expect(c.anchors).toHaveLength(5);
    }
    const dto = rubricDTO(ASSIST_RUBRIC);
    expect(dto[0]!.levels.map((l) => l.level)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('judge', () => {
  const criteria = ASSIST_RUBRIC;

  it('builds the same request for the same input, and a different cache key when any part changes', () => {
    const a = buildJudgeRequest({ feature: 'assist', task: 'q', expected: { requiredFacts: ['60 days'] }, answer: 'It is 60 days.', criteria });
    const b = buildJudgeRequest({ feature: 'assist', task: 'q', expected: { requiredFacts: ['60 days'] }, answer: 'It is 60 days.', criteria });
    expect(a).toEqual(b);
    const rv = rubricVersion(criteria);
    const k = judgeCacheKey('m1', rv, a);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(judgeCacheKey('m1', rv, a)).toBe(k);
    expect(judgeCacheKey('m2', rv, a)).not.toBe(k);
    expect(judgeCacheKey('m1', rubricVersion([{ ...criteria[0]!, title: 'Changed' }, criteria[1]!]), a)).not.toBe(k);
    const c = buildJudgeRequest({ feature: 'assist', task: 'q', expected: { requiredFacts: ['60 days'] }, answer: 'It is 30 days.', criteria });
    expect(judgeCacheKey('m1', rv, c)).not.toBe(k);
  });

  it('restricts the schema to the rubric ids and forbids extra properties', () => {
    const schema = judgeSchema(criteria) as { properties: { criteria: { items: { properties: { id: { enum: string[] } } } } } };
    expect(schema.properties.criteria.items.properties.id.enum).toEqual(['accuracy', 'grounding']);
    expect(JSON.stringify(schema)).toContain('"additionalProperties":false');
  });

  it('parses valid replies and rejects unknown criteria or levels', () => {
    const ok = parseJudgeReply('{"criteria":[{"id":"accuracy","level":"4","rationale":"Right."}],"overall":"Good."}', criteria);
    expect(ok).toEqual({ criteria: [{ id: 'accuracy', level: 4, rationale: 'Right.' }], overall: 'Good.' });
    expect(parseJudgeReply('not json', criteria)).toBeNull();
    expect(parseJudgeReply('{"criteria":[{"id":"other","level":3,"rationale":"x"}],"overall":""}', criteria)).toBeNull();
    expect(parseJudgeReply('{"criteria":[{"id":"accuracy","level":9,"rationale":"x"}],"overall":""}', criteria)).toBeNull();
  });

  it('computes mock levels from measured signals', () => {
    const r = mockJudgeReply(criteria, { accuracy: 1, grounding: 0 });
    expect(r.criteria.find((c) => c.id === 'accuracy')!.level).toBe(5);
    expect(r.criteria.find((c) => c.id === 'grounding')!.level).toBe(1);
    expect(r.criteria[0]!.rationale.startsWith('(mock) ')).toBe(true);
  });

  it('derives judge signals from the case metrics', () => {
    expect(judgeSignals('assist', { fact_recall: 0.5, exact_quote_rate: 1, verification_rate: null })).toEqual({ accuracy: 0.5, grounding: 1 });
    expect(judgeSignals('grid', { extraction_accuracy: 0.25 })).toEqual({ rationale: 0.25 });
    expect(judgeSignals('chronology', { fact_recall: 0.5, quote_exact_rate: 0.5 })).toEqual({ fidelity: 0.25 });
  });
});

describe('batch client (mock)', () => {
  it('finishes batches at once and returns each reply by custom id', async () => {
    const client = new MockBatchClient();
    const reqs: EvalBatchRequest[] = [{
      custom_id: 'r1',
      params: { model: 'claude-opus-5-5', max_tokens: 100, system: 's', messages: [{ role: 'user', content: 'u' }], output_config: { format: { type: 'json_schema', schema: {} } } },
      mockReply: { criteria: [], overall: 'ok' },
    }];
    const batch = await client.create(reqs);
    expect(batch.processing_status).toBe('ended');
    expect((await client.retrieve(batch.id)).processing_status).toBe('ended');
    const items = await client.results(batch.id);
    expect(items).toHaveLength(1);
    expect(items[0]!.custom_id).toBe('r1');
    expect(items[0]!.result.type).toBe('succeeded');
    if (items[0]!.result.type === 'succeeded') expect(JSON.parse(items[0]!.result.text)).toEqual({ criteria: [], overall: 'ok' });
    await expect(client.retrieve('missing')).rejects.toThrow();
  });
});

describe('pricing', () => {
  it('prices tokens by tier at list price per million', () => {
    expect(usdForTokens('deep', 1_000_000, 0)).toBeCloseTo(15, 6);
    expect(usdForTokens('fast', 0, 1_000_000)).toBeCloseTo(5, 6);
    expect(usdForTokens(null, 1_000_000, 0)).toBeCloseTo(3, 6);
  });

  it('halves the judge part of the estimate in batch mode', () => {
    const live = estimateCaseUsd('grid', 3, 'live');
    const batch = estimateCaseUsd('grid', 3, 'batch');
    expect(batch).toBeLessThan(live);
    const judge = usdForTokens('deep', 3_500, 700);
    expect(live - batch).toBeCloseTo(judge * (1 - BATCH_DISCOUNT), 3);
    expect(estimateCaseUsd('chronology', 2, 'live')).toBeGreaterThan(estimateCaseUsd('chronology', 1, 'live'));
  });
});

describe('totals and regressions', () => {
  it('averages metrics, counts passes and reads rubric levels from the judge', () => {
    const rows = [
      { scores: { fact_recall: 1, exact_quote_rate: null }, judge: { criteria: [{ id: 'accuracy', level: 5 }] , cached: true }, passed: true },
      { scores: { fact_recall: 0.5, exact_quote_rate: 1 }, judge: { criteria: [{ id: 'accuracy', level: 3 }] }, passed: false },
    ];
    const t = computeEvalTotals('assist', rows);
    expect(t.cases).toBe(2);
    expect(t.passed).toBe(1);
    expect(t.metrics.fact_recall).toBeCloseTo(0.75, 6);
    expect(t.metrics.exact_quote_rate).toBe(1);
    expect(t.metrics.pass_rate).toBe(0.5);
    expect(t.metrics.rubric_accuracy).toBeCloseTo(0.8, 6);
    expect(t.primaryMetric).toBe('fact_recall');
    expect(t.primaryValue).toBeCloseTo(0.75, 6);
    expect(t.judged).toBe(2);
    expect(t.judgeCached).toBe(1);
  });

  it('flags metrics that dropped against the previous run, worst first', () => {
    const reg = diffEvalMetrics({ fact_recall: 1, pass_rate: 0.9, verification_rate: 0.5 }, { fact_recall: 0.6, pass_rate: 0.9, verification_rate: 0.7, new_metric: 0.1 });
    expect(reg).toEqual([{ metric: 'fact_recall', previous: 1, current: 0.6, delta: -0.4 }]);
    expect(diffEvalMetrics({ a: 0.5 }, { a: 0.499 })).toEqual([]);
  });
});
