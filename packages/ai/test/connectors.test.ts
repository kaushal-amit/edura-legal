/**
 * Connectors (MCP): SSRF guard, tool naming/exposure, listTools against an in-process MCP server,
 * auth encryption, Assist confirmation handling, and the agent confirmation pause (scripted provider).
 * DB-backed suites are skipped when Postgres is not reachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS, connectorExposedToolName, connectorSlug, isConnectorAllowAnswer } from '@edura/shared';
import { assertSafeConnectorUrl, classifyAddress } from '../src/connectors/ssrf.js';
import { listMcpTools, callMcpTool, guardedFetch, pinnedDispatcher, truncateConnectorText } from '../src/connectors/client.js';
import { fetch as undiciFetch } from 'undici';
import { createServer } from 'node:http';
import { bindingsFor, connectorToolDef, makeConnectorAssistTools, toToolInputSchema } from '../src/connectors/tools.js';
import { encryptConnectorAuth, decryptConnectorAuth } from '../src/connectors/secrets.js';
import { runAssistLoop } from '../src/assist/loop.js';
import { executeAgentRun } from '../src/agents/index.js';
import { CitationRegistry } from '../src/citations.js';
import { MockProvider, setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';

type DevServer = { port: number; url: string; calls: { name: string; arguments: Record<string, unknown> }[]; close(): Promise<void> };
// The same server the lead can run locally (apps/api/scripts/dev-mcp-server.mjs).
const { startDevMcpServer } = (await import('../../../apps/api/scripts/dev-mcp-server.mjs')) as {
  startDevMcpServer(o: { port?: number; token?: string | null }): Promise<DevServer>;
};

const TOKEN = 'dev-secret-token';

// ───────────────────────── SSRF guard ─────────────────────────

describe('connector SSRF guard', () => {
  const fake = (map: Record<string, string[]>) => async (h: string) => {
    if (!map[h]) throw new Error('ENOTFOUND');
    return map[h]!;
  };
  const resolve = fake({
    'mcp.example.com': ['93.184.216.34'],
    'evil.example.com': ['10.0.0.5'],
    'rebind.example.com': ['93.184.216.34', '192.168.1.10'],
    'meta.example.com': ['169.254.169.254'],
    'v6.example.com': ['fd00::1'],
    'mapped.example.com': ['::ffff:172.16.0.1'],
  });

  it('classifies addresses', () => {
    expect(classifyAddress('8.8.8.8')).toBe('public');
    expect(classifyAddress('10.1.2.3')).toBe('private');
    expect(classifyAddress('172.31.255.255')).toBe('private');
    expect(classifyAddress('172.32.0.1')).toBe('public');
    expect(classifyAddress('192.168.0.1')).toBe('private');
    expect(classifyAddress('169.254.169.254')).toBe('link-local');
    expect(classifyAddress('127.0.0.1')).toBe('loopback');
    expect(classifyAddress('::1')).toBe('loopback');
    expect(classifyAddress('fe80::abcd')).toBe('link-local');
    expect(classifyAddress('fc00::1')).toBe('private');
    expect(classifyAddress('::ffff:10.0.0.1')).toBe('private');
    expect(classifyAddress('::ffff:7f00:1')).toBe('loopback');
    expect(classifyAddress('0.0.0.0')).toBe('reserved');
    expect(classifyAddress('2606:4700::1111')).toBe('public');
  });

  it('accepts public https URLs', async () => {
    await expect(assertSafeConnectorUrl('https://mcp.example.com/mcp', { resolve, allowLocalhost: false })).resolves.toBeInstanceOf(URL);
  });

  it('rejects http, other schemes and embedded credentials', async () => {
    await expect(assertSafeConnectorUrl('http://mcp.example.com/mcp', { resolve, allowLocalhost: true })).rejects.toThrow(/https/);
    await expect(assertSafeConnectorUrl('ftp://mcp.example.com/', { resolve })).rejects.toThrow(/https/);
    await expect(assertSafeConnectorUrl('https://user:pw@mcp.example.com/', { resolve })).rejects.toThrow(/credentials/);
    await expect(assertSafeConnectorUrl('not a url', { resolve })).rejects.toThrow(/valid URL/);
  });

  it('rejects private, link-local and mixed DNS answers', async () => {
    await expect(assertSafeConnectorUrl('https://evil.example.com/', { resolve })).rejects.toThrow(/private/);
    await expect(assertSafeConnectorUrl('https://rebind.example.com/', { resolve })).rejects.toThrow(/private/);
    await expect(assertSafeConnectorUrl('https://meta.example.com/', { resolve })).rejects.toThrow(/link-local/);
    await expect(assertSafeConnectorUrl('https://v6.example.com/', { resolve })).rejects.toThrow(/private/);
    await expect(assertSafeConnectorUrl('https://mapped.example.com/', { resolve })).rejects.toThrow(/private/);
    await expect(assertSafeConnectorUrl('https://10.0.0.1/', { resolve })).rejects.toThrow(/private/);
    await expect(assertSafeConnectorUrl('https://[fe80::1]/', { resolve })).rejects.toThrow(/link-local/);
    await expect(assertSafeConnectorUrl('https://nowhere.example.com/', { resolve })).rejects.toThrow(/resolve/);
  });

  it('allows localhost only in development', async () => {
    await expect(assertSafeConnectorUrl('http://localhost:8765/mcp', { allowLocalhost: true })).resolves.toBeInstanceOf(URL);
    await expect(assertSafeConnectorUrl('http://127.0.0.1:8765/mcp', { allowLocalhost: true })).resolves.toBeInstanceOf(URL);
    await expect(assertSafeConnectorUrl('http://localhost:8765/mcp', { allowLocalhost: false })).rejects.toThrow(/localhost/);
    await expect(assertSafeConnectorUrl('https://[::1]/mcp', { allowLocalhost: false })).rejects.toThrow(/localhost/);
  });
});

// ───────────────────────── Naming + exposure ─────────────────────────

const VALID = /^[A-Za-z0-9_-]{1,64}$/;

describe('connector tool naming', () => {
  it('builds Claude-valid mcp__<slug>__<tool> names', () => {
    const slug = connectorSlug('Practice Management (Prod)!', '0b8a7c1e-0000-4000-8000-000000000000');
    expect(slug).toBe('practice-management');
    expect(connectorExposedToolName(slug, 'lookup_matter')).toBe('mcp__practice-management__lookup_matter');
    const weird = connectorExposedToolName(slug, 'files/search.v2 (beta)');
    expect(weird).toMatch(VALID);
    expect(weird.startsWith('mcp__practice-management__files_search_v2_beta_')).toBe(true);
    const long = connectorExposedToolName('a-very-long-connector', 'x'.repeat(200));
    expect(long).toMatch(VALID);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(connectorExposedToolName(slug, 'a.b')).not.toBe(connectorExposedToolName(slug, 'a_b'));
    expect(connectorSlug('!!!', 'ABCDEF12-0000-4000-8000-000000000000')).toBe('cabcdef12');
  });

  it('exposes only allowed tools of enabled connectors, with sanitised schemas', () => {
    const rows = [
      { id: 'a', name: 'Matters', enabled: true, allowedTools: ['lookup_matter'], confirmTools: ['lookup_matter'], toolsCache: [
        { name: 'lookup_matter', description: 'Find a matter', inputSchema: { $schema: 'x', type: 'object', properties: { query: { type: 'string' } } } },
        { name: 'delete_matter', description: 'Dangerous' },
      ] },
      { id: 'b', name: 'Matters', enabled: true, allowedTools: ['echo'], confirmTools: [], toolsCache: [{ name: 'echo' }] },
      { id: 'c', name: 'Off', enabled: false, allowedTools: ['echo'], confirmTools: [], toolsCache: [{ name: 'echo' }] },
      { id: 'd', name: 'Stale', enabled: true, allowedTools: ['gone'], confirmTools: [], toolsCache: [] },
    ];
    const b = bindingsFor(rows, rows);
    expect(b.map((x) => x.exposedName)).toEqual(['mcp__matters__lookup_matter', 'mcp__matters-b__echo']);
    expect(b[0]!.requiresConfirmation).toBe(true);
    expect(b[1]!.requiresConfirmation).toBe(false);
    for (const x of b) expect(x.exposedName).toMatch(VALID);
    const def = connectorToolDef(b[0]!);
    expect(def.input_schema).toEqual({ type: 'object', properties: { query: { type: 'string' } } });
    expect(def.description).toContain('confirm');
    expect(toToolInputSchema(undefined)).toEqual({ type: 'object', properties: {} });
  });

  it('interprets Allow / Deny answers', () => {
    expect(isConnectorAllowAnswer('Allow')).toBe(true);
    expect(isConnectorAllowAnswer(' yes please')).toBe(true);
    expect(isConnectorAllowAnswer('Deny')).toBe(false);
    expect(isConnectorAllowAnswer('allowance? no')).toBe(false);
  });

  it('caps long results at 20k characters', () => {
    const r = truncateConnectorText('x'.repeat(25_000));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThan(20_200);
  });
});

// ───────────────────────── MCP client against the test server ─────────────────────────

describe('MCP client', () => {
  let srv: DevServer;
  beforeAll(async () => { srv = await startDevMcpServer({ port: 0, token: TOKEN }); });
  afterAll(async () => { await srv?.close(); });

  it('lists tools with the Authorization header', async () => {
    const tools = await listMcpTools({ url: srv.url, authorization: `Bearer ${TOKEN}` }, { allowLocalhost: true });
    expect(tools.map((t) => t.name).sort()).toEqual(['echo', 'lookup_matter']);
    expect(tools.find((t) => t.name === 'echo')!.inputSchema).toMatchObject({ type: 'object', properties: { text: { type: 'string' } } });
  });

  it('fails without the token and refuses localhost when not allowed', async () => {
    await expect(listMcpTools({ url: srv.url }, { allowLocalhost: true })).rejects.toThrow(/Unauthorized|401/);
    await expect(listMcpTools({ url: srv.url, authorization: `Bearer ${TOKEN}` }, { allowLocalhost: false })).rejects.toThrow(/localhost/);
  });

  it('calls a tool and flattens the result', async () => {
    const r = await callMcpTool({ url: srv.url, authorization: `Bearer ${TOKEN}` }, 'lookup_matter', { query: 'M-1002' }, { allowLocalhost: true });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Fabrikam Series B financing');
  });
});

// ───────────────────────── DB-backed: encryption, Assist, agents ─────────────────────────

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from connectors limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[connectors.test] Postgres not reachable: skipping DB-backed connector tests');

/** Delegates to the MockProvider, but scripts agent_analyze: call the connector tools once, then cite the results. */
class ScriptedProvider implements LLMProvider {
  readonly name = 'mock' as const;
  private mock = new MockProvider();
  requests: ChatRequest[] = [];
  constructor(private toolCalls: { name: string; input: Record<string, unknown> }[]) {}
  async chat(req: ChatRequest): Promise<ChatResponse> {
    if (req.task !== 'agent_analyze' || !req.tools?.length) return this.mock.chat(req);
    this.requests.push(req);
    const blocks = req.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    const results = blocks.filter((b) => b.type === 'tool_result') as { content?: unknown; is_error?: boolean }[];
    if (!results.length) {
      const toolUses = this.toolCalls.map((t, i) => ({ id: `toolu_${i}`, name: t.name, input: t.input }));
      return {
        content: [{ type: 'text', text: 'Checking the practice-management system.' }, ...toolUses.map((t) => ({ type: 'tool_use' as const, ...t }))],
        text: 'Checking the practice-management system.', toolUses, stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 10 }, model: 'scripted',
      };
    }
    const cites = results.flatMap((r) => [...String(r.content ?? '').matchAll(/cite="c:(\d+)"/g)].map((m) => Number(m[1])));
    const denied = results.some((r) => r.is_error && /denied/i.test(String(r.content)));
    const text = `(mock) The matter record shows Northwind Traders as client and status open.${cites.map((n) => ` [[c:${n}]]`).join('')}${denied ? ' One lookup was denied by the reviewer.' : ''}`;
    return { content: [{ type: 'text', text }], text, toolUses: [], stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 10 }, model: 'scripted' };
  }
}

