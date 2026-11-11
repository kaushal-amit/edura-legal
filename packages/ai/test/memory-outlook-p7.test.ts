import { describe, expect, it } from 'vitest';
import { heuristicAnalysis, similarMemory } from '../src/memory-p7.js';
import { heuristicTriage, validateTriage, type TriageTarget } from '../src/outlook-p7.js';

describe('memory heuristics (Phase 7 F5)', () => {
  it('suggests a durable preference only when the user states one', () => {
    const a = heuristicAnalysis({ question: 'Summarise the lease. Always use UK spelling in drafts.', answer: 'Summary.', memories: [] });
    expect(a.suggestion?.content).toBe('Always use UK spelling in drafts.');
    expect(a.suggestion?.category).toBe('style');
    expect(heuristicAnalysis({ question: 'Summarise the lease.', answer: 'Summary.', memories: [] }).suggestion).toBeNull();
  });

  it('marks memories whose wording shows up in the answer as applied (1-based)', () => {
    const memories = [{ content: 'Use UK spelling' }, { content: 'Governing law is Delaware' }];
    const a = heuristicAnalysis({ question: 'Draft a clause', answer: 'Here is the clause using UK spelling throughout.', memories });
    expect(a.applied).toEqual([1]);
  });

  it('detects near-duplicate memories', () => {
    expect(similarMemory('Use UK spelling.', 'always use uk spelling in drafts')).toBe(true);
    expect(similarMemory('Use UK spelling', 'Keep answers under 200 words')).toBe(false);
  });
});

describe('inbox triage classification (Phase 7 F4)', () => {
  const targets: TriageTarget[] = [
    { kind: 'matter', id: 'm1', name: 'Northwind acquisition', hint: 'Northwind Analytics 2026-014' },
    { kind: 'project', id: 'p1', name: 'Contoso employment disputes' },
  ];
  const threads = [
    { id: 't1', subject: 'Northwind: SPA comments', from: 'dana@northwind.example', snippet: 'Attached our comments on the acquisition' },
    { id: 't2', subject: 'Lunch on Friday?', from: 'x@y.example', snippet: 'Are you free' },
  ];

  it('matches by name and leaves the rest as none', () => {
    const r = heuristicTriage(threads, targets);
    expect(r[0]).toMatchObject({ threadId: 't1', kind: 'matter', targetId: 'm1' });
    expect(r[1]).toMatchObject({ kind: 'none', targetId: null });
  });

  it('drops ids the model invented', () => {
    const r = validateTriage({ results: [{ threadId: 't1', targetId: 'ghost', confidence: 'high', reason: 'x' }, { threadId: 't2', targetId: 'p1', confidence: 'weird', reason: 'y' }] }, threads, targets);
    expect(r[0]!.kind).toBe('none');
    expect(r[1]).toMatchObject({ kind: 'project', targetId: 'p1', confidence: 'low' });
  });
});
