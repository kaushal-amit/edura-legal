#!/usr/bin/env node
/**
 * Warms up the Next.js dev server: requests every app route once so Turbopack compiles them up front, instead of on
 * the first click (the 2–8 s pauses you otherwise see the first time each page is opened in development).
 *
 *   pnpm dev            # in one terminal
 *   pnpm dev:warm       # in another, once the dev server says "Ready"
 *
 * Production builds don't need this (pages are compiled ahead of time and prefetched).
 */
const BASE = process.argv.find((a) => a.startsWith('http')) ?? 'http://localhost:3000';
const ROUTES = [
  '/', '/login', '/vault', '/grids', '/documents', '/contracts', '/contracts/playbooks', '/contracts/obligations', '/contracts/portfolio',
  '/matters', '/chronologies', '/research', '/intake', '/spaces', '/workflows', '/workflows/new', '/agents', '/agents/builder',
  '/agents/schedules', '/library', '/watch', '/graph', '/insights', '/quality', '/governance', '/notifications', '/help', '/translate',
  '/scan', '/support', '/settings', '/assist/styles', '/pricing', '/welcome', '/status',
  // Dynamic routes compile once for any id (the page handles "not found" itself).
  '/t/00000000-0000-0000-0000-000000000000', '/vault/00000000-0000-0000-0000-000000000000',
  '/vault/00000000-0000-0000-0000-000000000000/grids/00000000-0000-0000-0000-000000000000',
  '/contracts/00000000-0000-0000-0000-000000000000', '/matters/00000000-0000-0000-0000-000000000000',
  '/chronologies/00000000-0000-0000-0000-000000000000', '/documents/00000000-0000-0000-0000-000000000000',
  '/research/00000000-0000-0000-0000-000000000000', '/agents/00000000-0000-0000-0000-000000000000',
  '/workflows/00000000-0000-0000-0000-000000000000', '/intake/00000000-0000-0000-0000-000000000000',
];

async function ready() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/login')).ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

if (!(await ready())) { console.error(`No dev server answering at ${BASE}. Start it with: pnpm dev`); process.exit(1); }
const t0 = Date.now();
let done = 0;
// Two at a time: compiling is CPU-bound, so more parallelism just slows each one down.
const queue = [...ROUTES];
async function worker() {
  for (let r = queue.shift(); r; r = queue.shift()) {
    const s = Date.now();
    try {
      const res = await fetch(BASE + r, { redirect: 'manual', headers: { cookie: 'edura_session=warmup' } });
      await res.arrayBuffer();
      console.log(`${String(++done).padStart(2)}/${ROUTES.length} ${r.padEnd(60)} ${res.status} ${Date.now() - s}ms`);
    } catch (e) {
      console.log(`${String(++done).padStart(2)}/${ROUTES.length} ${r.padEnd(60)} failed: ${(e).message}`);
    }
  }
}
await Promise.all([worker(), worker()]);
console.log(`\nWarmed ${ROUTES.length} routes in ${Math.round((Date.now() - t0) / 1000)}s. First clicks are now fast in development.`);
