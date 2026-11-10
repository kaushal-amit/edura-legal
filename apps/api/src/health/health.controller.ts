import { Controller, Get } from '@nestjs/common';
import { getDb, sql } from '@edura/db';
import { redisConnection } from '@edura/queue';
import { usingMockLlm } from '../common/mappers.js';
import { Public } from '../common/types.js';

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Liveness / dependency probe. Public so load balancers and the web app can call it before login. */
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  async health(): Promise<{ ok: true; db: boolean; redis: boolean; llm: 'anthropic' | 'mock' }> {
    const [db, redis] = await Promise.all([
      withTimeout(getDb().execute(sql`select 1`), 3000).then(() => true, () => false),
      withTimeout(redisConnection().ping(), 3000).then((r) => r === 'PONG', () => false),
    ]);
    return { ok: true, db, redis, llm: usingMockLlm() ? 'mock' : 'anthropic' };
  }
}
