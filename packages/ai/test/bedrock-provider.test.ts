// Amazon Bedrock provider (LLM_PROVIDER=bedrock). The Bedrock clients of the official SDK run for real; only the
// HTTP boundary is stubbed (a fake `fetch`) and the AWS credentials are fixed, so no request ever reaches AWS.
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BEDROCK_DEFAULT_MODELS, BedrockProvider, activeLlmProvider, assertModelConfigured, bedrockConfig, callLLM,
  currentLlmProvider, getLLM, isBedrockModelId, isMockLLM, llmProviderKind, llmProviderProblem, mockLlmStartupProblem,
  setLLMForTesting, setUsageSinkForTesting, type ChatRequest,
} from '../src/llm/index.js';
import { withUsageMeter } from '../src/llm/meter.js';
import { modelFor } from '../src/routing.js';
import { modelLabel } from '../src/assist-p7/settings.js';
import { MockProvider } from '../src/llm/mock.js';
import { messageBatchesSupported } from '../src/evals/batch.js';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  setLLMForTesting(null);
  setUsageSinkForTesting(null);
});

const creds = async () => async () => ({ accessKeyId: 'AKIDEXAMPLETEST', secretAccessKey: 'test-secret-not-real' });

// ── SSE fixtures (the bedrock-mantle endpoint streams standard Messages API SSE) ──
function sse(events: Record<string, unknown>[]): string {
  return events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

function toolUseStream(model: string): Record<string, unknown>[] {
  return [
    { type: 'message_start', message: {
      id: 'msg_bdrk_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 30 },
    } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me search ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'the vault.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01', name: 'search_vault', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":"indem' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'nity cap"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 57 } },
    { type: 'message_stop' },
  ];
}

interface Captured { url: string; headers: Headers; body: Record<string, unknown> }

function fakeFetch(respond: (c: Captured) => Response, seen: Captured[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    const c = { url, headers, body };
    seen.push(c);
    return respond(c);
  }) as typeof fetch;
}

const sseResponse = (text: string) => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });

const baseReq = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  task: 'assist', tier: 'standard', model: 'claude-sonnet-5-5', system: 'You are Edura.', messages: [{ role: 'user', content: 'Find the cap.' }],
  ...over,
});

const bedrockEnv = (extra: Record<string, string> = {}) => ({ LLM_PROVIDER: 'bedrock', BEDROCK_REGION: 'us-east-1', ...extra });

describe('provider selection', () => {
  it('defaults to anthropic and keeps the mock fallback when LLM_PROVIDER is unset', () => {
    expect(llmProviderKind({})).toBe('anthropic');
    expect(activeLlmProvider({})).toBe('mock');
    expect(activeLlmProvider({ ANTHROPIC_API_KEY: 'k' })).toBe('anthropic');
    expect(activeLlmProvider({ LLM_PROVIDER: 'ANTHROPIC', ANTHROPIC_API_KEY: 'k' })).toBe('anthropic');
    expect(llmProviderProblem({})).toBeNull();
  });

  it('selects bedrock without an Anthropic key, and never the mock', () => {
    process.env = { ...saved, ...bedrockEnv(), ANTHROPIC_API_KEY: '' };
    setLLMForTesting(null);
    expect(activeLlmProvider(process.env)).toBe('bedrock');
    expect(currentLlmProvider()).toBe('bedrock');
    expect(getLLM().name).toBe('bedrock');
    expect(getLLM()).toBeInstanceOf(BedrockProvider);
    expect(isMockLLM()).toBe(false);
  });

  it('rejects an unknown LLM_PROVIDER', () => {
    expect(llmProviderProblem({ LLM_PROVIDER: 'vertex' })).toMatch(/LLM_PROVIDER="vertex" is not supported/);
  });
});

