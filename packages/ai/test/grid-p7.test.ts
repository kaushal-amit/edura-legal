// Phase 7 — B: review grid helpers (pure functions, no DB).
import { describe, expect, it } from 'vitest';
import { TableActionPlanSchema } from '@edura/shared';
import { normalizeCellValue, parseColumns } from '../src/grid.js';
import {
  columnLevels, DependencyCycleError, dependentsOf, exactQuoteFrom, normalizeDuration, p7CellContext, suggestColumnTypeHeuristic,
} from '../src/grid-p7-core.js';
import { describeTableOperation, heuristicTableActions, suggestColumnType, validateTablePlan } from '../src/grid-p7.js';
import { mockCellValue, MockProvider } from '../src/llm/mock.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';

describe('duration columns', () => {
  it('normalises durations', () => {
    expect(normalizeDuration('three (3) years')).toBe('3 years');
    expect(normalizeDuration('an initial term of thirty days')).toBe('30 days');
    expect(normalizeDuration('a 12-month period')).toBe('12 months');
    expect(normalizeDuration('P18M')).toBe('18 months');
    expect(normalizeDuration('P1Y6M')).toBe('1 year 6 months');
    expect(normalizeDuration('one year')).toBe('1 year');
    expect(normalizeDuration('ten business days')).toBe('10 business days');
    expect(normalizeDuration('until terminated')).toBe('until terminated');
    expect(normalizeCellValue('duration', 'The term is five years [[c:1]]')).toBe('5 years');
    expect(normalizeCellValue('duration', null)).toBeNull();
  });
});

describe('verbatim columns', () => {
  const doc = 'Section 9. Governing law.\nThis Agreement  is governed by the laws of\nthe State of New York, without regard to “conflict of laws” principles.';
  it('returns the exact wording when the quote is in the document', () => {
    expect(exactQuoteFrom('this agreement is governed by the laws of the State of New York', [doc]))
      .toBe('This Agreement  is governed by the laws of\nthe State of New York');
    expect(exactQuoteFrom('without regard to "conflict of laws" principles.', [doc])).toBe('without regard to “conflict of laws” principles');
  });
  it('rejects paraphrase and ellipsis', () => {
    expect(exactQuoteFrom('New York law governs this Agreement', [doc])).toBeNull();
    expect(exactQuoteFrom('This Agreement … New York', [doc])).toBeNull();
    expect(exactQuoteFrom('ab', [doc])).toBeNull();
  });
  it('strips wrapping quotes when normalising', () => {
    expect(normalizeCellValue('verbatim', '“The term is three years.”')).toBe('The term is three years.');
    expect(normalizeCellValue('manual', 'typed by a reviewer')).toBe('typed by a reviewer');
  });
  it('the mock model answers a duration column from the passages', () => {
    const r = mockCellValue({ type: 'duration', prompt: 'How long is the initial term?', title: 'Term' }, [{ index: 1, text: 'The agreement continues for an initial term of three years.' }]);
    expect(normalizeCellValue('duration', r.value)).toBe('3 years');
  });
  it('column proposals never include manual columns', () => {
    const cols = parseColumns(JSON.stringify([
      { title: 'Notes', prompt: 'Notes', type: 'manual' }, { title: 'Term', prompt: 'How long?', type: 'duration' }, { title: 'Clause', prompt: 'Quote it', type: 'verbatim' },
    ]));
    expect(cols.map((c) => c.type)).toEqual(['text', 'duration', 'verbatim']);
  });
});

