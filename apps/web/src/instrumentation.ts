// Next.js instrumentation hook. Traces are sent only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
// The import sits inside the NEXT_RUNTIME check (Next's documented pattern) so the edge bundle drops it: the
// OpenTelemetry Node SDK needs Node built-ins (`stream`, gRPC) that the edge runtime does not have.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./instrumentation-node');
  }
}
