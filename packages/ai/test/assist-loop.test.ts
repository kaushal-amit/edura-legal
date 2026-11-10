import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@edura/shared';
import { runAssistLoop, type LoopTool } from '../src/assist/loop.js';
import { buildCitations, CitationRegistry, formatCitable, lexicalVerdict } from '../src/citations.js';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatRequest } from '../src/llm/types.js';

const CORPUS = [
  { chunkId: 'c1', fileId: 'f1', fileName: 'MSA.pdf', page: 4, section: '12 Liability', text: 'The aggregate liability of the Supplier under this Agreement shall not exceed USD 2,000,000. Neither party is liable for indirect losses.' },
  { chunkId: 'c2', fileId: 'f1', fileName: 'MSA.pdf', page: 7, section: '18 Governing Law', text: 'This Agreement is governed by the laws of the State of New York.' },
  { chunkId: 'c3', fileId: 'f2', fileName: 'NDA.pdf', page: 1, section: '2 Term', text: 'The confidentiality obligations survive for three years after termination.' },
];

/** Fake retrieval tools: search_documents over CORPUS and a fake knowledge source. */
function fakeTools(registry: CitationRegistry, calls: string[]): LoopTool[] {
  return [
    {
      def: { name: 'search_documents', description: 'search', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
      label: (i) => `Searching documents for "${String(i.query)}"`,
      async run(input) {
        calls.push(`search_documents:${String(input.query)}`);
        const items = CORPUS.map((c) => registry.addChunk(c));
        return { content: items.map((i) => formatCitable(i)).join('\n\n'), summary: `${items.length} passages`, count: items.length };
      },
    },
    {
      def: { name: 'search_source', description: 'source', input_schema: { type: 'object', properties: { source: { type: 'string' }, query: { type: 'string' } }, required: ['source', 'query'] } },
      label: (i) => `Searching ${String(i.source)}`,
      async run(input) {
        calls.push(`search_source:${String(input.source)}`);
        const it = registry.addSnippet({ snippetId: 'snip-1', sourceId: 'ecfr', title: '17 CFR 240.10b-5', url: 'https://www.ecfr.gov/current/title-17/section-240.10b-5', text: 'It shall be unlawful for any person to employ any device, scheme, or artifice to defraud.' });
        return { content: formatCitable(it), summary: '1 result', count: 1 };
      },
    },
  ];
}

function setup(mode: 'auto' | 'answer' | 'draft' | 'plan', query: string, opts: { onPlan?: boolean } = {}) {
  const registry = new CitationRegistry();
  const calls: string[] = [];
  const events: StreamEvent[] = [];
  const mock = new MockProvider();
  const requests: ChatRequest[] = [];
  return {
    registry, calls, events, requests,
    run: () => runAssistLoop({
      tier: 'standard', model: 'claude-sonnet-5-5', system: 'sys', systemDynamic: 'dyn',
      history: [{ role: 'user', content: query }],
      tools: fakeTools(registry, calls), registry, emit: (e) => events.push(e), mode,
      call: (req) => { requests.push(req); return mock.chat(req); },
      onPlan: opts.onPlan ? async (plan) => ({ runId: 'run-1', steps: plan.steps.map((s, i) => ({ id: `s${i + 1}`, title: s.title, detail: s.detail, kind: s.kind, status: 'pending' as const })) }) : undefined,
      mock: { query, sources: ['ecfr'] },
    }),
  };
}

describe('runAssistLoop with the mock provider', () => {
  it('searches, then answers citing only retrieved items', async () => {
    const t = setup('auto', 'What is the liability cap in the MSA?');
    const res = await t.run();
    expect(t.calls).toEqual(['search_documents:What is the liability cap in the MSA?', 'search_source:ecfr']);
    expect(res.kind).toBe('answer');
    expect(res.content.startsWith('(mock) ')).toBe(true);
    expect(res.steps.map((s) => s.tool)).toEqual(['search_documents', 'search_source']);

    const types = t.events.map((e) => e.type);
    expect(types.slice(0, 2)).toEqual(['tool.call', 'tool.call']);
    expect(types.filter((x) => x === 'tool.result')).toHaveLength(2);
    expect(types).toContain('text.delta');
    expect(types[types.length - 1]).toBe('output.kind');
    // streamed text equals the final content
    const streamed = t.events.filter((e) => e.type === 'text.delta').map((e) => (e as { text: string }).text).join('');
    expect(streamed.trim()).toBe(res.content);

    const build = buildCitations(res.content, t.registry);
    expect(build.citations.length).toBeGreaterThan(0);
    for (const c of build.citations) {
      expect(t.registry.has(c.index)).toBe(true);
      expect(t.registry.get(c.index)!.text).toContain(c.quote);
      expect(lexicalVerdict((build.claims.get(c.index) ?? []).join(' '), c.quote)).not.toBe('unsupported');
    }
    // the liability chunk is the best match and is cited
    expect(build.citations.some((c) => c.target.kind === 'file' && c.target.chunkId === 'c1')).toBe(true);
    // tool results were passed back in a single user message
    const toolMsg = t.requests[1]!.messages.find((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'))!;
    expect((toolMsg.content as { type: string }[]).filter((b) => b.type === 'tool_result')).toHaveLength(2);
  });

  it('produces a draft with draft.delta events when asked to draft', async () => {
    const t = setup('auto', 'Draft a memo on the liability cap in the MSA');
    const res = await t.run();
    expect(res.kind).toBe('draft');
    expect(res.draftTitle).toBeTruthy();
    expect(res.draft).toContain('# ');
    expect(res.draft).toMatch(/\[\[c:\d+\]\]/);
    expect(t.events.some((e) => e.type === 'output.kind' && e.kind === 'draft')).toBe(true);
    const draftStream = t.events.filter((e) => e.type === 'draft.delta').map((e) => (e as { markdown: string }).markdown).join('');
    expect(draftStream.trim()).toBe(res.draft);
    expect(res.steps.some((s) => s.tool === 'start_draft')).toBe(true);
  });

  it('answer mode never offers start_draft or propose_plan', async () => {
    const t = setup('answer', 'Draft a memo on governing law', { onPlan: true });
    const res = await t.run();
    expect(res.kind).toBe('answer');
    expect(t.requests[0]!.tools!.map((x) => x.name)).toEqual(['search_documents', 'search_source']);
  });

  it('proposes a plan via propose_plan in auto mode', async () => {
    const t = setup('auto', 'Run a due diligence review of these contracts', { onPlan: true });
    const res = await t.run();
    expect(res.kind).toBe('plan');
    expect(res.agentRunId).toBe('run-1');
    expect(res.plan!.length).toBeGreaterThanOrEqual(3);
    expect(res.plan!.length).toBeLessThanOrEqual(5);
    expect(t.events.some((e) => e.type === 'plan.proposed' && e.runId === 'run-1')).toBe(true);
    expect(res.content).toContain('Proposed plan');
  });

  it('says sources are insufficient when nothing is retrieved', async () => {
    const registry = new CitationRegistry();
    const events: StreamEvent[] = [];
    const mock = new MockProvider();
    const res = await runAssistLoop({
      tier: 'standard', model: 'm', system: 's', history: [{ role: 'user', content: 'What is the notice period?' }],
      tools: [], registry, emit: (e) => events.push(e), mode: 'answer', call: (r) => mock.chat(r), mock: { query: 'What is the notice period?' },
    });
    expect(res.content).toMatch(/insufficient/);
    expect(res.content).not.toMatch(/\[\[c:/);
  });

  it('enforces the tool budget', async () => {
    const registry = new CitationRegistry();
    let n = 0;
    const greedy = {
      name: 'mock' as const,
      async chat(req: ChatRequest) {
        n++;
        return { content: [{ type: 'tool_use' as const, id: `t${n}`, name: 'search_documents', input: { query: 'x' } }], text: '', toolUses: [{ id: `t${n}`, name: 'search_documents', input: { query: 'x' } }], stopReason: 'tool_use' as const, usage: { inputTokens: 1, outputTokens: 1 }, model: req.model };
      },
    };
    const calls: string[] = [];
    const res = await runAssistLoop({
      tier: 'standard', model: 'm', system: 's', history: [{ role: 'user', content: 'q' }],
      tools: fakeTools(registry, calls), registry, emit: () => undefined, mode: 'answer', call: (r) => greedy.chat(r), maxRounds: 3,
    });
    expect(calls.length).toBe(3);
    expect(n).toBe(5); // 3 real rounds + 2 refused over-budget rounds
    expect(res.kind).toBe('answer');
  });
});