describe.skipIf(!hasDb)('connectors (DB)', () => {
  const d = db.getDb();
  const tag = randomUUID().slice(0, 8);
  let srv: DevServer;
  let workspaceId: string;
  let userId: string;
  let connectorId: string;
  const echo = 'mcp__dev-tools__echo';
  const lookup = 'mcp__dev-tools__lookup_matter';

  beforeAll(async () => {
    srv = await startDevMcpServer({ port: 0, token: TOKEN });
    setUsageSinkForTesting(async () => undefined);
    const [u] = await d.insert(db.users).values({ email: `conn-${tag}@test.edura.test`, name: 'Connector Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Connectors ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const authEncrypted = await encryptConnectorAuth(workspaceId, `Bearer ${TOKEN}`);
    const tools = await listMcpTools({ url: srv.url, authorization: `Bearer ${TOKEN}` });
    const [c] = await d.insert(db.connectors).values({
      workspaceId, name: 'Dev tools', url: srv.url, authEncrypted, enabled: true, createdBy: userId,
      toolsCache: tools, allowedTools: ['echo', 'lookup_matter'], confirmTools: ['lookup_matter'],
    }).returning();
    connectorId = c!.id;
  });

  afterAll(async () => {
    setLLMForTesting(null);
    setUsageSinkForTesting(null);
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.sourceSnippets).where(db.eq(db.sourceSnippets.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    await srv?.close();
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
    await db.closeDb();
  });

  it('encrypts connector auth at rest (round trip)', async () => {
    const [row] = await d.select().from(db.connectors).where(db.eq(db.connectors.id, connectorId));
    expect(row!.authEncrypted).toBeTruthy();
    expect(Buffer.from(row!.authEncrypted!).toString('utf8')).not.toContain(TOKEN);
    expect(await decryptConnectorAuth(workspaceId, row!.authEncrypted)).toBe(`Bearer ${TOKEN}`);
    expect(await decryptConnectorAuth(workspaceId, null)).toBeNull();
  });

  it('Assist: runs allowed tools as citable snippets, refuses confirm-required ones', async () => {
    const registry = new CitationRegistry();
    const tools = await makeConnectorAssistTools({ workspaceId, userId, registry });
    expect(tools.map((t) => t.def.name).sort()).toEqual([echo, lookup]);
    const before = srv.calls.length;
    const blocked = await tools.find((t) => t.def.name === lookup)!.run({ query: 'M-1001' });
    expect(blocked.content).toMatch(/confirm/i);
    expect(blocked.content).toMatch(/agent task/i);
    expect(srv.calls.length).toBe(before);
    const ok = await tools.find((t) => t.def.name === echo)!.run({ text: 'privileged-value-123' });
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toContain('<source cite="c:1"');
    expect(ok.content).toContain('echo: privileged-value-123');
    expect(registry.get(1)!.target).toMatchObject({ kind: 'source', sourceId: `connector:${connectorId}` });
    const audits = await d.select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'connector.tool_call')));
    expect(audits.length).toBeGreaterThanOrEqual(2);
    for (const a of audits) expect(JSON.stringify(a.metadata)).not.toMatch(/privileged-value-123|M-1001/);
    expect(audits.find((a) => (a.metadata as { tool?: string }).tool === 'echo')!.metadata).toMatchObject({ argKeys: ['text'], status: 'ok', mode: 'assist' });
  });

  it('Assist mock flow still works with connector tools present', async () => {
    setLLMForTesting(new MockProvider());
    const registry = new CitationRegistry();
    const tools = await makeConnectorAssistTools({ workspaceId, userId, registry });
    const r = await runAssistLoop({
      tier: 'standard', model: 'm', system: 's', history: [{ role: 'user', content: 'What is a force majeure clause?' }],
      tools, registry, emit: () => undefined, mode: 'answer', call: (req) => new MockProvider().chat(req),
      mock: { query: 'What is a force majeure clause?', sources: [] },
    });
    expect(r.kind).toBe('answer');
    expect(r.content.length).toBeGreaterThan(0);
  });

  async function newRun(task: string): Promise<string> {
    const [run] = await d.insert(db.agentRuns).values({
      workspaceId, userId, task, context: { sources: [], projectIds: [], fileIds: [] }, status: 'running',
      plan: [{ id: 's1', title: 'Look up the matter', detail: 'Find matter M-1001 in the practice-management system', kind: 'analyze', status: 'pending' }],
    }).returning({ id: db.agentRuns.id });
    return run!.id;
  }

  async function answer(runId: string, answerText: string): Promise<void> {
    const [run] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, runId));
    const steps = await d.select().from(db.agentSteps).where(db.eq(db.agentSteps.runId, runId));
    // Same writes as POST /agents/runs/:id/answer.
    await d.update(db.agentRuns).set({ pendingQuestion: null, status: 'running' }).where(db.eq(db.agentRuns.id, runId));
    await d.insert(db.agentSteps).values({
      runId, ordinal: steps.reduce((m, s) => Math.max(m, s.ordinal), -1) + 1, kind: 'answer', label: 'Answer from user',
      input: { questionId: run!.pendingQuestion!.questionId, question: run!.pendingQuestion!.question },
      output: { questionId: run!.pendingQuestion!.questionId, answer: answerText },
    });
  }

  it('Agent: a confirm-required tool pauses the run; Allow executes it and the run completes with citations', async () => {
    const provider = new ScriptedProvider([{ name: echo, input: { text: 'hello' } }, { name: lookup, input: { query: 'M-1001' } }]);
    setLLMForTesting(provider);
    const runId = await newRun('Summarise matter M-1001');
    const callsBefore = srv.calls.length;
    const events: unknown[] = [];
    await executeAgentRun(runId, (e) => events.push(e));

    let [run] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, runId));
    expect(run!.status).toBe('awaiting_input');
    expect(run!.pendingQuestion).toMatchObject({ options: ['Allow', 'Deny'] });
    expect(run!.pendingQuestion!.question).toContain('lookup_matter');
    expect(run!.pendingQuestion!.question).toContain('M-1001');
    expect(events).toContainEqual(expect.objectContaining({ type: 'agent.question', runId }));
    // The non-confirm tool ran; the confirm-required one did not.
    expect(srv.calls.slice(callsBefore).map((c) => c.name)).toEqual(['echo']);
    expect(run!.plan[0]!.status).toBe('running');

    await answer(runId, 'Allow');
    await executeAgentRun(runId, () => undefined);
    [run] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, runId));
    expect(run!.status).toBe('completed');
    expect(srv.calls.slice(callsBefore).map((c) => c.name)).toEqual(['echo', 'lookup_matter']);
    const steps = await d.select().from(db.agentSteps).where(db.eq(db.agentSteps.runId, runId));
    const worker = steps.find((s) => s.kind === 'worker' && s.planStepId === 's1')!;
    expect((worker.output as { text: string }).text).toMatch(/\[\[c:\d+\]\]/);
    expect(run!.outputCitations.some((c) => c.target.kind === 'source' && c.target.sourceId === `connector:${connectorId}`)).toBe(true);
    // The model saw the cached input schema under the sanitised name.
    expect(provider.requests[0]!.tools!.map((t) => t.name).sort()).toEqual([echo, lookup]);
    const audits = await d.select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'connector.tool_call')));
    const mine = audits.filter((a) => (a.metadata as { runId?: string }).runId === runId);
    expect(mine.map((a) => (a.metadata as { tool: string; status: string }).tool).sort()).toEqual(['echo', 'lookup_matter']);
    for (const a of mine) expect(JSON.stringify(a.metadata)).not.toContain('M-1001');
    // The loop state is not part of the step output the API returns.
    const q = steps.find((s) => s.kind === 'question')!;
    expect(JSON.stringify(q.output)).not.toContain('"connector"');
  });

  it('Agent: Deny returns a tool error to the model and the call never runs', async () => {
    setLLMForTesting(new ScriptedProvider([{ name: lookup, input: { query: 'M-1001' } }]));
    const runId = await newRun('Summarise matter M-1001 (deny)');
    const callsBefore = srv.calls.length;
    await executeAgentRun(runId, () => undefined);
    await answer(runId, 'Deny');
    await executeAgentRun(runId, () => undefined);
    const [run] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, runId));
    expect(run!.status).toBe('completed');
    expect(srv.calls.length).toBe(callsBefore);
    const steps = await d.select().from(db.agentSteps).where(db.eq(db.agentSteps.runId, runId));
    expect((steps.find((s) => s.kind === 'worker')!.output as { text: string }).text).toMatch(/denied/);
    const denied = await d.select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'connector.tool_call')));
    expect(denied.some((a) => (a.metadata as { runId?: string; status?: string }).runId === runId && (a.metadata as { status?: string }).status === 'denied')).toBe(true);
  });

  it('Agent: the MockProvider ignores connector tools, so Phase 1 mock runs still complete', async () => {
    setLLMForTesting(new MockProvider());
    const runId = await newRun('Summarise matter M-1001 (mock)');
    const callsBefore = srv.calls.length;
    await executeAgentRun(runId, () => undefined);
    const [run] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, runId));
    expect(run!.status).toBe('completed');
    expect(run!.output).toBeTruthy();
    expect(srv.calls.length).toBe(callsBefore);
  });
});

