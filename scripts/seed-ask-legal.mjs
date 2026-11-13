#!/usr/bin/env node
/**
 * Phase 13 — L1: local demo data for Ask Legal (development only). Needs the docker Postgres + Redis, built packages
 * (`pnpm --filter @edura/api build`) and an API with the Ask Legal routes (EDURA_API, default http://localhost:4000/api).
 *   node scripts/seed-ask-legal.mjs
 * In the demo account's workspace it creates (once): a "Company policies" Vault project with two short policies
 * (processed in this process), switches Ask Legal on with that project as approved knowledge, and adds a business
 * colleague on a free requester seat:
 *   REQUESTER_EMAIL / REQUESTER_PASSWORD (defaults below) — local test account only, never a real credential.
 * Safe to re-run.
 */
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const db = require('@edura/db');
const retrieval = require('@edura/retrieval');
const bcrypt = require('bcryptjs');

const BASE = process.env.EDURA_API ?? 'http://localhost:4000/api';
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? 'demo@edura.test';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026';
const REQUESTER_EMAIL = process.env.REQUESTER_EMAIL ?? 'sales.requester@edura.test';
const REQUESTER_PASSWORD = process.env.REQUESTER_PASSWORD ?? 'Ask-Legal-Requester-2026';
const PROJECT = 'Company policies (Ask Legal)';
const log = (...m) => console.log('[ask-legal seed]', ...m);

const POLICIES = [
  ['gifts-and-hospitality-policy.txt', 'GIFTS AND HOSPITALITY POLICY. Employees may accept gifts and hospitality from suppliers or customers worth up to 50 EUR per person per year. '
    + 'Any gift above 50 EUR must be declared to Compliance within five working days and politely returned. Cash or cash equivalents, such as gift cards, are never allowed. '
    + 'Hospitality such as a business meal is acceptable when it is modest, infrequent and the host attends.'],
  ['contracting-policy.txt', 'CONTRACTING POLICY. Sales staff may sign the standard customer order form without Legal review when the contract value is below 100,000 EUR and no terms are changed. '
    + 'Customer payment terms are 30 days from invoice. Any change to liability, indemnity or governing law needs Legal approval. '
    + 'Mutual NDAs on the company template may be signed by any manager.'],
];

db.loadEnv();
const d = db.getDb();
const [demo] = await d.select().from(db.users).where(db.eq(db.sql`lower(${db.users.email})`, DEMO_EMAIL.toLowerCase())).limit(1);
if (!demo) { console.error(`FAIL: ${DEMO_EMAIL} does not exist (run pnpm dev:bootstrap first)`); process.exit(1); }
const [own] = await d.select().from(db.memberships)
  .where(db.and(db.eq(db.memberships.userId, demo.id), db.inArray(db.memberships.role, ['owner', 'admin']))).orderBy(db.memberships.createdAt).limit(1);
const workspaceId = own.workspaceId;

const login = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }) });
if (!login.ok) { console.error(`FAIL: demo login ${login.status}`); process.exit(1); }
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const call = async (method, path, body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};

let [project] = await d.select().from(db.projects)
  .where(db.and(db.eq(db.projects.workspaceId, workspaceId), db.eq(db.projects.name, PROJECT), db.isNull(db.projects.deletedAt))).limit(1);
if (!project) {
  project = await call('POST', '/projects', { name: PROJECT, description: 'Approved policies the business can ask about.' });
  for (const [name, text] of POLICIES) {
    const f = await retrieval.saveUpload({ workspaceId, userId: demo.id, projectId: project.id, name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await retrieval.ingestFile(f.id);
  }
  log('created and processed', PROJECT);
}

const cfg = await call('GET', '/ask-legal/admin/config');
const { updatedAt: _u, sourceProjects: _s, playbooks: _p, askPath: _a, ...rest } = cfg;
if (!cfg.enabled || !cfg.sources.some((s) => s.projectId === project.id)) {
  await call('PUT', '/ask-legal/admin/config', { ...rest, enabled: true, sources: [...cfg.sources.filter((s) => s.projectId !== project.id), { projectId: project.id, kind: 'policy' }] });
  log('Ask Legal switched on with', PROJECT);
}

let [req] = await d.select().from(db.users).where(db.eq(db.sql`lower(${db.users.email})`, REQUESTER_EMAIL.toLowerCase())).limit(1);
if (!req) {
  [req] = await d.insert(db.users).values({ email: REQUESTER_EMAIL, name: 'Sam Sales', passwordHash: await bcrypt.hash(REQUESTER_PASSWORD, 10) }).returning();
  log('created requester', REQUESTER_EMAIL);
}
await d.insert(db.memberships).values({ workspaceId, userId: req.id, role: 'requester' }).onConflictDoNothing();
await db.closeDb();
try { require('@edura/queue').redisConnection().disconnect(); } catch { /* never opened */ }
log('done');
