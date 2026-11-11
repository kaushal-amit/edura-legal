// Loaded before the app: `node --import ./dist/instrumentation.js dist/main.js`.
// Does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set (in the environment or the monorepo .env).
import { startTracing } from '@edura/observability/tracing';

startTracing({ serviceName: 'edura-api' });