describe('model id mapping per tier', () => {
  it('uses the documented bedrock-mantle defaults', () => {
    const cfg = bedrockConfig(bedrockEnv());
    expect(cfg.api).toBe('mantle');
    expect(cfg.region).toBe('us-east-1');
    expect(cfg.models).toEqual({ deep: 'anthropic.claude-opus-5-5', standard: 'anthropic.claude-sonnet-5-5', fast: 'anthropic.claude-haiku-5-5' });
    expect(BEDROCK_DEFAULT_MODELS.deep).toBe('anthropic.claude-opus-5-5');
  });

  it('takes BEDROCK_MODEL_* overrides, including inference profiles and ARNs', () => {
    const arn = 'arn:aws:bedrock:eu-west-1:123456789012:inference-profile/eu.anthropic.claude-opus-5-5';
    const cfg = bedrockConfig(bedrockEnv({ BEDROCK_MODEL_DEEP: arn, BEDROCK_MODEL_FAST: 'global.anthropic.claude-haiku-5-5' }));
    expect(cfg.models.deep).toBe(arn);
    expect(cfg.models.standard).toBe('anthropic.claude-sonnet-5-5');
    expect(cfg.models.fast).toBe('global.anthropic.claude-haiku-5-5');
  });

  it('falls back from BEDROCK_REGION to AWS_REGION', () => {
    expect(bedrockConfig({ LLM_PROVIDER: 'bedrock', AWS_REGION: 'eu-west-1' }).region).toBe('eu-west-1');
    expect(bedrockConfig({ LLM_PROVIDER: 'bedrock', AWS_REGION: 'eu-west-1', BEDROCK_REGION: 'us-west-2' }).region).toBe('us-west-2');
  });

  it('routes modelFor() to Bedrock ids (BEDROCK_MODEL_* wins over MODEL_*)', () => {
    process.env = { ...saved, ...bedrockEnv(), MODEL_DEEP: 'claude-opus-5-5', BEDROCK_MODEL_STANDARD: 'us.anthropic.claude-sonnet-5-5' };
    expect(modelFor('deep')).toBe('anthropic.claude-opus-5-5');
    expect(modelFor('standard')).toBe('us.anthropic.claude-sonnet-5-5');
    expect(modelFor('deep', ['fast'])).toBe('anthropic.claude-haiku-5-5');
  });

  it('keeps first-party ids when LLM_PROVIDER is unset', () => {
    process.env = { ...saved, LLM_PROVIDER: '', MODEL_DEEP: '' };
    expect(modelFor('deep')).toBe('claude-opus-5-5');
  });

  it('maps a first-party request model to the tier model, and keeps a Bedrock id as given', () => {
    const p = new BedrockProvider(bedrockEnv());
    expect(p.modelFor('claude-opus-5-5', 'deep')).toBe('anthropic.claude-opus-5-5');
    expect(p.modelFor('claude-sonnet-5-5', 'fast')).toBe('anthropic.claude-haiku-5-5');
    expect(p.modelFor('anthropic.claude-opus-5', 'deep')).toBe('anthropic.claude-opus-5');
    expect(isBedrockModelId('global.anthropic.claude-opus-5-5')).toBe(true);
    expect(isBedrockModelId('arn:aws:bedrock:us-east-1:1:application-inference-profile/abc')).toBe(true);
    expect(isBedrockModelId('claude-opus-5-5')).toBe(false);
  });

  it('labels Bedrock ids like first-party ones', () => {
    expect(modelLabel('anthropic.claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
    expect(modelLabel('global.anthropic.claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(modelLabel('arn:aws:bedrock:us-east-1:1:inference-profile/us.anthropic.claude-haiku-5-5')).toBe('Claude Haiku 5.5');
    expect(modelLabel('claude-opus-5-5')).toBe('Claude Opus 5.5');
  });
});

describe('startup validation', () => {
  it('needs no Anthropic key with bedrock, even in production', () => {
    expect(mockLlmStartupProblem({ NODE_ENV: 'production', ...bedrockEnv() })).toBeNull();
    expect(() => assertModelConfigured({ NODE_ENV: 'production', ...bedrockEnv(), ANTHROPIC_API_KEY: '' })).not.toThrow();
  });

  it('fails fast without a region, in any environment', () => {
    expect(mockLlmStartupProblem({ LLM_PROVIDER: 'bedrock' })).toMatch(/BEDROCK_REGION/);
    expect(() => assertModelConfigured({ NODE_ENV: 'development', LLM_PROVIDER: 'bedrock' })).toThrow(/Refusing to start: .*AWS region/);
    expect(() => new BedrockProvider({ LLM_PROVIDER: 'bedrock' })).toThrow(/BEDROCK_REGION/);
  });

  it('requires explicit model ids for the runtime endpoint', () => {
    const p = mockLlmStartupProblem({ ...bedrockEnv(), BEDROCK_API: 'runtime', BEDROCK_MODEL_DEEP: 'global.anthropic.claude-opus-5-5' });
    expect(p).toMatch(/BEDROCK_MODEL_STANDARD, BEDROCK_MODEL_FAST/);
    expect(mockLlmStartupProblem({ ...bedrockEnv(), BEDROCK_API: 'invoke' })).toMatch(/BEDROCK_API="invoke"/);
  });

  it('keeps the existing production guard for the Anthropic provider', () => {
    expect(mockLlmStartupProblem({ NODE_ENV: 'production' })).toMatch(/ANTHROPIC_API_KEY/);
    expect(mockLlmStartupProblem({ NODE_ENV: 'production', ANTHROPIC_API_KEY: 'k' })).toBeNull();
    expect(mockLlmStartupProblem({ NODE_ENV: 'production', LLM_PROVIDER: 'anthropic', EDURA_ALLOW_MOCK_LLM: 'true' })).toBeNull();
  });
});

describe('bedrock-mantle: streaming and tool use', () => {
  it('signs with SigV4, streams text deltas and returns tool uses and usage', async () => {
    const seen: Captured[] = [];
    const p = new BedrockProvider(bedrockEnv(), {
      providerChainResolver: creds, maxRetries: 0,
      fetch: fakeFetch((c) => sseResponse(sse(toolUseStream(String(c.body.model)))), seen),
    });
    const deltas: string[] = [];
    const res = await p.chat(baseReq({
      tools: [{ name: 'search_vault', description: 'Search', input_schema: { type: 'object', properties: { query: { type: 'string' } } } }],
      systemDynamic: 'Matter: Acme',
      onText: (d) => deltas.push(d),
    }));

    expect(seen).toHaveLength(1);
    const req = seen[0]!;
    expect(req.url).toBe('https://bedrock-mantle.us-east-1.api.aws/anthropic/v1/messages');
    expect(req.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLETEST\/\d{8}\/us-east-1\/bedrock-mantle\/aws4_request/);
    expect(req.headers.get('x-api-key')).toBeNull();
    expect(req.body.model).toBe('anthropic.claude-sonnet-5-5');
    expect(req.body.stream).toBe(true);
    expect(req.body.tool_choice).toEqual({ type: 'auto' });
    // Explicit cache breakpoint on the stable system block; no top-level cache_control.
    expect(req.body.system).toEqual([
      { type: 'text', text: 'You are Edura.', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Matter: Acme' },
    ]);
    expect(req.body.cache_control).toBeUndefined();

    expect(deltas.join('')).toBe('Let me search the vault.');
    expect(res.text).toBe('Let me search the vault.');
    expect(res.stopReason).toBe('tool_use');
    expect(res.toolUses).toEqual([{ id: 'toolu_01', name: 'search_vault', input: { query: 'indemnity cap' } }]);
    expect(res.model).toBe('anthropic.claude-sonnet-5-5');
    // Cache reads and writes count as input, exactly as on the Anthropic provider.
    expect(res.usage).toEqual({ inputTokens: 120 + 2000 + 30, outputTokens: 57 });
  });

  it('sends structured outputs unchanged', async () => {
    const seen: Captured[] = [];
    const p = new BedrockProvider(bedrockEnv(), {
      providerChainResolver: creds, maxRetries: 0,
      fetch: fakeFetch(() => sseResponse(sse([
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'anthropic.claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"ok":true}' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } },
        { type: 'message_stop' },
      ])), seen),
    });
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const res = await p.chat(baseReq({ tier: 'fast', model: 'claude-haiku-5-5', jsonSchema: schema }));
    expect(seen[0]!.body.output_config).toEqual({ format: { type: 'json_schema', schema } });
    expect(seen[0]!.body.model).toBe('anthropic.claude-haiku-5-5');
    expect(res.text).toBe('{"ok":true}');
    expect(res.stopReason).toBe('end_turn');
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 6 });
  });

  it('surfaces a Bedrock access error instead of falling back to the mock', async () => {
    const p = new BedrockProvider(bedrockEnv(), {
      providerChainResolver: creds, maxRetries: 0,
      fetch: fakeFetch(() => new Response(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'Model access is not enabled' } }), { status: 403, headers: { 'content-type': 'application/json' } }), []),
    });
    await expect(p.chat(baseReq())).rejects.toThrow(/Model access is not enabled/);
  });
});

