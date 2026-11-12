#!/usr/bin/env node
/**
 * Full-resolution screenshots of the main screens (signed in), for UI review and before/after comparison.
 *   node scripts/ui-shots.mjs [--out .data/shots/before] [--theme light|dark] [--width 1440] [--height 900] [--full 1] [--wait 2500]
 * Uses the installed Microsoft Edge (channel 'msedge'); no browser download needed.
 * Signs in with DEMO_EMAIL / DEMO_PASSWORD (defaults: the local demo account from the README).
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const OUT = args.out ?? '.data/shots/before';
const BASE = args.base ?? 'http://localhost:3000';
const theme = args.theme ?? 'light';
const width = Number(args.width ?? 1440), height = Number(args.height ?? 900);
const fullPage = args.full === '1', settle = Number(args.wait ?? 2500);
const pages = (args.pages ?? '/login,/,/vault,/grids,/contracts,/contracts/playbooks,/matters,/research,/documents,/library,/agents,/workflows,/intake,/chronologies,/insights,/settings?tab=profile,/settings?tab=features,/notifications,/help').split(',');
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme });
await ctx.addInitScript((t) => { try { localStorage.setItem('edura-theme', t); } catch {} }, theme);
const page = await ctx.newPage();
const shot = async (path) => {
  await page.goto(BASE + path, { waitUntil: 'load', timeout: 180_000 }).catch(() => undefined);
  await page.waitForTimeout(settle);
  const name = (path.replace(/[/?=&]+/g, '_').replace(/^_|_$/g, '') || 'home') + `-${theme}-${width}.png`;
  await page.screenshot({ path: `${OUT}/${name}`, fullPage });
  console.log('saved', name);
};
if (pages.includes('/login')) await shot('/login');
await page.goto(BASE + '/login', { waitUntil: 'load', timeout: 180_000 });
await page.getByLabel(/email/i).first().fill(process.env.DEMO_EMAIL ?? 'demo@edura.test');
await page.getByLabel(/^password(\s*\*)?$/i).first().fill(process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026');
await page.keyboard.press('Enter');
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120_000 });
for (const p of pages.filter((p) => p !== '/login')) await shot(p);
await browser.close();
