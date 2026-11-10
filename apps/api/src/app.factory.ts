import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { and, eq, getDb, isNull, loadEnv, workflows } from '@edura/db';
import { AppModule } from './app.module.js';
import { ai } from './common/lazy.js';

/** Builds the configured Nest application (shared by main.ts and the e2e tests). */
export async function createApp(opts: { logger?: boolean } = {}): Promise<NestExpressApplication> {
  loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
  });
  app.setGlobalPrefix('api');
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '2mb' });
  const origins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()).filter(Boolean);
  app.enableCors({
    origin: origins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['Content-Disposition'],
  });
  app.enableShutdownHooks();
  return app;
}

/** Upserts the built-in workflows (workspaceId = null), matched by name. */
export async function upsertSystemWorkflows(): Promise<number> {
  const logger = new Logger('Boot');
  let defs: ReturnType<typeof ai>['SYSTEM_WORKFLOWS'];
  try {
    defs = ai().SYSTEM_WORKFLOWS;
  } catch (err) {
    logger.warn(`system workflows not loaded (@edura/ai unavailable): ${(err as Error).message}`);
    return 0;
  }
  const db = getDb();
  for (const wf of defs ?? []) {
    const [existing] = await db.select({ id: workflows.id, definition: workflows.definition, description: workflows.description, category: workflows.category })
      .from(workflows).where(and(isNull(workflows.workspaceId), eq(workflows.name, wf.name))).limit(1);
    if (!existing) {
      await db.insert(workflows).values({
        workspaceId: null, ownerId: null, name: wf.name, description: wf.description, category: wf.category,
        definition: wf.definition, published: true,
      });
    } else if (
      JSON.stringify(existing.definition) !== JSON.stringify(wf.definition)
      || existing.description !== wf.description || existing.category !== wf.category
    ) {
      await db.update(workflows)
        .set({ description: wf.description, category: wf.category, definition: wf.definition, published: true, updatedAt: new Date() })
        .where(eq(workflows.id, existing.id));
    }
  }
  return defs?.length ?? 0;
}
