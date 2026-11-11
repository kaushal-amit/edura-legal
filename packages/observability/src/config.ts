/**
 * Observability is off unless an OTLP endpoint is configured. Metrics and the trace mixin are cheap and always
 * available; the tracing SDK (`@edura/observability/tracing`) only starts when this returns true.
 */
export function otelEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OTEL_SDK_DISABLED === 'true') return false;
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim());
}

/** Requests that are polled constantly (probes, scrapes) and would only add noise to traces. */
const IGNORED_PATHS = new Set(['/api/health/live', '/api/health/ready', '/api/metrics', '/health', '/live', '/ready', '/metrics']);

export function isIgnoredTracePath(url: string | undefined): boolean {
  if (!url) return false;
  const path = url.split('?')[0] ?? '';
  return IGNORED_PATHS.has(path);
}
