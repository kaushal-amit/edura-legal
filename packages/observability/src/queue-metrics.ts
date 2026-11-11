import { Gauge } from 'prom-client';
import { metricsRegistry } from './metrics.js';

/** The subset of a BullMQ Queue that the gauges need. Structural, so this package does not depend on bullmq. */
export interface JobCountSource {
  getJobCounts(...types: string[]): Promise<Record<string, number>>;
}

export interface NamedQueue {
  name: string;
  queue: JobCountSource;
}

export const QUEUE_JOB_STATES = ['waiting', 'active', 'delayed', 'completed', 'failed', 'paused', 'prioritized'] as const;

let registered = false;

/**
 * BullMQ queue gauges: edura_queue_jobs{queue,state}. Counts are read at scrape time and cached for `ttlMs` so that a
 * busy scraper does not hit Redis more than needed. A queue that cannot be read is skipped, never fails the scrape.
 * KEDA scales the worker on waiting + active + delayed, which is why delayed jobs are included.
 */
export function registerQueueMetrics(queues: NamedQueue[], opts: { ttlMs?: number } = {}): void {
  if (registered) return;
  registered = true;
  const ttlMs = opts.ttlMs ?? 5_000;
  let cachedAt = 0;

  const gauge = new Gauge({
    name: 'edura_queue_jobs',
    help: 'BullMQ job counts per queue and state',
    labelNames: ['queue', 'state'] as const,
    registers: [metricsRegistry],
    collect: async () => {
      const now = Date.now();
      if (now - cachedAt < ttlMs) return;
      cachedAt = now;
      const results = await Promise.all(queues.map(async ({ name, queue }) => {
        try {
          return { name, counts: await queue.getJobCounts(...QUEUE_JOB_STATES) };
        } catch {
          return { name, counts: null };
        }
      }));
      gauge.reset();
      for (const { name, counts } of results) {
        if (!counts) continue;
        for (const state of QUEUE_JOB_STATES) {
          gauge.set({ queue: name, state }, counts[state] ?? 0);
        }
      }
    },
  });
}

/** Test helper: forgets that queue gauges were registered. */
export function resetQueueMetricsForTests(): void {
  registered = false;
}
