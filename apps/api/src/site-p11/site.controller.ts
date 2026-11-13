import { BadRequestException, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import type { z } from 'zod';
import { redisConnection } from '@edura/queue';
import { academyProgress, and, count, eq, getDb } from '@edura/db';
import { ACADEMY_LESSON_ID, ACADEMY_MAX_LESSONS, AcademyProgressPutSchema, type AcademyProgressDTO } from '@edura/shared';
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

// Academy lesson progress (Phase 13 — A1: moved from a Redis hash per user to Postgres, so it survives Redis restarts
// and can be reported per cohort). Same API contract. Progress still in the old Redis hash (edura:academy:<userId>) is
// copied on first read and the hash is then deleted; when Redis is unreachable the read just uses Postgres.
const LESSON_ID = ACADEMY_LESSON_ID;
const MAX_LESSONS = ACADEMY_MAX_LESSONS;
const PutSchema = AcademyProgressPutSchema;
const key = (userId: string) => `edura:academy:${userId}`;

async function migrateRedisProgress(userId: string): Promise<void> {
  let legacy: Record<string, string> = {};
  try {
    legacy = await timeout(redisConnection().hgetall(key(userId)), 1500, {});
  } catch { return; /* Redis down: nothing to migrate now */ }
  const entries = Object.entries(legacy).filter(([id]) => LESSON_ID.test(id)).slice(0, MAX_LESSONS);
  if (entries.length) {
    await getDb().insert(academyProgress).values(entries.map(([lessonId, at]) => {
      const d = new Date(at);
      return { userId, lessonId, completedAt: Number.isNaN(d.getTime()) ? new Date() : d };
    })).onConflictDoNothing();
  }
  if (Object.keys(legacy).length) await redisConnection().del(key(userId)).catch(() => undefined);
}

async function readProgress(userId: string): Promise<Record<string, string>> {
  const rows = await getDb().select().from(academyProgress).where(eq(academyProgress.userId, userId));
  return Object.fromEntries(rows.map((r) => [r.lessonId, r.completedAt.toISOString()]));
}

@Controller('academy')
export class AcademyController {
  @Get('progress')
  @AllowViewer()
  async progress(@Auth() auth: AuthContext): Promise<AcademyProgressDTO> {
    await migrateRedisProgress(auth.user.id);
    return { completed: await readProgress(auth.user.id) };
  }

  @Put('progress/:lessonId')
  @AllowViewer()
  @HttpCode(200)
  async set(@Auth() auth: AuthContext, @Param('lessonId') lessonId: string, @ZBody(PutSchema) body: z.infer<typeof PutSchema>): Promise<AcademyProgressDTO> {
    if (!LESSON_ID.test(lessonId)) throw new BadRequestException('Invalid lesson id');
    await migrateRedisProgress(auth.user.id);
    const db = getDb();
    const userId = auth.user.id;
    if (body.done) {
      const [{ n }] = await db.select({ n: count() }).from(academyProgress).where(eq(academyProgress.userId, userId));
      const [has] = await db.select({ id: academyProgress.lessonId }).from(academyProgress)
        .where(and(eq(academyProgress.userId, userId), eq(academyProgress.lessonId, lessonId))).limit(1);
      if (!has && Number(n) >= MAX_LESSONS) throw new BadRequestException('Too many lessons recorded');
      await db.insert(academyProgress).values({ userId, lessonId, completedAt: new Date() })
        .onConflictDoUpdate({ target: [academyProgress.userId, academyProgress.lessonId], set: { completedAt: new Date() } });
    } else {
      await db.delete(academyProgress).where(and(eq(academyProgress.userId, userId), eq(academyProgress.lessonId, lessonId)));
    }
    return { completed: await readProgress(userId) };
  }
}
