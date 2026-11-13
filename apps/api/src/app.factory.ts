import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { Logger, type RawBodyRequest } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import helmet from 'helmet';
import { and, eq, getDb, isNull, loadEnv, workflows } from '@edura/db';
import { AppModule } from './app.module.js';
import { ai } from './common/lazy.js';

/** Builds the configured Nest application (shared by main.ts and the e2e tests). */
export async function createApp(opts: { logger?: boolean } = {}): Promise<NestExpressApplication> {
  loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
    // Phase 4: webhooks (Slack, inbound email) verify signatures over the exact bytes: req.rawBody.
    rawBody: true,
  });
  app.setGlobalPrefix('api');
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cookieParser());
  // Inbound email webhooks carry base64 attachments: a larger limit on that route only (parsed first, so
  // the global 2 MB parser skips it). Raw bytes are kept for signature checks.
  app.use('/api/channels/email', json({ limit: '40mb', verify: (req: RawBodyRequest<IncomingMessage>, _res: unknown, buf: Buffer) => { req.rawBody = buf; } }));
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { extended: false, limit: '1mb' });
  // Phase 12: browser-based MCP clients (any origin) may call the MCP endpoint, the OAuth token / registration /
  // revocation endpoints and the discovery metadata. These authenticate with bearer tokens only (never the session
  // cookie), so a wildcard origin WITHOUT credentials is safe. The consent page and every other route keep the
  // credentialed WEB_ORIGIN policy below.
  const MCP_PUBLIC = /^\/(?:api\/mcp(?:\/|$|\?)|api\/oauth\/(?:token|register|revoke)(?:$|\?)|(?:api\/)?\.well-known\/oauth-)/;
  app.use((req: IncomingMessage & { path?: string; method?: string }, res: { setHeader(k: string, v: string): void; statusCode: number; end(): void }, next: () => void) => {
    const path = req.url ?? '';
    if (!MCP_PUBLIC.test(path)) return next();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, Retry-After');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID');
      res.setHeader('Access-Control-Max-Age', '600');
      res.statusCode = 204;
      return res.end();
    }
    return next();
  });
  const origins = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()).filter(Boolean);
  const credentialed = {
    origin: origins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['Content-Disposition', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After'],
  };
  // The MCP-public paths were answered above with their own wildcard policy; `origin: false` makes the credentialed
  // policy skip them entirely (otherwise it would add Access-Control-Allow-Credentials, which browsers reject with *).
  app.enableCors((req: { url?: string }, cb: (err: Error | null, opts: object) => void) => cb(null, MCP_PUBLIC.test(req.url ?? '') ? { origin: false } : credentialed));
  app.enableShutdownHooks();
  // Built-in workflows exist in every app instance (server, tests, tools), like the matter templates; matter
  // templates reference them by name.
  try {
    const n = await upsertSystemWorkflows();
    if (n) new Logger('Boot').log(`system workflows synced (${n})`);
  } catch (err) {
    new Logger('Boot').error(`could not sync system workflows: ${(err as Error).message}`);
  }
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
