import { getDb, sql } from '@edura/db';
import { redisConnection } from '@edura/queue';

export interface DependencyStatus {
  db: boolean;
  redis: boolean;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Postgres and Redis reachability, each bounded by a timeout so a hung dependency cannot hang the probe. */
export async function checkDependencies(timeoutMs = 2000): Promise<DependencyStatus> {
  const [db, redis] = await Promise.all([
    withTimeout(getDb().execute(sql`select 1`), timeoutMs).then(() => true, () => false),
    withTimeout(redisConnection().ping(), timeoutMs).then((r) => r === 'PONG', () => false),
  ]);
  return { db, redis };
}
