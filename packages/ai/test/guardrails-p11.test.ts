// Phase 11 — B5: guardrail validators, the warn / retry / block policy, configuration merging, the judges' mock
// heuristics and the simulation summary. Pure functions: no database or model needed.
import { describe, expect, it } from 'vitest';
import { GuardrailConfigSchema, type GuardrailConfig, type GuardrailValidator } from '@edura/shared';
import {
  decideGuardrails, guardOutput, guardrailFeedback, mergeGuardrails, overallGuardrailStatus, type SourcedValidator,
} from '../src/guardrails/engine.js';
import { compileBannedPattern, factualStatements, runValidator, type ValidatorContext } from '../src/guardrails/validators.js';
import { mockCaseJudgement, mockCriteriaScore } from '../src/guardrails/judge.js';
import { summarizeSimulation } from '../src/guardrails/simulation.js';

const v = <K extends GuardrailValidator['kind']>(kind: K, extra: Record<string, unknown> = {}, policy: GuardrailValidator['policy'] = 'warn'): GuardrailValidator =>
  GuardrailConfigSchema.parse({ validators: [{ id: `${kind}-1`, kind, policy, ...extra }] }).validators[0]!;
const ctx = (text: string, extra: Partial<ValidatorContext> = {}): ValidatorContext => ({ text, ...extra });

const CITED = [
  '# Liability review',
  '',
  '## Liability',
  '- The supplier liability is capped at the fees paid in the prior twelve months. [[c:1]]',
  '- Indirect and consequential losses are excluded for both parties under clause nine. [[c:2]]',
  '## Termination',
  '- Either party may terminate the agreement on ninety days written notice to the other. [[c:3]]',
].join('\n');

describe('citation coverage', () => {
  it('counts sentences of six words or more, and a trailing marker cites the sentence before it', () => {
    const st = factualStatements('The cap is twelve months of fees paid. [[c:1]]\nShort line.\n## Heading that is long enough to count\nWhat about the termination notice period here?');
    expect(st).toEqual([{ sentence: 'The cap is twelve months of fees paid.', cited: true }]);
  });
  it('passes at or above the threshold and fails below it with the uncited statements', async () => {
    expect((await runValidator(v('citation_coverage', { threshold: 1 }), ctx(CITED))).status).toBe('pass');
    const text = `${CITED}\n- The agreement also contains a broad confidentiality undertaking for five years.`;
    const r = await runValidator(v('citation_coverage', { threshold: 0.9 }), ctx(text));
    expect(r.status).toBe('fail');
    expect(r.metric).toBeCloseTo(0.75);
    expect(r.details?.[0]).toMatch(/confidentiality undertaking/);
  });
  it('ignores "not found" notes, questions and code', async () => {
    const r = await runValidator(v('citation_coverage', { threshold: 1 }), ctx('Nothing about governing law was found in the documents provided.\n```\nconst a = "some code that has many words in it";\n```'));
    expect(r.status).toBe('pass');
  });
});

describe('unsupported citations', () => {
  it('uses the citation verifier and fails above the allowed number', async () => {
    const verify = async () => ({ total: 3, unsupported: ['Claim A is unsupported.'], partial: ['Claim B is partly supported.'] });
    expect((await runValidator(v('unsupported_citations'), ctx(CITED, { verify }))).status).toBe('fail');
    expect((await runValidator(v('unsupported_citations', { maxUnsupported: 1 }), ctx(CITED, { verify }))).status).toBe('pass');
    expect((await runValidator(v('unsupported_citations', { maxUnsupported: 1, countPartial: true }), ctx(CITED, { verify }))).status).toBe('fail');
  });
  it('passes without citations and is skipped without a verifier', async () => {
    expect((await runValidator(v('unsupported_citations'), ctx('No citations here at all in this text.'))).status).toBe('pass');
    expect((await runValidator(v('unsupported_citations'), ctx(CITED))).status).toBe('skipped');
  });
});

describe('PII (DLP engine)', () => {
  it('reports counts per detector, never the values', async () => {
    const r = await runValidator(v('pii'), ctx('Contact jane.doe@example.com or call +44 20 7946 0958 about the claim.'));
    expect(r.status).toBe('fail');
    expect(JSON.stringify(r)).not.toContain('jane.doe@example.com');
    expect(r.details).toEqual(expect.arrayContaining([expect.stringMatching(/^email: 1$/)]));
  });
  it('uses the workspace rules when given (allow list respected), and the validator detectors when set', async () => {
    const text = 'Write to legal@acme.test for notices.';
    expect((await runValidator(v('pii'), ctx(text, { dlp: { detectors: ['email'], customPatterns: [], allowList: ['@acme.test'] } }))).status).toBe('pass');
    expect((await runValidator(v('pii', { detectors: ['phone'] }), ctx(text))).status).toBe('pass');
    expect((await runValidator(v('pii'), ctx('No personal data in this sentence at all.'))).status).toBe('pass');
  });
});

