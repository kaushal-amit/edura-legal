import { BadRequestException, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { redisConnection } from '@edura/queue';
import { ai, sources } from '../common/lazy.js';
import { usingMockLlm } from '../common/mappers.js';
import { dependenciesOk } from './deps.js';
import { AllowViewer, Auth, Public, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import {
  STATUS_HEARTBEAT_KEY, STATUS_UPTIME_KEY, buildUptime, overallUptime, worstState, type ComponentState,
} from './status.js';

export interface StatusComponent { id: 'api' | 'assist' | 'ingest' | 'search' | 'email' | 'sources'; state: ComponentState; detail: string | null }
export interface StatusDTO {
  checkedAt: string;
  overall: ComponentState;
  components: StatusComponent[];
  uptime: { overall: number | null; days: { date: string; uptime: number | null }[] };
}

const timeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

let cache: { at: number; value: StatusDTO } | null = null;
const CACHE_MS = 15_000;

/** Public status: component health plus 90 days of stored uptime samples (the worker writes them). */
@Controller('status')
export class StatusController {
  @Public()
  @Get()
  async status(): Promise<StatusDTO> {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
    const now = new Date();
    const deps = await dependenciesOk();
    let heartbeat = false;
    let hash: Record<string, string> = {};
    if (deps.redis) {
      try {
        const r = redisConnection();
        const [hb, h] = await Promise.all([r.exists(STATUS_HEARTBEAT_KEY), r.hgetall(STATUS_UPTIME_KEY)]);
        heartbeat = hb === 1; hash = h;
      } catch { /* treated as no data */ }
    }
    const mock = usingMockLlm();
    const email = (() => { try { return ai().emailTransportStatus().banner; } catch { return false; } })();
    let unreachable = 0;
    try {
      const list = sources().listSources();
      const health = await timeout(Promise.all(list.map((s) => sources().sourceHealth(s.id).catch(() => ({ ok: true })))), 3000, [] as { ok: boolean }[]);
      unreachable = health.filter((h) => !h.ok).length;
    } catch { /* sources package unavailable: no signal */ }

    const components: StatusComponent[] = [
      { id: 'api', state: 'operational', detail: null },
      { id: 'assist', state: !deps.db ? 'down' : mock ? 'degraded' : 'operational', detail: mock ? 'demo-model' : null },
      { id: 'ingest', state: !deps.redis ? 'down' : heartbeat ? 'operational' : 'degraded', detail: deps.redis && !heartbeat ? 'worker-silent' : null },
      { id: 'search', state: deps.db ? 'operational' : 'down', detail: null },
      { id: 'email', state: email ? 'degraded' : 'operational', detail: email ? 'log-only' : null },
      { id: 'sources', state: unreachable ? 'degraded' : 'operational', detail: unreachable ? String(unreachable) : null },
    ];
    const days = buildUptime(hash, now);
    const value: StatusDTO = { checkedAt: now.toISOString(), overall: worstState(components.map((c) => c.state)), components, uptime: { overall: overallUptime(days), days } };
    cache = { at: Date.now(), value };
    return value;
  }
}

// Academy lesson progress: one Redis hash per user (lesson id -> completion time). Small, per user, no migration.
const LESSON_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const MAX_LESSONS = 200;
const PutSchema = z.object({ done: z.boolean() });
const key = (userId: string) => `edura:academy:${userId}`;

@Controller('academy')
export class AcademyController {
  @Get('progress')
  @AllowViewer()
  async progress(@Auth() auth: AuthContext): Promise<{ completed: Record<string, string> }> {
    return { completed: await redisConnection().hgetall(key(auth.user.id)) };
  }

  @Put('progress/:lessonId')
  @AllowViewer()
  @HttpCode(200)
  async set(@Auth() auth: AuthContext, @Param('lessonId') lessonId: string, @ZBody(PutSchema) body: z.infer<typeof PutSchema>): Promise<{ completed: Record<string, string> }> {
    if (!LESSON_ID.test(lessonId)) throw new BadRequestException('Invalid lesson id');
    const r = redisConnection();
    const k = key(auth.user.id);
    if (body.done) {
      if (!(await r.hexists(k, lessonId)) && (await r.hlen(k)) >= MAX_LESSONS) throw new BadRequestException('Too many lessons recorded');
      await r.hset(k, lessonId, new Date().toISOString());
    } else await r.hdel(k, lessonId);
    return { completed: await r.hgetall(k) };
  }
}
