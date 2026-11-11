import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { isIgnoredTracePath, otelEnabled } from './config.js';

/**
 * Tracing entry point. Load it with `node --import ./dist/instrumentation.js` (before the app code) so the HTTP,
 * Express, ioredis and fetch instrumentations can patch their modules. Importing this file does nothing by itself.
 * Without OTEL_EXPORTER_OTLP_ENDPOINT, `startTracing` returns false and no exporter or SDK is created.
 */

export interface TracingOptions {
  /** Used as service.name unless OTEL_SERVICE_NAME is already set. */
  serviceName: string;
}

let sdk: NodeSDK | null = null;

/** Starts the Node SDK when an OTLP endpoint is configured. Returns whether tracing is now active. */
export function startTracing(opts: TracingOptions): boolean {
  if (sdk) return true;
  loadDotEnv();
  if (!otelEnabled()) return false;
  if (!process.env.OTEL_SERVICE_NAME) process.env.OTEL_SERVICE_NAME = opts.serviceName;

  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME,
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      new HttpInstrumentation({ ignoreIncomingRequestHook: (req) => isIgnoredTracePath(req.url) }),
      new ExpressInstrumentation(),
      new IORedisInstrumentation(),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  installSignalFlush();
  return true;
}

/**
 * The OTLP endpoint is usually in the monorepo .env, which the apps only load later in main.ts. Read it here so that
 * the SDK sees it too. Variables already set in the environment win.
 */
function loadDotEnv(): void {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const file = resolve(dir, '.env');
    if (existsSync(file)) {
      try {
        process.loadEnvFile(file);
      } catch {
        // Unreadable .env: continue with the process environment.
      }
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

/** Flushes pending spans and stops the SDK. Safe to call when tracing is off. */
export async function shutdownTracing(): Promise<void> {
  const current = sdk;
  sdk = null;
  if (!current) return;
  try {
    await current.shutdown();
  } catch (err) {
    // An unreachable collector must never crash the app on its way out.
    process.stderr.write(`[observability] trace flush failed: ${(err as Error).message}\n`);
  }
}

/**
 * Flush spans on SIGTERM / SIGINT, but only when nothing else handles the signal. If the app has its own handler it
 * shuts down gracefully and flushes on its own exit path; this hook then must not exit the process itself.
 */
function installSignalFlush(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      if (process.listenerCount(signal) > 1) return;
      void shutdownTracing().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
    });
  }
}