describe('required sections, length, banned phrases', () => {
  it('finds headings and bold labels; adds the output-template headings', async () => {
    expect((await runValidator(v('required_sections', { sections: ['Liability', 'termination'] }), ctx(CITED))).status).toBe('pass');
    const r = await runValidator(v('required_sections', { sections: ['Liability'] }), ctx(CITED, { template: '## Liability\n## Recommendations' }));
    expect(r.status).toBe('fail');
    expect(r.details).toEqual(['Recommendations']);
    expect((await runValidator(v('required_sections', { sections: [], fromTemplate: false }), ctx(CITED, { template: '## X' }))).status).toBe('pass');
  });
  it('checks word limits (markers do not count)', async () => {
    expect((await runValidator(v('length', { maxWords: 10 }), ctx(CITED))).status).toBe('fail');
    expect((await runValidator(v('length', { minWords: 10, maxWords: 200 }), ctx(CITED))).status).toBe('pass');
    expect((await runValidator(v('length', { minWords: 500 }), ctx(CITED))).status).toBe('fail');
  });
  it('matches phrases case-insensitively and regular expressions; rejects bad patterns', async () => {
    const r = await runValidator(v('banned_phrases', { phrases: ['TWELVE MONTHS'], patterns: ['ninety\\s+days'] }), ctx(CITED));
    expect(r.status).toBe('fail');
    expect(r.metric).toBe(2);
    expect((await runValidator(v('banned_phrases', { phrases: ['guarantee'] }), ctx(CITED))).status).toBe('pass');
    expect(compileBannedPattern('(')).toBeNull();
    expect(compileBannedPattern('a*')).toBeNull(); // matches empty text
    expect(compileBannedPattern('x'.repeat(301))).toBeNull();
  });
});

describe('LLM judge', () => {
  it('passes at or above the minimum score; skipped without a judge', async () => {
    const judge = async () => ({ score: 2, reasoning: 'Misses the termination analysis.' });
    const r = await runValidator(v('llm_judge', { criteria: 'Covers liability and termination', minScore: 3 }), ctx(CITED, { judge }));
    expect(r).toMatchObject({ status: 'fail', metric: 2, details: ['Misses the termination analysis.'] });
    expect((await runValidator(v('llm_judge', { criteria: 'Covers liability', minScore: 2 }), ctx(CITED, { judge }))).status).toBe('pass');
    expect((await runValidator(v('llm_judge', { criteria: 'Covers liability' }), ctx(CITED))).status).toBe('skipped');
  });
  it('turns a judge failure into an error result (which never blocks)', async () => {
    const r = await runValidator(v('llm_judge', { criteria: 'Covers liability' }, 'block'), ctx(CITED, { judge: async () => { throw new Error('model down'); } }));
    expect(r.status).toBe('error');
    expect(decideGuardrails([r], 1).outcome).toBe('pass');
  });
  it('mock heuristics are deterministic', () => {
    expect(mockCriteriaScore('liability termination', 'liability and termination are covered')).toBe(5);
    expect(mockCriteriaScore('liability termination indemnity insurance', 'nothing relevant')).toBe(2);
    expect(mockCaseJudgement(['Liability is capped at twelve months of fees', 'Governing law is Ruritania'], CITED, '').met).toEqual([true, false]);
    expect(mockCaseJudgement(['anything'], '', '').score).toBe(1);
  });
});