// The bedrock-runtime endpoint streams AWS binary event-stream frames; encode them with the codec the SDK itself uses.
function eventStreamBody(events: Record<string, unknown>[]): Uint8Array {
  const sdkRequire = createRequire(createRequire(import.meta.url).resolve('@anthropic-ai/bedrock-sdk'));
  const serdeRequire = createRequire(sdkRequire.resolve('@smithy/eventstream-serde-node'));
  const { EventStreamCodec } = serdeRequire('@smithy/eventstream-codec') as {
    EventStreamCodec: new (to: (b: Uint8Array) => string, from: (s: string) => Uint8Array) => { encode(m: unknown): Uint8Array };
  };
  const codec = new EventStreamCodec((b) => new TextDecoder().decode(b), (s) => new TextEncoder().encode(s));
  const frames = events.map((e) => codec.encode({
    headers: {
      ':event-type': { type: 'string', value: 'chunk' },
      ':message-type': { type: 'string', value: 'event' },
      ':content-type': { type: 'string', value: 'application/json' },
    },
    body: new TextEncoder().encode(JSON.stringify({ bytes: Buffer.from(JSON.stringify(e)).toString('base64') })),
  }));
  return Buffer.concat(frames.map((f) => Buffer.from(f)));
}

describe('bedrock-runtime (InvokeModel) with an inference profile', () => {
  it('calls invoke-with-response-stream with the profile id and parses the stream', async () => {
    const seen: Captured[] = [];
    const env = bedrockEnv({
      BEDROCK_API: 'runtime',
      BEDROCK_MODEL_DEEP: 'global.anthropic.claude-opus-5-5',
      BEDROCK_MODEL_STANDARD: 'global.anthropic.claude-sonnet-5-5',
      BEDROCK_MODEL_FAST: 'global.anthropic.claude-haiku-5-5',
    });
    const p = new BedrockProvider(env, {
      providerChainResolver: creds, maxRetries: 0,
      fetch: fakeFetch(() => new Response(eventStreamBody(toolUseStream('anthropic.claude-opus-5-5')), {
        status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' },
      }), seen),
    });
    const res = await p.chat(baseReq({ tier: 'deep', model: 'claude-opus-5-5' }));
    const req = seen[0]!;
    expect(req.url).toBe('https://bedrock-runtime.us-east-1.amazonaws.com/model/global.anthropic.claude-opus-5-5/invoke-with-response-stream');
    expect(req.headers.get('authorization')).toMatch(/\/us-east-1\/bedrock\/aws4_request/);
    expect(req.body.model).toBeUndefined();
    expect(typeof req.body.anthropic_version).toBe('string');
    expect(res.toolUses).toEqual([{ id: 'toolu_01', name: 'search_vault', input: { query: 'indemnity cap' } }]);
    expect(res.usage).toEqual({ inputTokens: 2150, outputTokens: 57 });
  });
});

