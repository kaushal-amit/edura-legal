import type { Job } from 'bullmq';
import { enqueueSiem, redisConnection, tryLock, type SiemJob } from '@edura/queue';
import { checkAllCustomerKeys, shipSiemDestination, siemDestinationsDue, type ShipResult } from '@edura/ai';

// Phase 5 — Enterprise hardening (agent S). process(): consumer for the 'siem' queue (registered in main.ts).
// tick(): about once a minute under a Redis lock — queues destinations with new audit events (respecting each
// one's backoff) and health-checks customer-managed keys every 10 minutes.

/** Ships one destination; a per-destination lock keeps two jobs from sending the same batch twice. */
export async function shipDestination(destinationId: string): Promise<ShipResult | null> {
  const lock = `siem:${destinationId}`;
  if (!(await tryLock(lock, 300))) return null;
  try {
    return await shipSiemDestination(destinationId, { maxBatches: 20 });
  } finally {
    await redisConnection().del('edura:lock:' + lock).catch(() => undefined);
  }
}

export async function process(job: Job<SiemJob>): Promise<void> {
  const res = await shipDestination(job.data.destinationId);
  if (res && !res.ok && res.error) {
    // Delivery failures are recorded on the destination with their own backoff; don't make BullMQ retry too.
    console.warn(`[siem] ${job.data.destinationId}: ${res.error}`);
  }
}

let lastKeyCheck = 0;

export async function tick(now: Date): Promise<void> {
  for (const id of await siemDestinationsDue()) await enqueueSiem({ destinationId: id });
  if (now.getTime() - lastKeyCheck >= 10 * 60_000) {
    lastKeyCheck = now.getTime();
    await checkAllCustomerKeys();
  }
}