describe('conditional column order', () => {
  it('orders dependencies first and finds dependents', () => {
    const cols = [{ id: 'c', dependsOn: ['b'] }, { id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'd', dependsOn: ['a', 'zz'] }];
    expect(columnLevels(cols)).toEqual([['a'], ['b', 'd'], ['c']]);
    expect(dependentsOf(cols, ['a']).sort()).toEqual(['b', 'c', 'd']);
    expect(dependentsOf(cols, ['c'])).toEqual([]);
  });
  it('rejects cycles', () => {
    expect(() => columnLevels([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }])).toThrow(DependencyCycleError);
    expect(() => columnLevels([{ id: 'a', dependsOn: ['a'] }])).toThrow(DependencyCycleError);
  });
  it('builds the prompt context', () => {
    expect(p7CellContext(null, [])).toBe('');
    const ctx = p7CellContext('Answer from the buyer’s perspective.', [{ title: 'Governing law', value: 'New York' }, { title: 'Term', value: null }]);
    expect(ctx).toContain('<table_instructions>');
    expect(ctx).toContain('- Governing law: New York');
    expect(ctx).toContain('- Term: (no answer)');
  });
});

describe('column type suggestion', () => {
  it('suggests a type from the question', () => {
    expect(suggestColumnTypeHeuristic('How long is the notice period for termination?').type).toBe('duration');
    expect(suggestColumnTypeHeuristic('Quote the exact wording of the indemnity clause').type).toBe('verbatim');
    expect(suggestColumnTypeHeuristic('What is the effective date?').type).toBe('date');
    expect(suggestColumnTypeHeuristic('Is there a non-compete?').type).toBe('yes_no');
    expect(suggestColumnTypeHeuristic('What is the liability cap amount?').type).toBe('currency');
    const c = suggestColumnTypeHeuristic('Classify the agreement as mutual, one-way or none');
    expect(c.type).toBe('classification');
    expect(c.options).toEqual(['Mutual', 'One-way', 'None']);
  });
  it('uses the model answer (mock) with a heuristic fallback', async () => {
    setLLMForTesting(new MockProvider());
    setUsageSinkForTesting(async () => undefined);
    try {
      const s = await suggestColumnType({ workspaceId: '00000000-0000-0000-0000-000000000000', prompt: 'How long does the agreement last?' });
      expect(s.type).toBe('duration');
    } finally {
      setLLMForTesting(null);
      setUsageSinkForTesting(null);
    }
  });
});

describe('table action plans', () => {
  const columns = [{ id: '1', title: 'Governing law' }, { id: '2', title: 'Risk' }, { id: '3', title: 'Notes' }];
  it('parses simple instructions into validated operations', () => {
    const plan = heuristicTableActions(
      'Add a column for renewal notice period; remove the Notes column; flag Risk red where Governing law is Texas; set Notes to Checked where Risk is High; assign rows where Governing law is Texas to kim@example.com; remove rows whose name contains draft; reclassify Risk as Low, Medium, High',
      columns,
    );
    expect(TableActionPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.operations.map((o) => o.op)).toEqual(['add_column', 'remove_column', 'flag_cells', 'bulk_edit_cells', 'assign_rows', 'remove_rows', 'reclassify']);
    const add = plan.operations[0]!;
    expect(add.op === 'add_column' && add.column.type).toBe('duration');
    expect(plan.operations[2]).toEqual({ op: 'flag_cells', column: 'Risk', flag: 'red', where: { column: 'Governing law', equals: 'Texas' } });
    expect(plan.operations[5]).toEqual({ op: 'remove_rows', where: { fileNameContains: 'draft' } });
    for (const op of plan.operations) expect(describeTableOperation(op).length).toBeGreaterThan(5);
  });
  it('drops invalid operations with a warning', () => {
    const v = validateTablePlan({
      summary: 'x',
      operations: [{ op: 'drop_table' }, { op: 'remove_column', column: 'Notes' }, { op: 'flag_cells', column: 'Risk', flag: 'pink' }, { op: 'remove_rows', where: { sql: '1=1' } }],
    });
    expect(v.operations).toEqual([{ op: 'remove_column', column: 'Notes' }]);
    expect(v.warnings).toHaveLength(3);
    expect(validateTablePlan('nonsense').warnings[0]).toMatch(/No table change/);
  });
});
