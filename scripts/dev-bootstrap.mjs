#!/usr/bin/env node
/**
 * One-step local recovery after the Docker database is new or empty:
 *   pnpm dev:bootstrap            (needs `docker compose up -d` and a running API on :4000)
 * 1. applies the database migrations;
 * 2. creates the local demo account if it does not exist;
 * 3. seeds the demo workspace (scripts/seed-demo.mjs) if it has no Vault projects yet.
 * Safe to re-run: steps that are already done are skipped. For local development only.
 */
import { spawnSync } from 'node:child_process';

const BASE = process.env.EDURA_API ?? 'http://localhost:4000/api';
const EMAIL = process.env.DEMO_EMAIL ?? 'demo@edura.test';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026';
const log = (...m) => console.log('[bootstrap]', ...m);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error(`FAIL: ${cmd} ${args.join(' ')}`); process.exit(1); }
};

log('applying migrations');
run('pnpm', ['db:migrate']);

log(`waiting for the API at ${BASE}`);
for (let i = 0; ; i++) {
  try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not up yet */ }
  if (i > 60) { console.error('FAIL: the API is not reachable. Start it (pnpm --filter @edura/api start) and re-run.'); process.exit(1); }
  await wait(2000);
}

let cookie = '';
const login = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
if (login.ok) {
  cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  log('demo account exists');
} else {
  log('creating the demo account');
  const r = await fetch(`${BASE}/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: 'Demo User', workspaceName: 'Demo LLP' }) });
  if (!r.ok) { console.error(`FAIL: signup ${r.status} ${(await r.text()).slice(0, 200)}`); process.exit(1); }
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
}

const projects = await (await fetch(`${BASE}/projects`, { headers: { cookie } })).json();
const count = (Array.isArray(projects) ? projects : projects.items ?? projects.projects ?? []).length;
if (count > 0) {
  log(`demo workspace already has ${count} Vault project(s); skipping the seed`);
} else {
  log('seeding demo data (uses the configured model; takes a few minutes)');
  run('node', ['scripts/seed-demo.mjs', '--base', BASE]);
}
log(`done. Sign in at http://localhost:3000 as ${EMAIL}`);
