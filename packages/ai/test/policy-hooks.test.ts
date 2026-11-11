import { afterEach, describe, expect, it } from 'vitest';
import {
  MockProvider, PolicyBlockedError, UsageLimitError, callLLM, setLLMForTesting, setPromptFilter, setUsageGuard, setUsageSinkForTesting,
} from '../src/llm/index.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';

/** Records what the model actually received. */
class Recording implements LLMProvider {
  readonly name = 'mock' as const;
  seen: ChatRequest[] = [];
  private inner = new MockProvider();
  async chat(req: ChatRequest): Promise<ChatResponse> { this.seen.push(req); return this.inner.chat(req); }
}

const req = (text: string): ChatRequest => ({
  task: 'assist', tier: 'fast', model: 'm', system: 's', messages: [{ role: 'user', content: text }], mock: { reply: '(mock) ok' },
});

afterEach(() => { setPromptFilter(null); setUsageGuard(null); setLLMForTesting(null); setUsageSinkForTesting(null); });

describe('Phase 5 policy hooks in callLLM', () => {
  it('lets the prompt filter redact what the model sees', async () => {
    const llm = new Recording();
    setLLMForTesting(llm);
    setUsageSinkForTesting(async () => undefined);
    setPromptFilter((r) => ({ ...r, messages: r.messages.map((m) => ({ ...m, content: String(m.content).replace(/\S+@\S+/g, '[EMAIL_1]') })) }));
    await callLLM(req('Write to jane@example.com'), { workspaceId: 'ws', userId: 'u', feature: 'assist' });
    expect(llm.seen[0]!.messages[0]!.content).toBe('Write to [EMAIL_1]');
  });

  it('stops the call when the usage guard or the filter refuses it', async () => {
    const llm = new Recording();
    setLLMForTesting(llm);
    setUsageSinkForTesting(async () => undefined);
    setUsageGuard(() => { throw new UsageLimitError('Monthly limit reached', '2026-12-01T00:00:00.000Z'); });
    await expect(callLLM(req('hi'), { workspaceId: 'ws', feature: 'assist' })).rejects.toMatchObject({ status: 429, resetAt: '2026-12-01T00:00:00.000Z' });
    setUsageGuard(null);
    setPromptFilter(() => { throw new PolicyBlockedError('Contains a card number', { detectors: ['card'] }); });
    await expect(callLLM(req('4111 1111 1111 1111'), { workspaceId: 'ws', feature: 'assist' })).rejects.toBeInstanceOf(PolicyBlockedError);
    expect(llm.seen).toHaveLength(0);
  });

  it('skips the hooks for calls without a workspace (system tasks)', async () => {
    const llm = new Recording();
    setLLMForTesting(llm);
    setUsageGuard(() => { throw new UsageLimitError('blocked'); });
    await callLLM(req('system'), { feature: 'system' } as never);
    expect(llm.seen).toHaveLength(1);
  });
});
