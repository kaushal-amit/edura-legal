import { afterEach, describe, expect, it } from 'vitest';
import { parseCommentMentions, commentResourceLink } from '@edura/shared';
import { MockProvider, setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/index.js';
import {
  detectPracticeArea, draftMatterPlan, matterPlanJsonSchema, mockMatterPlan, normalizeMatterPlan, suggestMatterName,
} from '../src/matters/plan.js';
import { SYSTEM_WORKFLOWS } from '../src/workflows.js';

const NAMES = SYSTEM_WORKFLOWS.map((w) => w.name);

/** Walks a JSON schema and checks the structured-output rules (additionalProperties false, all required). */
function assertStrict(schema: Record<string, unknown>, path = '$'): void {
  if (schema.type === 'object') {
    expect(schema.additionalProperties, path).toBe(false);
    const props = Object.keys((schema.properties ?? {}) as object).sort();
    expect([...(schema.required as string[])].sort(), path).toEqual(props);
    for (const [k, v] of Object.entries(schema.properties as Record<string, Record<string, unknown>>)) assertStrict(v, `${path}.${k}`);
  }
  if (schema.type === 'array') assertStrict(schema.items as Record<string, unknown>, `${path}[]`);
  for (const alt of (schema.anyOf as Record<string, unknown>[] | undefined) ?? []) assertStrict(alt, path);
  for (const banned of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']) expect(schema[banned], `${path}.${banned}`).toBeUndefined();
}

describe('matter plan helpers', () => {
  afterEach(() => { setLLMForTesting(null); setUsageSinkForTesting(null); });

  it('detects the practice area by keywords', () => {
    expect(detectPracticeArea('Buyer-side due diligence for the acquisition of Beta Corp')).toBe('M&A');
    expect(detectPracticeArea('Defend a breach of contract lawsuit filed in Delaware court')).toBe('Litigation');
    expect(detectPracticeArea('Respond to an FTC civil investigative demand about data practices')).toBe('Regulatory');
    expect(detectPracticeArea('Negotiate a SaaS MSA with a new vendor')).toBe('Commercial');
    expect(detectPracticeArea('Something unusual')).toBe('General');
  });

  it('suggests a short matter name', () => {
    expect(suggestMatterName('acquisition of Beta Corp by Acme. More detail follows.')).toBe('Acquisition of Beta Corp by Acme');
    expect(suggestMatterName('one two three four five six seven eight nine ten').split(' ')).toHaveLength(8);
  });

  it('structured-output schema follows the strict rules and limits workflow names', () => {
    const schema = matterPlanJsonSchema(NAMES);
    assertStrict(schema);
    const wf = (((schema.properties as any).phases.items.properties.tasks.items.properties.workflowName) as any).anyOf[0];
    expect(wf.enum).toEqual(NAMES);
  });

  it('normalises plans: drops junk, fixes assignee types, keeps only allowed workflows', () => {
    const plan = normalizeMatterPlan({
      name: '  Project   Falcon ', practiceArea: 'M&A', summary: 's',
      phases: [
        { title: 'Diligence', tasks: [
          { title: 'Grid', assigneeType: 'agent', workflowName: 'due diligence review grid', reviewGate: true, dueOffsetDays: 9.6 },
          { title: 'Bogus wf', assigneeType: 'agent', workflowName: 'Rm -rf', reviewGate: false, dueOffsetDays: -4 },
          { title: '', assigneeType: 'user' },
          { title: 'Weird type', assigneeType: 'robot', workflowName: 'NDA Review' },
        ] },
        { title: '', tasks: [{ title: 'orphan' }] },
        'nonsense',
      ],
    }, NAMES, { name: 'Fallback', practiceArea: 'General' });
    expect(plan.name).toBe('Project Falcon');
    expect(plan.phases).toHaveLength(1);
    const [grid, bogus, weird] = plan.phases[0]!.tasks;
    expect(grid).toMatchObject({ id: 't1', workflowName: 'Due Diligence Review Grid', reviewGate: true, dueOffsetDays: 10, assigneeType: 'agent' });
    expect(bogus!.workflowName).toBeUndefined();
    expect(bogus!.dueOffsetDays).toBe(0);
    expect(weird).toMatchObject({ assigneeType: 'user' });
    expect(weird!.workflowName).toBeUndefined(); // only agent tasks carry workflows
    expect(normalizeMatterPlan(null, NAMES, { name: 'F', practiceArea: 'G' })).toMatchObject({ name: 'F', practiceArea: 'G', phases: [] });
  });

  it('mock plan is deterministic, derived from the input and uses real workflow names', () => {
    const d = 'Buyer-side due diligence on the acquisition of Beta Corp; review the NDA and the key customer leases.';
    const a = mockMatterPlan(d, undefined, NAMES);
    expect(mockMatterPlan(d, undefined, NAMES)).toEqual(a);
    expect(a.practiceArea).toBe('M&A');
    expect(a.summary.startsWith('(mock) ')).toBe(true);
    expect(a.summary).toContain('Beta Corp');
    const wfs = a.phases.flatMap((p) => p.tasks).map((t) => t.workflowName).filter(Boolean);
    expect(wfs).toContain('Due Diligence Review Grid');
    expect(wfs).toContain('NDA Review'); // named in the description
    expect(wfs).toContain('Lease Abstract');
    for (const w of wfs) expect(NAMES).toContain(w);
    expect(a.phases.flatMap((p) => p.tasks).some((t) => t.assigneeType === 'client')).toBe(true);
  });

  it('draftMatterPlan works end to end on the mock provider (task "matter", deep tier, jsonSchema)', async () => {
    const seen: ChatRequest[] = [];
    const mock = new MockProvider();
    const spy: LLMProvider = { name: 'mock', chat: (req: ChatRequest): Promise<ChatResponse> => { seen.push(req); return mock.chat(req); } };
    setLLMForTesting(spy);
    setUsageSinkForTesting(async () => undefined);
    const plan = await draftMatterPlan({ description: 'Respond to an SEC subpoena about revenue recognition at our client Orion Ltd.' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ task: 'matter', tier: 'deep' });
    expect(seen[0]!.jsonSchema).toBeTruthy();
    expect(plan.practiceArea).toBe('Regulatory');
    expect(plan.phases.length).toBeGreaterThanOrEqual(3);
    expect(plan.phases.every((p) => p.id && p.tasks.every((t) => t.id))).toBe(true);
    expect(plan.summary.startsWith('(mock) ')).toBe(true);
  });

  it('draftMatterPlan rejects an empty model reply instead of inventing a plan', async () => {
    setLLMForTesting({ name: 'anthropic', chat: async () => ({ content: [], text: '{"name":"x","practiceArea":"y","summary":"z","phases":[]}', toolUses: [], stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }) });
    setUsageSinkForTesting(async () => undefined);
    await expect(draftMatterPlan({ description: 'A matter with too little detail here.' })).rejects.toThrow(/Could not draft/);
  });
});

describe('comment helpers (shared)', () => {
  it('parses @email mentions', () => {
    expect(parseCommentMentions('Hi @Ann@Firm.com and @bob@x.io, cc @ann@firm.com. Not an email: me@home.com or @nobody')).toEqual(['ann@firm.com', 'bob@x.io']);
    expect(parseCommentMentions('@c@d.org.')).toEqual(['c@d.org']);
  });
  it('builds resource links', () => {
    expect(commentResourceLink('task', 't1', 'm1')).toBe('/matters/m1?task=t1');
    expect(commentResourceLink('finding', 'f1', 'c1')).toBe('/contracts/c1?finding=f1');
    expect(commentResourceLink('space', 's1')).toBe('/spaces/s1');
  });
});