describe('connector SSRF: DNS rebinding', () => {
  /** Answers with each list in turn: the first for the URL check, the next for the connection's own lookup. */
  const sequence = (...answers: string[][]) => { let i = 0; return async () => answers[Math.min(i++, answers.length - 1)]!; };
  const causeOf = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause ?? e);

  it('rejects a name that passes the URL check and then resolves to a private address', async () => {
    const opts = { allowLocalhost: false, resolve: sequence(['93.184.216.34'], ['10.0.0.5']) };
    const dispatcher = pinnedDispatcher(opts);
    try {
      const err = await causeOf(guardedFetch(opts, dispatcher)('https://rebind.example/mcp', { method: 'POST' }));
      expect(err).toBeInstanceOf(Error);
      expect(err!.message).toMatch(/private network/);
    } finally { await dispatcher.close(); }
  });

  it('connects only to the address the lookup checked', async () => {
    const server = createServer((_req, res) => { res.end('ok'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const allowed = pinnedDispatcher({ allowLocalhost: true, resolve: async () => ['127.0.0.1'] });
    const blocked = pinnedDispatcher({ allowLocalhost: false, resolve: async () => ['127.0.0.1'] });
    try {
      const res = await undiciFetch(`http://pinned.example:${port}/`, { dispatcher: allowed });
      expect(await res.text()).toBe('ok');
      const err = await causeOf(undiciFetch(`http://pinned.example:${port}/`, { dispatcher: blocked }));
      expect(err!.message).toMatch(/localhost in production/);
    } finally {
      await allowed.close(); await blocked.close();
      await new Promise((r) => server.close(r));
    }
  });
});
