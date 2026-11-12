// Shared bootstrap for the Phase 8 - H e2e suites (org context, watch gap analysis, matter facts).
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { enablePreview } from './p11-preview-helper.js'; // Phase 11 — B3
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

const require = createRequire(import.meta.url);
export const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

export type Agent = ReturnType<typeof request.agent>;
export const PASSWORD = 'correct-horse-battery';

/** Postgres and Redis reachable (the API boots the queue connections). Created lazily by each suite. */
export async function reachable(table: string): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql.raw(`select 1 from ${table} limit 1`)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}

export interface World {
  app: INestApplication;
  owner: Agent; member: Agent; viewer: Agent;
  workspaceId: string; ownerId: string; memberId: string;
  run: string;
  email: (who: string) => string;
  cleanup: () => Promise<void>;
}

/** Boots the compiled API and signs up an owner (admin), a member and a viewer in one workspace. */
export async function boot(tag: string): Promise<World> {
  const run = randomUUID().slice(0, 8);
  const domain = `${tag}-e2e.edura.test`;
  const email = (who: string) => `${who}-${run}@${domain}`;
  const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
  const app = await createApp({ logger: false });
  await app.init();
  const http = app.getHttpServer();
  const owner = request.agent(http); const member = request.agent(http); const viewer = request.agent(http);
  const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `${tag} ${run}` });
  const workspaceId = res.body.workspace.id as string; const ownerId = res.body.user.id as string;
  let memberId = '';
  for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
    await owner.post('/api/admin/invitations').send({ email: email(who), role });
    const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' });
    if (who === 'member') memberId = r.body.user.id;
  }
  await enablePreview(owner, ['watch_gap_analysis']); // Phase 11 — B3: gap analysis is a preview feature
  const cleanup = async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${domain}`));
    await app.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  };
  return { app, owner, member, viewer, workspaceId, ownerId, memberId, run, email, cleanup };
}