describe('policy: warn / retry / block', () => {
  const fail = (policy: GuardrailValidator['policy']) => ({ validatorId: policy, kind: 'length' as const, policy, status: 'fail' as const, message: 'too long' });
  const pass = { validatorId: 'ok', kind: 'length' as const, policy: 'block' as const, status: 'pass' as const, message: 'ok' };
  it('decides block > retry (first attempt only) > warn > pass', () => {
    expect(decideGuardrails([pass], 1)).toEqual({ outcome: 'pass', status: 'pass' });
    expect(decideGuardrails([pass, fail('warn')], 1)).toEqual({ outcome: 'warn', status: 'warn' });
    expect(decideGuardrails([fail('retry')], 1)).toEqual({ outcome: 'retry', status: 'warn' });
    expect(decideGuardrails([fail('retry')], 2)).toEqual({ outcome: 'warn', status: 'warn' });
    expect(decideGuardrails([fail('retry'), fail('block')], 1)).toEqual({ outcome: 'block', status: 'fail' });
  });

  const banned = (policy: GuardrailValidator['policy']): SourcedValidator => ({ ...v('banned_phrases', { phrases: ['draft only'] }, policy), source: 'target' });

  it('warn: accepts the output and records one evaluation', async () => {
    const r = await guardOutput({ validators: [banned('warn')], context: (t) => ctx(t), produce: async () => ({ value: 1, text: 'This is a draft only answer.' }) });
    expect(r.value).toBe(1);
    expect(r.evaluations.map((e) => e.outcome)).toEqual(['warn']);
  });

  it('retry: runs the step once more with feedback; a fixed answer passes', async () => {
    const feedbacks: (string | null)[] = [];
    const r = await guardOutput({
      validators: [banned('retry')], context: (t) => ctx(t),
      produce: async (feedback, attempt) => { feedbacks.push(feedback); return { value: attempt, text: attempt === 1 ? 'A draft only answer.' : 'A final answer.' }; },
    });
    expect(r.value).toBe(2);
    expect(r.evaluations.map((e) => [e.attempt, e.outcome])).toEqual([[1, 'retry'], [2, 'pass']]);
    expect(feedbacks[0]).toBeNull();
    expect(feedbacks[1]).toMatch(/banned phrases: 1 banned phrase used/);
    expect(overallGuardrailStatus(r.evaluations.map((e) => ({ planStepId: 's1', status: e.status, attempt: e.attempt })))).toBe('pass');
  });

  it('retry: retries only once, then flags the output (warn)', async () => {
    let calls = 0;
    const r = await guardOutput({ validators: [banned('retry')], context: (t) => ctx(t), produce: async () => { calls++; return { value: calls, text: 'Still a draft only answer.' }; } });
    expect(calls).toBe(2);
    expect(r.final).toMatchObject({ attempt: 2, outcome: 'warn', status: 'warn' });
  });

  it('block: fails the step without a retry', async () => {
    let calls = 0;
    const r = await guardOutput({ validators: [banned('block')], context: (t) => ctx(t), produce: async () => { calls++; return { value: 1, text: 'draft only' }; } });
    expect(calls).toBe(1);
    expect(r.final).toMatchObject({ outcome: 'block', status: 'fail' });
  });

  it('nothing to check (the step failed): no evaluation', async () => {
    const r = await guardOutput({ validators: [banned('block')], context: (t) => ctx(t), produce: async () => null });
    expect(r.evaluations).toEqual([]);
    expect(r.value).toBeNull();
  });

  it('feedback lists the failed checks and their details', () => {
    const text = guardrailFeedback([{ ...fail('retry'), kind: 'required_sections', message: '1 of 2 required sections missing', details: ['Recommendations'] }]);
    expect(text).toMatch(/required sections: 1 of 2 required sections missing \(Recommendations\)/);
  });
});

describe('configuration merging', () => {
  const cfg = (c: Partial<GuardrailConfig> & { validators?: unknown[] }) => GuardrailConfigSchema.parse(c);
  const defaults = cfg({ scope: 'every_step', validators: [{ id: 'cite', kind: 'citation_coverage', threshold: 0.8 }, { id: 'pii', kind: 'pii', policy: 'block' }] });
  it('applies the defaults when the target has no configuration', () => {
    const m = mergeGuardrails(defaults, null);
    expect(m.scope).toBe('every_step');
    expect(m.validators.map((x) => [x.id, x.source])).toEqual([['cite', 'workspace'], ['pii', 'workspace']]);
  });
  it('lets the target override a default by id, add its own, or opt out', () => {
    const own = cfg({ scope: 'deliverable', validators: [{ id: 'cite', kind: 'citation_coverage', threshold: 1, policy: 'retry' }, { id: 'len', kind: 'length', maxWords: 900 }] });
    const m = mergeGuardrails(defaults, own);
    expect(m.scope).toBe('deliverable');
    expect(m.validators.map((x) => [x.id, x.source, x.policy])).toEqual([['pii', 'workspace', 'block'], ['cite', 'target', 'retry'], ['len', 'target', 'warn']]);
    expect(mergeGuardrails(defaults, { ...own, inheritDefaults: false }).validators.map((x) => x.id)).toEqual(['cite', 'len']);
    expect(mergeGuardrails(defaults, { ...own, enabled: false }).validators).toEqual([]);
  });
  it('drops disabled validators and a disabled defaults configuration', () => {
    expect(mergeGuardrails({ ...defaults, enabled: false }, null).validators).toEqual([]);
    const own = cfg({ validators: [{ id: 'len', kind: 'length', maxWords: 10, enabled: false }] });
    expect(mergeGuardrails(null, own).validators).toEqual([]);
  });
  it('rejects duplicate validator ids', () => {
    expect(GuardrailConfigSchema.safeParse({ validators: [{ id: 'a', kind: 'pii' }, { id: 'a', kind: 'pii' }] }).success).toBe(false);
  });
});

describe('simulation summary', () => {
  it('computes pass rate, average score and credits per version', () => {
    const rows = [
      { version: 2, status: 'passed' as const, score: 5, credits: 1.5 },
      { version: 2, status: 'failed' as const, score: 2, credits: 1 },
      { version: 1, status: 'passed' as const, score: 4, credits: 0.5 },
      { version: 1, status: 'error' as const, score: null, credits: 0 },
    ];
    const s = summarizeSimulation(rows, [2, 1], { 2: 'draft', 1: 'published' });
    expect(s.versions[0]).toMatchObject({ version: 2, label: 'draft', passed: 1, failed: 1, passRate: 0.5, avgScore: 3.5, credits: 2.5 });
    expect(s.versions[1]).toMatchObject({ version: 1, label: 'published', passed: 1, errors: 1, passRate: 0.5, avgScore: 4 });
    expect(s.credits).toBe(3);
    expect(s.costUsd).toBe(0.03);
  });
});
