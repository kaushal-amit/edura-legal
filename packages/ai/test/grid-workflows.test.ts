import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionSchema } from '@edura/shared';
import { mockCellValue, MockProvider } from '../src/llm/mock.js';
import { workflowToPlan, normalisePlanSteps } from '../src/agents/plan.js';
import { SYSTEM_WORKFLOWS } from '../src/workflows.js';
import { normalizeCellValue, parseColumns } from '../src/grid.js';

describe('grid helpers', () => {
  it('normalises values by column type', () => {
    expect(normalizeCellValue('yes_no', 'yes, see clause 4')).toBe('Yes');
    expect(normalizeCellValue('yes_no', 'No.')).toBe('No');
    expect(normalizeCellValue('date', 'March 5, 2024')).toBe('2024-03-05');
    expect(normalizeCellValue('date', '5th March 2024')).toBe('2024-03-05');
    expect(normalizeCellValue('date', '03/05/2024')).toBe('2024-03-05');
    expect(normalizeCellValue('number', '1,250 days')).toBe('1250');
    expect(normalizeCellValue('classification', 'mutual', ['Mutual', 'One-way'])).toBe('Mutual');
    expect(normalizeCellValue('list', '- Acme Inc\n- Beta LLC')).toBe('Acme Inc; Beta LLC');
    expect(normalizeCellValue('text', 'Not stated')).toBeNull();
    expect(normalizeCellValue('text', 'Delaware [[c:2]]')).toBe('Delaware');
    expect(normalizeCellValue('currency', null)).toBeNull();
  });

  it('parses proposed columns and rejects junk', () => {
    const cols = parseColumns('```json\n[{"title":"Term","prompt":"How long?","type":"text"},{"title":"Type","prompt":"Which?","type":"classification","options":["A","B"]},{"title":"","prompt":""}]\n```');
    expect(cols).toHaveLength(2);
    expect(cols[1]).toMatchObject({ type: 'classification', options: ['A', 'B'] });
    expect(parseColumns('no json').length).toBeGreaterThanOrEqual(2);
  });

  it('mock cell values are type-aware and cite the best passage', () => {
    const passages = [
      { index: 1, text: 'Payment terms are net 30.' },
      { index: 2, text: 'This Supply Agreement is effective as of January 15, 2023 and the Supplier liability cap is USD 500,000.' },
    ];
    const date = mockCellValue({ type: 'date', title: 'Effective date', prompt: 'What is the effective date?' }, passages);
    expect(date.value).toBe('2023-01-15');
    expect(date.rationale).toContain('[[c:2]]');
    expect(date.rationale.startsWith('(mock) ')).toBe(true);
    expect(mockCellValue({ type: 'currency', title: 'Liability cap', prompt: 'What is the liability cap?' }, passages).value).toBe('USD 500,000');
    expect(mockCellValue({ type: 'yes_no', title: 'Liability cap', prompt: 'Is liability capped?' }, passages).value).toBe('Yes');
    expect(mockCellValue({ type: 'classification', title: 'Type', prompt: 'Type?', options: ['Lease', 'Supply agreement'] }, passages).value).toBe('Supply agreement');
    expect(mockCellValue({ type: 'classification', title: 'Type', prompt: 'Type?', options: ['NDA', 'MSA', 'Other'] }, [{ index: 1, text: 'This Master Services Agreement is made between A and B.' }]).value).toBe('MSA');
    expect(mockCellValue({ type: 'text', title: 'x', prompt: 'y' }, []).value).toBeNull();
  });

  it('mock provider proposes 4-8 valid columns', async () => {
    const res = await new MockProvider().chat({ task: 'grid_columns', tier: 'fast', model: 'm', system: '', messages: [{ role: 'user', content: 'docs' }], mock: { goal: 'privacy review' } });
    const cols = parseColumns(res.text);
    expect(cols.length).toBeGreaterThanOrEqual(4);
    expect(cols.length).toBeLessThanOrEqual(8);
  });
});

describe('workflows', () => {
  it('ships at least 8 valid system workflows with unique step ids', () => {
    expect(SYSTEM_WORKFLOWS.length).toBeGreaterThanOrEqual(8);
    const names = SYSTEM_WORKFLOWS.map((w) => w.name);
    expect(new Set(names).size).toBe(names.length);
    for (const w of SYSTEM_WORKFLOWS) {
      expect(WorkflowDefinitionSchema.safeParse(w.definition).success).toBe(true);
      const ids = w.definition.steps.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
    const required = ['NDA', 'MSA', 'Due Diligence', 'Contract Summary', 'Memo', 'Deposition', 'Regulatory', 'Client Alert'];
    for (const r of required) expect(names.some((n) => n.toLowerCase().includes(r.toLowerCase()))).toBe(true);
  });

  it('maps workflow steps to plan steps (inputs provided => input, else ask_user)', () => {
    const nda = SYSTEM_WORKFLOWS.find((w) => w.name === 'NDA Review')!;
    const plan = workflowToPlan(nda.definition, {});
    expect(plan.map((p) => p.kind)).toEqual(['ask_user', 'grid', 'analyze', 'draft']);
    expect(workflowToPlan(nda.definition, { perspective: 'recipient' })[0]!.kind).toBe('input');
  });

  it('mock workflow drafts validate', async () => {
    const res = await new MockProvider().chat({ task: 'workflow_draft', tier: 'deep', model: 'm', system: '', messages: [{ role: 'user', content: 'Review supplier contracts for GDPR compliance' }] });
    expect(WorkflowDefinitionSchema.safeParse(JSON.parse(res.text)).success).toBe(true);
  });

  it('normalises plan steps', () => {
    const steps = normalisePlanSteps([{ title: 'A', kind: 'RETRIEVE' }, { title: 'B', kind: 'weird' }]);
    expect(steps).toEqual([
      { id: 's1', title: 'A', detail: undefined, kind: 'retrieve', status: 'pending' },
      { id: 's2', title: 'B', detail: undefined, kind: 'analyze', status: 'pending' },
    ]);
  });
});
