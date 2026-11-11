import { isSpanContextValid, trace } from '@opentelemetry/api';

/** trace_id and span_id of the active span, or nothing when there is no valid span. */
export function traceContextFields(): { trace_id?: string; span_id?: string } {
  const span = trace.getActiveSpan();
  if (!span) return {};
  const ctx = span.spanContext();
  if (!isSpanContextValid(ctx)) return {};
  return { trace_id: ctx.traceId, span_id: ctx.spanId };
}

/**
 * Pino mixin: `pino({ mixin: traceMixin })` adds trace_id and span_id to every log line written inside a request or job
 * that has an active span. Outside a span it adds nothing. It works without the SDK too (no span, no fields).
 */
export function traceMixin(): { trace_id?: string; span_id?: string } {
  return traceContextFields();
}
