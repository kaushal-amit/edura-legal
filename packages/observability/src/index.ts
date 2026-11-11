// Light entry point: metrics, queue gauges, model usage and the log mixin. The tracing SDK lives in `./tracing`
// (subpath `@edura/observability/tracing`) so that processes which only need metrics never load OpenTelemetry.
export { otelEnabled, isIgnoredTracePath } from './config.js';
export {
  metricsRegistry, registerDefaultMetrics, httpRequestDuration, httpRequests, modelTokens, modelCostUsd,
  recordHttpRequest, normalizeMethod, metricsText, METRICS_CONTENT_TYPE,
} from './metrics.js';
export { registerQueueMetrics, QUEUE_JOB_STATES, type JobCountSource, type NamedQueue } from './queue-metrics.js';
export {
  loadPricing, estimateCostUsd, recordModelUsage, type ModelPrice, type ModelUsage, type PricingTable,
} from './model-usage.js';
export { traceMixin, traceContextFields } from './logging.js';
