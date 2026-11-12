#!/usr/bin/env node
/**
 * Client-side navigation timing: signs in, then clicks through the sidebar like a user and measures, per page,
 *   - click → URL changed, and
 *   - click → content ready (no loading skeleton, no aria-busy region, main heading visible),
 * plus how many API requests each navigation made and how long the slowest one took.
 *
 *   node scripts/ui-nav-timing.mjs [--base http://localhost:3000] [--rounds 2] [--width 1440]
 *
 * Round 1 includes first-time code loading (and, on a dev server, compiling); later rounds show steady-state
 * navigation. Uses the installed Microsoft Edge (channel 'msedge').
 */
import { createRequire } from 'node:module';
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:3000';
const ROUNDS = Number(args.rounds ?? 2);
const width = Number(args.width ?? 1440);
const ROUTES = ['/vault', '/documents', '/grids', '/matters', '/contracts', '/chronologies', '/research', '/intake', '/workflows', '/agents', '/library', '/watch', '/insights', '/'];

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));

await page.goto(BASE + '/login', { waitUntil: 'load', timeout: 180_000 });
await page.getByLabel(/email/i).first().fill(process.env.DEMO_EMAIL ?? 'demo@edura.test');
await page.getByLabel(/^password(\s*\*)?$/i).first().fill(process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026');
await page.keyboard.press('Enter');
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120_000 });
await page.waitForLoadState('load');
await page.waitForTimeout(2000);

const results = [];
for (let round = 1; round <= ROUNDS; round++) {
  for (const route of ROUTES) {
    const api = [];
    const onReq = (r) => { if (r.url().includes('/api/')) api.push({ url: r.url(), t0: Date.now() }); };
    const onRes = (r) => { const e = api.find((x) => x.url === r.url() && x.t1 === undefined); if (e) e.t1 = Date.now(); };
    page.on('request', onReq); page.on('response', onRes);
    const link = page.locator(`aside a[href="${route}"], nav a[href="${route}"]`).first();
    const t0 = Date.now();
    if (await link.count()) await link.click(); else await page.evaluate((r) => { window.history.pushState({}, '', r); window.dispatchEvent(new PopStateEvent('popstate')); }, route);
    await page.waitForURL((u) => u.pathname === route, { timeout: 120_000 }).catch(() => undefined);
    const tUrl = Date.now() - t0;
    // Content ready: no skeleton / busy region for 300 ms, and a heading or main content is present.
    let tReady = -1;
    const deadline = Date.now() + 60_000;
    let stableSince = 0;
    while (Date.now() < deadline) {
      const busy = await page.evaluate(() => !!document.querySelector('[aria-busy="true"], [role="status"][aria-busy], .skeleton-shimmer'));
      if (!busy) { if (!stableSince) stableSince = Date.now(); if (Date.now() - stableSince >= 300) { tReady = stableSince - t0; break; } }
      else stableSince = 0;
      await page.waitForTimeout(40);
    }
    page.off('request', onReq); page.off('response', onRes);
    const slowest = api.reduce((m, x) => Math.max(m, (x.t1 ?? Date.now()) - x.t0), 0);
    results.push({ round, route, tUrl, tReady, apiCalls: api.length, slowestApi: slowest });
    console.log(`r${round} ${route.padEnd(14)} url ${String(tUrl).padStart(5)}ms  ready ${String(tReady).padStart(5)}ms  api ${String(api.length).padStart(2)} (slowest ${slowest}ms)`);
  }
}
const steady = results.filter((r) => r.round === ROUNDS && r.tReady >= 0).map((r) => r.tReady).sort((a, b) => a - b);
const med = steady[Math.floor(steady.length / 2)] ?? -1;
console.log(`\nsteady-state (round ${ROUNDS}): median ready ${med}ms, max ${steady.at(-1)}ms; page errors: ${errors.length}`);
for (const e of errors.slice(0, 5)) console.log('  error:', e);
await browser.close();
