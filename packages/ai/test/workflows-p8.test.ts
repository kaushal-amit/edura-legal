// Phase 8 — F: unit tests for the workflow builder additions (schema compatibility, branch rules, retry policy, plan
// mapping, conversational proposals and their diffs).
import { describe, expect, it } from 'vitest';
import {
  CustomAgentConfigSchema, DEFAULT_RETRY_POLICY, WorkflowDefinitionSchema, diffAgentConfigs, diffWorkflowDefinitions, evaluateBranchRule, retryDelay,
  type WorkflowDefinition,
} from '@edura/shared';
import { workflowToPlan } from '../src/agents/plan.js';
import { SYSTEM_WORKFLOWS } from '../src/workflows.js';
import { mockAgentProposal, mockWorkflowProposal } from '../src/workflows-p8/proposals.js';
import { TransientStepError, isTransientError, resolveRetryPolicy, withRetry } from '../src/workflows-p8/retry.js';

const NEW_DEF = {
  steps: [
    { id: 'facts', type: 'input', title: 'Facts', prompt: 'Describe the facts' },
    { id: 'law', type: 'deep_analysis', title: 'Research', question: '{{inputs.facts}}', sources: ['eurlex'], maxSearches: 4 },
    { id: 'gate', type: 'branch', title: 'Litigation risk?', condition: { mode: 'rule', stepId: 'law', operator: 'contains', value: 'litigation' }, ifTrue: ['memo'], ifFalse: ['note'] },
    { id: 'memo', type: 'draft', title: 'Memo', prompt: 'Write a memo', optional: true },
    { id: 'note', type: 'draft', title: 'Short note', prompt: 'Write a note' },
    { id: 'crm', type: 'connector', title: 'Log in CRM', connectorId: '00000000-0000-4000-8000-000000000001', tool: 'create_note', arguments: { body: '{{steps.memo}}' } },
    { id: 'save', type: 'file_output', title: 'Save', format: 'pdf', fromStepId: 'memo' },
    { id: 'edit', type: 'office_edit', title: 'Update the tracker', instructions: 'Set the status to Reviewed' },
  ],
  retry: { maxAttempts: 4, backoffMs: 10 },
};

describe('workflow definitions', () => {
  it('still parse every built-in (Phase 1-7) workflow unchanged', () => {
    for (const w of SYSTEM_WORKFLOWS) {
      const parsed = WorkflowDefinitionSchema.parse(w.definition);
      expect(parsed.steps.map((s) => s.type)).toEqual(w.definition.steps.map((s) => s.type));
      expect(parsed.retry).toBeUndefined();
    }
  });
  it('parse the new step types with defaults, and map them to plan kinds (optional kept)', () => {
    const def = WorkflowDefinitionSchema.parse(NEW_DEF);
    expect(def.retry).toMatchObject({ maxAttempts: 4, backoffMs: 10, multiplier: 2 });
    const save = def.steps.find((s) => s.id === 'save');
    expect(save).toMatchObject({ type: 'file_output', saveTo: 'project', includeCitations: true });
    const plan = workflowToPlan(def, {});
    expect(plan.map((p) => p.kind)).toEqual(['ask_user', 'deep_analysis', 'branch', 'draft', 'draft', 'connector', 'file_output', 'edit_file']);
    expect(plan.find((p) => p.id === 'memo')?.optional).toBe(true);
    expect(plan.find((p) => p.id === 'note')?.optional).toBeUndefined();
  });
  it('reject malformed new steps', () => {
    expect(WorkflowDefinitionSchema.safeParse({ steps: [{ id: 'x', type: 'connector', title: 'x', connectorId: 'nope', tool: 't' }] }).success).toBe(false);
    expect(WorkflowDefinitionSchema.safeParse({ steps: [{ id: 'x', type: 'file_output', title: 'x', format: 'doc' }] }).success).toBe(false);
  });
});

describe('branch rules', () => {
  const rule = (operator: string, value = '', caseSensitive = false) => ({ mode: 'rule' as const, stepId: 's', operator: operator as never, value, caseSensitive });
  it('evaluate deterministically', () => {
    expect(evaluateBranchRule(rule('contains', 'Change of Control'), 'a change of control clause').answer).toBe(true);
    expect(evaluateBranchRule(rule('contains', 'Change of Control', true), 'a change of control clause').answer).toBe(false);
    expect(evaluateBranchRule(rule('not_contains', 'indemnity'), 'liability cap').answer).toBe(true);
    expect(evaluateBranchRule(rule('equals', 'yes'), ' YES ').answer).toBe(true);
    expect(evaluateBranchRule(rule('matches', '\\bcap(ped)?\\b'), 'liability is capped').answer).toBe(true);
    expect(evaluateBranchRule(rule('matches', '('), 'x').answer).toBe(false);
    expect(evaluateBranchRule(rule('is_empty'), '  ').answer).toBe(true);
    expect(evaluateBranchRule(rule('greater_than', '1000000'), 'The cap is USD 2,500,000.').answer).toBe(true);
    expect(evaluateBranchRule(rule('less_than', '10'), 'no number').answer).toBe(false);
    expect(evaluateBranchRule(rule('not_empty'), 'x').reason).toContain('is not empty');
  });
});

