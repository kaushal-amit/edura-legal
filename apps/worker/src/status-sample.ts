// Phase 11 — B4: the worker writes a health sample every tick (about once a minute) for the public /status page.
// Counters per UTC day in a Redis hash (keys mirror apps/api/src/site-p11/status.ts), plus a short-lived heartbeat
// the status endpoint reads to tell whether the ingest worker is running.
import { getDb, sql } from '@edura/db';
import { redisConnection } from '@edura/queue';

const UPTIME_KEY = 'edura:status:uptime';
const HEARTBEAT_KEY = 'edura:status:worker-heartbeat';
const KEEP_DAYS = 100;

export async function recordStatusSample(now = new Date()): Promise<void> {
  const redis = redisConnection();
  const db = await getDb().execute(sql`select 1`).then(() => true, () => false);
  const day = now.toISOString().slice(0, 10);
  await redis.set(HEARTBEAT_KEY, now.toISOString(), 'EX', 180);
  await redis.hincrby(UPTIME_KEY, `${day}:total`, 1);
  if (db) await redis.hincrby(UPTIME_KEY, `${day}:ok`, 1);
  // Drop fields older than KEEP_DAYS once a day (at the first sample after 00:00 UTC).
  if (now.getUTCHours() === 0 && now.getUTCMinutes() === 0) {
    const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    const fields = (await redis.hkeys(UPTIME_KEY)).filter((f) => f.slice(0, 10) < cutoff);
    if (fields.length) await redis.hdel(UPTIME_KEY, ...fields);
  }
}
