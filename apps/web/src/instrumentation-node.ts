// Node.js-runtime half of instrumentation.ts (never part of the edge bundle).
import { startTracing } from '@edura/observability/tracing';

startTracing({ serviceName: 'edura-web' });