describe('retry policy', () => {
  it('classifies transient errors', () => {
    expect(isTransientError(Object.assign(new Error('Overloaded'), { status: 529 }))).toBe(true);
    expect(isTransientError(Object.assign(new Error('rate'), { status: 429 }))).toBe(true);
    expect(isTransientError(Object.assign(new Error('bad request'), { status: 400 }))).toBe(false);
    expect(isTransientError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isTransientError(new Error('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }))).toBe(true);
    expect(isTransientError(new TransientStepError('connector down'))).toBe(true);
    expect(isTransientError(new Error('Invalid input'))).toBe(false);
  });
  it('backs off exponentially within bounds', () => {
    expect(retryDelay(DEFAULT_RETRY_POLICY, 1)).toBe(2000);
    expect(retryDelay(DEFAULT_RETRY_POLICY, 2)).toBe(4000);
    expect(retryDelay({ ...DEFAULT_RETRY_POLICY, maxBackoffMs: 5000 }, 5)).toBe(5000);
    expect(resolveRetryPolicy({ maxAttempts: 2 }).maxAttempts).toBe(2);
    expect(resolveRetryPolicy({ maxAttempts: 99 }).maxAttempts).toBe(DEFAULT_RETRY_POLICY.maxAttempts);
  });
  it('retries transient failures, records attempts, and gives up on permanent ones', async () => {
    let n = 0;
    const seen: number[] = [];
    const r = await withRetry({ ...DEFAULT_RETRY_POLICY, backoffMs: 1 }, async () => {
      if (++n < 3) throw Object.assign(new Error('overloaded'), { status: 529 });
      return 'ok';
    }, { onRetry: (a) => { seen.push(a.attempt); } });
    expect(r.value).toBe('ok');
    expect(r.attempts.map((a) => a.attempt)).toEqual([1, 2]);
    expect(seen).toEqual([1, 2]);
    let m = 0;
    const err = await withRetry({ ...DEFAULT_RETRY_POLICY, backoffMs: 1 }, async () => { m++; throw new Error('Invalid clause id'); }).catch((e) => e);
    expect(m).toBe(1);
    expect(err.attempts).toHaveLength(1);
    let k = 0;
    const exhausted = await withRetry({ ...DEFAULT_RETRY_POLICY, maxAttempts: 2, backoffMs: 1 }, async () => { k++; throw Object.assign(new Error('503'), { status: 503 }); }).catch((e) => e);
    expect(k).toBe(2);
    expect(exhausted.attempts.map((a: { transient: boolean }) => a.transient)).toEqual([true, true]);
  });
});

describe('conversational proposals', () => {
  const agent = CustomAgentConfigSchema.parse({ name: 'NDA reviewer', instructions: 'Review NDAs.' });
  it('edit an agent as asked and diff the fields', () => {
    const p = mockAgentProposal(agent, 'edit', 'Add a required input field "Counterparty name"', []);
    expect(p.config.inputs).toEqual([expect.objectContaining({ key: 'counterparty_name', label: 'Counterparty name', required: true })]);
    const diff = diffAgentConfigs(agent as never, p.config as never);
    expect(diff).toEqual([expect.objectContaining({ path: 'inputs.counterparty_name', change: 'added' })]);
    const renamed = mockAgentProposal(agent, 'edit', 'Rename it to "Mutual NDA reviewer"', []);
    expect(diffAgentConfigs(agent as never, renamed.config as never).map((d) => d.path)).toEqual(['name']);
  });
  it('improve an agent with recommendations', () => {
    const p = mockAgentProposal(agent, 'improve', '', [{ status: 'failed', error: 'boom', retries: 2, skipped: 0, failedSteps: ['Draft'], feedback: ['be shorter'] }]);
    expect(p.recommendations.filter((r) => r.applied).map((r) => r.title)).toEqual(['Make the instructions specific', 'Add an output template']);
    expect(p.recommendations.some((r) => !r.applied)).toBe(true);
    expect(p.config.outputTemplate).toContain('## Findings');
  });
  it('edit and improve a workflow, with a step-level diff', () => {
    const def: WorkflowDefinition = WorkflowDefinitionSchema.parse(SYSTEM_WORKFLOWS.find((w) => w.name === 'Contract Summary')!.definition);
    const withFile = mockWorkflowProposal(def, 'edit', 'Also save the output as a Word file', []);
    const added = withFile.definition.steps.at(-1)!;
    expect(added).toMatchObject({ type: 'file_output', format: 'docx', fromStepId: 'draft' });
    expect(diffWorkflowDefinitions(def as never, withFile.definition as never)).toEqual([expect.objectContaining({ change: 'added', path: `steps.${added.id}` })]);
    const improved = mockWorkflowProposal(def, 'improve', '', [{ status: 'failed', error: 'x', retries: 1, skipped: 0, failedSteps: [], feedback: [] }]);
    expect(WorkflowDefinitionSchema.safeParse(improved.definition).success).toBe(true);
    expect(improved.definition.steps.some((s) => s.type === 'checkpoint' && s.optional)).toBe(true);
    expect(improved.definition.retry?.maxAttempts).toBe(4);
    const diff = diffWorkflowDefinitions(def as never, improved.definition as never);
    expect(diff.map((d) => d.path).sort()).toEqual(['retry', 'steps.review']);
  });
});
