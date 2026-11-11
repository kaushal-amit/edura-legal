import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** One process-wide registry. Served at GET /api/metrics (API) and GET /metrics (worker health port). */
export const metricsRegistry = new Registry();

let defaultsRegistered = false;
/** Node process metrics (CPU, memory, event loop lag). Cheap to collect, so registered once per process. */
export function registerDefaultMetrics(): void {
  if (defaultsRegistered) return;
  defaultsRegistered = true;
  collectDefaultMetrics({ register: metricsRegistry, prefix: 'edura_' });
}

export const httpRequestDuration = new Histogram({
  name: 'edura_http_request_duration_seconds',
  help: 'HTTP request duration in seconds, by method, matched route and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [metricsRegistry],
});

export const httpRequests = new Counter({
  name: 'edura_http_requests_total',
  help: 'HTTP requests served, by method, matched route and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [metricsRegistry],
});

/** Model tokens by kind (input, output, cache_read, cache_write) and feature label (e.g. assist, grid). */
export const modelTokens = new Counter({
  name: 'edura_model_tokens_total',
  help: 'Model tokens used, by model, kind and feature',
  labelNames: ['model', 'kind', 'feature'] as const,
  registers: [metricsRegistry],
});

/** Estimated model cost in USD. Only incremented for models with a configured price (EDURA_MODEL_PRICING_JSON). */
export const modelCostUsd = new Counter({
  name: 'edura_model_cost_usd_total',
  help: 'Estimated model cost in USD, by model and feature (only priced models)',
  labelNames: ['model', 'feature'] as const,
  registers: [metricsRegistry],
});

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/** Normalises a method so unexpected verbs cannot blow up label cardinality. */
export function normalizeMethod(method: string | undefined): string {
  const m = (method ?? 'GET').toUpperCase();
  return KNOWN_METHODS.has(m) ? m : 'OTHER';
}

/** Records one finished HTTP request. `route` must be the route template (for example /api/files/:id), never the raw URL. */
export function recordHttpRequest(method: string | undefined, route: string, statusCode: number, seconds: number): void {
  const labels = { method: normalizeMethod(method), route, status_code: String(statusCode) };
  httpRequestDuration.observe(labels, seconds);
  httpRequests.inc(labels);
}

/** Prometheus text exposition for the whole registry. */
export async function metricsText(): Promise<string> {
  return metricsRegistry.metrics();
}

export const METRICS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
