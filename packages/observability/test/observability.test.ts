import { trace } from '@opentelemetry/api';
import { describe, expect, it, vi } from 'vitest';
import {
  estimateCostUsd, loadPricing, metricsText, normalizeMethod, otelEnabled, isIgnoredTracePath,
  recordHttpRequest, recordModelUsage, registerDefaultMetrics, registerQueueMetrics, traceMixin,
} from '../src/index.js';
import { startTracing, shutdownTracing } from '../src/tracing.js';

describe('otelEnabled', () => {
  it('is off without an OTLP endpoint', () => {
    expect(otelEnabled({})).toBe(false);
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: '   ' })).toBe(false);
  });

  it('is on with an endpoint, unless disabled explicitly', () => {
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel:4318' })).toBe(true);
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://otel:4318/v1/traces' })).toBe(true);
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel:4318', OTEL_SDK_DISABLED: 'true' })).toBe(false);
  });
});

describe('startTracing with observability off', () => {
  it('returns false and starts nothing when no endpoint is set', async () => {
    expect(startTracing({ serviceName: 'edura-test' })).toBe(false);
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });
});

describe('ignored trace paths', () => {
  it('skips probes and scrapes but keeps real routes', () => {
    expect(isIgnoredTracePath('/api/health/live')).toBe(true);
    expect(isIgnoredTracePath('/api/metrics?x=1')).toBe(true);
    expect(isIgnoredTracePath('/api/files/abc')).toBe(false);
    expect(isIgnoredTracePath(undefined)).toBe(false);
  });
});

describe('trace mixin', () => {
  it('adds nothing outside a valid span', () => {
    expect(traceMixin()).toEqual({});
  });

  it('adds trace_id and span_id inside an active span', () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
    const spanId = '00f067aa0ba902b7';
    // No SDK (and so no context manager) runs in unit tests, so the active span is stubbed.
    const span = { spanContext: () => ({ traceId, spanId, traceFlags: 1, isRemote: false }) };
    const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span as unknown as ReturnType<typeof trace.getActiveSpan>);
    try {
      expect(traceMixin()).toEqual({ trace_id: traceId, span_id: spanId });
    } finally {
      spy.mockRestore();
    }
  });

  it('ignores an invalid (all-zero) span context', () => {
    const span = { spanContext: () => ({ traceId: '0'.repeat(32), spanId: '0'.repeat(16), traceFlags: 0, isRemote: false }) };
    const spy = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span as unknown as ReturnType<typeof trace.getActiveSpan>);
    try {
      expect(traceMixin()).toEqual({});
    } finally {
      spy.mockRestore();
    }
  });
});

describe('HTTP metrics', () => {
  it('records histogram buckets and counters by route template and status', async () => {
    recordHttpRequest('get', '/api/files/:id', 200, 0.12);
    recordHttpRequest('GET', '/api/files/:id', 404, 0.01);
    recordHttpRequest('BREW', '/api/unknown', 400, 0.001);
    const text = await metricsText();
    expect(text).toContain('edura_http_request_duration_seconds_bucket{le="0.25",method="GET",route="/api/files/:id",status_code="200"} 1');
    expect(text).toContain('edura_http_requests_total{method="GET",route="/api/files/:id",status_code="404"} 1');
    expect(text).toContain('method="OTHER"');
  });

  it('normalises unknown methods', () => {
    expect(normalizeMethod(undefined)).toBe('GET');
    expect(normalizeMethod('patch')).toBe('PATCH');
    expect(normalizeMethod('PROPFIND')).toBe('OTHER');
  });

  it('registers default process metrics once without throwing', async () => {
    registerDefaultMetrics();
    registerDefaultMetrics();
    const text = await metricsText();
    expect(text).toContain('edura_process_cpu_seconds_total');
  });
});

describe('model pricing and usage', () => {
  it('parses EDURA_MODEL_PRICING_JSON and ignores bad entries', () => {
    const table = loadPricing(JSON.stringify({ 'model-a': { input: 3, output: 15 }, bad: { input: 'x' } }));
    expect(table).toEqual({ 'model-a': { input: 3, output: 15, cacheRead: undefined, cacheWrite: undefined } });
  });

  it('returns no prices for invalid JSON', () => {
    expect(loadPricing('{not json')).toEqual({});
    expect(loadPricing(undefined)).toEqual({});
  });

  it('computes cost per million tokens, with cache reads and writes defaulting to the input rate', () => {
    const table = { m: { input: 2, output: 10 } };
    const cost = estimateCostUsd('m', { inputTokens: 1_000_000, outputTokens: 500_000, cacheReadTokens: 1_000_000 }, table);
    // 1M * $2 + 0.5M * $10 + 1M cache reads * $2 = 2 + 5 + 2
    expect(cost).toBeCloseTo(9, 10);
  });

  it('returns null for an unpriced model', () => {
    expect(estimateCostUsd('unknown-model', { inputTokens: 10 }, {})).toBeNull();
  });

  it('records tokens for every model, and cost only when priced', async () => {
    const table = { 'priced-model': { input: 1, output: 1 } };
    expect(recordModelUsage({ model: 'priced-model', feature: 'assist', usage: { inputTokens: 2_000_000, outputTokens: 0 }, table })).toBe(2);
    expect(recordModelUsage({ model: 'free-model', feature: 'grid', usage: { inputTokens: 5, outputTokens: 7 }, table: {} })).toBeNull();
    const text = await metricsText();
    expect(text).toContain('edura_model_tokens_total{model="priced-model",kind="input",feature="assist"} 2000000');
    expect(text).toContain('edura_model_tokens_total{model="free-model",kind="output",feature="grid"} 7');
    expect(text).toContain('edura_model_cost_usd_total{model="priced-model",feature="assist"} 2');
    expect(text).not.toContain('edura_model_cost_usd_total{model="free-model"');
  });
});

describe('queue gauges', () => {
  it('reports counts per queue and state and survives a failing queue', async () => {
    const good = { getJobCounts: async () => ({ waiting: 3, active: 1, delayed: 2, completed: 9, failed: 0, paused: 0, prioritized: 0 }) };
    const broken = { getJobCounts: async () => { throw new Error('redis down'); } };
    registerQueueMetrics([{ name: 'grid', queue: good }, { name: 'ingest', queue: broken }], { ttlMs: 0 });
    const text = await metricsText();
    expect(text).toContain('edura_queue_jobs{queue="grid",state="waiting"} 3');
    expect(text).toContain('edura_queue_jobs{queue="grid",state="delayed"} 2');
    expect(text).not.toContain('queue="ingest"');
  });
});