describe('usage metering through callLLM', () => {
  it('records usage rows and meter entries for Bedrock calls', async () => {
    const p = new BedrockProvider(bedrockEnv(), {
      providerChainResolver: creds, maxRetries: 0,
      fetch: fakeFetch((c) => sseResponse(sse(toolUseStream(String(c.body.model)))), []),
    });
    setLLMForTesting(p);
    const rows: { model: string; tier: string; inputTokens: number; outputTokens: number }[] = [];
    setUsageSinkForTesting(async (u) => { rows.push(u); });
    const meter = await withUsageMeter(async (m) => {
      await callLLM(baseReq({ tier: 'deep', model: 'claude-opus-5-5' }), { workspaceId: 'ws-1', userId: 'u-1', feature: 'assist' });
      return m;
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ model: 'anthropic.claude-opus-5-5', tier: 'deep', inputTokens: 2150, outputTokens: 57 });
    expect(meter.calls).toEqual([{ tier: 'deep', inputTokens: 2150, outputTokens: 57 }]);
  });
});

describe('features Bedrock lacks', () => {
  it('eval batch runs fall back to live judging (no Message Batches API on Bedrock)', () => {
    setLLMForTesting(new BedrockProvider(bedrockEnv()));
    expect(messageBatchesSupported()).toBe(false);
    setLLMForTesting(new MockProvider());
    expect(messageBatchesSupported()).toBe(true);
  });
});
