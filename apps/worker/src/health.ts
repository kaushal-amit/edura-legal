import { createServer, type Server, type ServerResponse } from 'node:http';
import { Queue } from 'bullmq';
import { getDb, sql } from '@edura/db';
import { QUEUES, queuePrefix, redisConnection } from '@edura/queue';
import { METRICS_CONTENT_TYPE, metricsText, registerDefaultMetrics, registerQueueMetrics } from '@edura/observability';

/**
 * Health and metrics on a separate port (WORKER_HEALTH_PORT, default 9464):
 *   GET /live     the process is up
 *   GET /ready    Postgres and Redis answer (503 otherwise)
 *   GET /metrics  Prometheus text, including edura_queue_jobs{queue,state} for KEDA
 * Started from main.ts with `startHealthServer(Number(process.env.WORKER_HEALTH_PORT ?? 9464))`.
 */
export const DEFAULT_WORKER_HEALTH_PORT = 9464;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function dependencies(): Promise<{ db: boolean; redis: boolean }> {
  const [db, redis] = await Promise.all([
    withTimeout(getDb().execute(sql`select 1`), 2000).then(() => true, () => false),
    withTimeout(redisConnection().ping(), 2000).then((r) => r === 'PONG', () => false),
  ]);
  return { db, redis };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Starts the health and metrics server. Resolves once it is listening. */
export function startHealthServer(port: number = Number(process.env.WORKER_HEALTH_PORT ?? DEFAULT_WORKER_HEALTH_PORT)): Promise<Server> {
  registerDefaultMetrics();
  // One BullMQ Queue object per queue name, all on the shared Redis connection. They are only used for getJobCounts.
  const queues = Object.values(QUEUES).map((name) => ({
    name,
    queue: new Queue(name, { connection: redisConnection(), prefix: queuePrefix() }),
  }));
  registerQueueMetrics(queues);

  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (path === '/live') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (path === '/ready') {
      dependencies().then((deps) => {
        const ok = deps.db && deps.redis;
        sendJson(res, ok ? 200 : 503, { ok, ...deps });
      }, () => sendJson(res, 503, { ok: false }));
      return;
    }
    if (path === '/metrics') {
      metricsText().then((text) => {
        res.writeHead(200, { 'Content-Type': METRICS_CONTENT_TYPE });
        res.end(text);
      }, () => sendJson(res, 500, { error: 'metrics unavailable' }));
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  });

  return new Promise<Server>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}
