import { beforeEach, describe, expect, it, vi } from 'vitest';

// The eval handler only routes jobs to the AI module and publishes events. The AI module is mocked here.
const m = vi.hoisted(() => ({
  runEvalRun: vi.fn(async (_runId: string, _opts: { emit: (e: unknown) => Promise<void> | void }) => undefined),
  pollEvalBatch: vi.fn(async (_runId: string, _opts: unknown) => undefined),
  pollEvalBatches: vi.fn(async (_opts: { emit: (e: unknown) => Promise<void> | void; now?: Date }) => 0),
  publish: vi.fn(async (_channel: string, _payload: Record<string, unknown>) => undefined),
}));

vi.mock('@edura/ai', () => ({
  runEvalRun: m.runEvalRun, pollEvalBatch: m.pollEvalBatch, pollEvalBatches: m.pollEvalBatches,
}));
vi.mock('@edura/queue', () => ({
  channel: { evalRun: (id: string) => `edura:events:eval:${id}` }, publish: m.publish,
}));

const { process: handle, tick } = await import('../src/handlers/eval.js');

beforeEach(() => {
  m.runEvalRun.mockClear();
  m.pollEvalBatch.mockClear();
  m.pollEvalBatches.mockClear();
  m.publish.mockClear();
});

const job = (action: 'run' | 'batch_poll', runId = '11111111-1111-4111-8111-111111111111') =>
  ({ data: { action, runId } }) as unknown as Parameters<typeof handle>[0];

describe('eval worker handler', () => {
  it('runs a queued run and publishes its events on the run channel', async () => {
    m.runEvalRun.mockImplementationOnce(async (_id, opts) => {
      await opts.emit({ type: 'eval.progress', runId: '11111111-1111-4111-8111-111111111111', done: 1, total: 2 });
    });
    await handle(job('run'));
    expect(m.runEvalRun).toHaveBeenCalledTimes(1);
    expect(m.runEvalRun.mock.calls[0]![0]).toBe('11111111-1111-4111-8111-111111111111');
    expect(m.publish).toHaveBeenCalledWith(
      'edura:events:eval:11111111-1111-4111-8111-111111111111',
      expect.objectContaining({ type: 'eval.progress', done: 1, total: 2 }),
    );
  });

  it('collects a batch when asked to poll one', async () => {
    await handle(job('batch_poll'));
    expect(m.pollEvalBatch).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', expect.objectContaining({ emit: expect.any(Function) }));
    expect(m.runEvalRun).not.toHaveBeenCalled();
  });

  it('polls waiting batch runs on each tick', async () => {
    const now = new Date('2026-11-11T10:00:00Z');
    m.pollEvalBatches.mockResolvedValueOnce(2);
    await tick(now);
    expect(m.pollEvalBatches).toHaveBeenCalledWith(expect.objectContaining({ now, emit: expect.any(Function) }));
  });
});
