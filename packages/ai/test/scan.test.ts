import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScanCreateSchema, SCAN_MAX_PAGES } from '@edura/shared';
import { scanMockPageText, transcribeScanPage, SCAN_TRANSCRIBE_SYSTEM } from '../src/modules/scan.js';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';

const PNG_1x1 = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
);

/** Records the request and answers with fixed text. Stands in for Claude without any network call. */
class RecordingProvider implements LLMProvider {
  readonly name = 'anthropic' as const;
  calls: ChatRequest[] = [];
  constructor(private readonly text: string) {}
  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.calls.push(req);
    return { content: [], text: this.text, toolUses: [], stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 }, model: req.model };
  }
}

// Tests always use a deterministic provider, even when ANTHROPIC_API_KEY is set in .env.
beforeEach(() => {
  setUsageSinkForTesting(async () => undefined);
});
afterEach(() => {
  setLLMForTesting(null);
  setUsageSinkForTesting(null);
});

describe('scan transcription (mock mode)', () => {
  beforeEach(() => setLLMForTesting(new MockProvider()));

  it('mock page text is deterministic, labelled, and computed from the page and title', () => {
    expect(scanMockPageText(2, 'Lease scan')).toBe('(mock) Scanned page 2 of "Lease scan".');
    expect(scanMockPageText(1, '   ')).toBe('(mock) Scanned page 1 of "Scan".');
  });

  it('answers with the mock line when OCR is skipped', async () => {
    const text = await transcribeScanPage({
      workspaceId: 'ws', userId: null, image: PNG_1x1, mimeType: 'image/png', pageNumber: 3, title: 'NDA', useOcr: false,
    });
    expect(text).toBe('(mock) Scanned page 3 of "NDA".');
  });
});

describe('scan transcription (real-model request shape)', () => {
  it('sends the page as a base64 image block to the standard tier with plain-text instructions', async () => {
    const provider = new RecordingProvider('  Lease between the parties.\nTerm: 5 years.  ');
    setLLMForTesting(provider);
    const text = await transcribeScanPage({
      workspaceId: 'ws', userId: 'u', image: PNG_1x1, mimeType: 'image/png', pageNumber: 1, title: 'Lease',
    });
    expect(text).toBe('Lease between the parties.\nTerm: 5 years.');
    expect(provider.calls).toHaveLength(1);
    const req = provider.calls[0]!;
    expect(req.task).toBe('scan');
    expect(req.tier).toBe('standard');
    expect(req.jsonSchema).toBeUndefined();
    expect(req.system).toBe(SCAN_TRANSCRIBE_SYSTEM);
    expect(req.system).toMatch(/\[illegible\]/);
    const content = req.messages[0]!.content as Array<{ type: string; source?: { type: string; media_type: string; data: string } }>;
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1x1.toString('base64') } });
    expect(content[1]!.type).toBe('text');
  });

  it('returns a blank-page marker when the model sees no text', async () => {
    setLLMForTesting(new RecordingProvider('   '));
    const text = await transcribeScanPage({
      workspaceId: 'ws', userId: null, image: PNG_1x1, mimeType: 'image/png', pageNumber: 1, title: 'Blank',
    });
    expect(text).toBe('[blank page]');
  });
});

describe('ScanCreateSchema', () => {
  const project = '6f1c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';
  const thread = '7a2d2e3f-4b5c-4d6e-9f0a-1b2c3d4e5f6a';

  it('accepts a title with one destination and trims the title', () => {
    const ok = ScanCreateSchema.parse({ title: '  Lease  ', projectId: project, threadId: '' });
    expect(ok).toEqual({ title: 'Lease', projectId: project, threadId: undefined });
    expect(ScanCreateSchema.parse({ title: 'T', threadId: thread }).threadId).toBe(thread);
  });

  it('rejects zero or two destinations, a blank title and malformed ids', () => {
    expect(ScanCreateSchema.safeParse({ title: 'T' }).success).toBe(false);
    expect(ScanCreateSchema.safeParse({ title: 'T', projectId: project, threadId: thread }).success).toBe(false);
    expect(ScanCreateSchema.safeParse({ title: '   ', projectId: project }).success).toBe(false);
    expect(ScanCreateSchema.safeParse({ title: 'T', projectId: 'not-a-uuid' }).success).toBe(false);
  });

  it('caps a scan at 20 pages', () => {
    expect(SCAN_MAX_PAGES).toBe(20);
  });
});
