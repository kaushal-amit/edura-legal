// Phase 11 — Q2: functional QA fixes (workflow file types, plan input interpolation, per-step model tiers,
// citation renumbering, per-document retrieval coverage).
import { describe, expect, it } from 'vitest';
import { SUPPORTED_EXTENSIONS, renumberCitations, workflowPlannedTiers, workflowStepTier, type Citation } from '@edura/shared';
import { fillPlanInputs, workflowToPlan } from '../src/agents/plan.js';
import { selectCoverage } from '../src/assist/tools.js';
import { SYSTEM_WORKFLOWS } from '../src/workflows.js';

const cite = (index: number): Citation => ({
  index, quote: `q${index}`, verification: 'unchecked',
  target: { kind: 'file', fileId: `f${index}`, fileName: `f${index}.txt`, chunkId: `c${index}`, page: null, section: null },
}) as Citation;

describe('built-in workflows accept every Vault type', () => {
  it('lists every supported extension (including txt) on all system workflows', () => {
    for (const w of SYSTEM_WORKFLOWS) {
      expect(w.definition.acceptedFileTypes, w.name).toEqual(expect.arrayContaining([...SUPPORTED_EXTENSIONS]));
    }
    expect(SYSTEM_WORKFLOWS.find((w) => w.name === 'Contract Summary')!.definition.acceptedFileTypes).toContain('txt');
  });
});

describe('plan input interpolation', () => {
  it('fills known inputs, keeps unknown ones, flattens and caps values', () => {
    expect(fillPlanInputs('Find {{inputs.witness}} and {{ other }}', { witness: 'Jane\nDoe' })).toBe('Find Jane Doe and {{ other }}');
    expect(fillPlanInputs('{{inputs.a}}', { a: 'x'.repeat(500) }).length).toBe(200);
    // A substituted value is not scanned again.
    expect(fillPlanInputs('{{inputs.a}}', { a: '{{inputs.b}}', b: 'secret' })).toBe('{{inputs.b}}');
  });
  it('resolves {{inputs.witness}} in the workflow plan once the input is known', () => {
    const wf = SYSTEM_WORKFLOWS.find((w) => w.name === 'Deposition Outline')!;
    const before = workflowToPlan(wf.definition, {});
    expect(before.find((s) => s.id === 'docs')!.detail).toBe('{{inputs.witness}}');
    const after = workflowToPlan(wf.definition, { witness: 'M. Alvarez' });
    expect(after.find((s) => s.id === 'docs')!.detail).toBe('M. Alvarez');
  });
});

describe('workflow step model tiers', () => {
  it('uses the step tier for analysis and deep for drafting', () => {
    const wf = SYSTEM_WORKFLOWS.find((w) => w.name === 'Deposition Outline')!;
    expect(workflowStepTier(wf.definition.steps.find((s) => s.id === 'timeline')!)).toBe('standard');
    expect(workflowStepTier(wf.definition.steps.find((s) => s.id === 'draft')!)).toBe('deep');
    expect(workflowPlannedTiers(wf.definition)).toEqual(['deep', 'standard']);
  });
});

describe('renumberCitations', () => {
  it('numbers 1..n by first appearance and rewrites every text consistently', () => {
    const r = renumberCitations(['A [[c:6]] B [[c:7]] C [[c:5]] D [[c:8]] again [[c:6]]'], [cite(5), cite(6), cite(7), cite(8)]);
    expect(r.texts[0]).toBe('A [[c:1]] B [[c:2]] C [[c:3]] D [[c:4]] again [[c:1]]');
    expect(r.citations.map((c) => [c.index, (c.target as { fileId: string }).fileId])).toEqual([[1, 'f6'], [2, 'f7'], [3, 'f5'], [4, 'f8']]);
  });
  it('keeps uncited sources after the cited ones and drops markers without a citation', () => {
    const r = renumberCitations(['x [[c:9]] [[c:3]]', 'y [[c:2]]'], [cite(2), cite(3), cite(4)]);
    expect(r.texts).toEqual(['x  [[c:1]]', 'y [[c:2]]']);
    expect(r.citations.map((c) => (c.target as { fileId: string }).fileId)).toEqual(['f3', 'f2', 'f4']);
  });
});

describe('selectCoverage', () => {
  it('represents each document before repeating one', () => {
    const ranked = [
      { fileId: 'a', n: 1 }, { fileId: 'a', n: 2 }, { fileId: 'a', n: 3 }, { fileId: 'b', n: 4 }, { fileId: 'c', n: 5 }, { fileId: 'd', n: 6 },
    ];
    expect(selectCoverage(ranked, 5).map((c) => c.n)).toEqual([1, 4, 5, 6, 2]);
    expect(selectCoverage(ranked, 2).map((c) => c.n)).toEqual([1, 4]);
  });
});
