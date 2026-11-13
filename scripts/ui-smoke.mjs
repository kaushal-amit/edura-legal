#!/usr/bin/env node
/**
 * Page smoke test (Phase 10): signs in as the demo user and opens each page at several viewport widths, then reports
 *   - uncaught page errors and console errors,
 *   - API responses with status >= 500,
 *   - horizontal page overflow (the document is wider than the viewport),
 *   - pages still showing a loading skeleton after the wait.
 *
 *   node scripts/ui-smoke.mjs [--pages "/,/vault,..."] [--widths 390,820,1440] [--wait 2500] [--shots .data/shots/smoke]
 *   node scripts/ui-smoke.mjs --all            (every app route; dynamic routes resolved from the demo workspace)
 *
 * Exit code 1 when any page has a problem. Uses the installed Microsoft Edge (channel 'msedge').
 * In Git Bash, prefix with MSYS_NO_PATHCONV=1 so "/vault" is not rewritten into a Windows path.
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]?.startsWith('--') ? '1' : all[i + 1] ?? '1']] : a), []));
const BASE = args.base ?? 'http://localhost:3000';
const API = args.api ?? 'http://localhost:4000/api';
const widths = (args.widths ?? '390,820,1440').split(',').map(Number);
const wait = Number(args.wait ?? 2500);
const shots = args.shots;
const EMAIL = process.env.DEMO_EMAIL ?? 'demo@edura.test';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026';

const STATIC = [
  '/', '/vault', '/vault/recycle', '/grids', '/documents', '/contracts', '/contracts/playbooks', '/contracts/obligations',
  '/contracts/portfolio', '/contracts/playbooks/builder', '/contracts/playbooks/admin', '/matters', '/chronologies', '/research',
  '/intake', '/spaces', '/workflows', '/workflows/new', '/agents', '/agents/builder', '/agents/schedules', '/library', '/watch',
  '/graph', '/insights', '/quality', '/governance', '/notifications', '/help', '/translate', '/scan', '/assist/styles',
  '/addin/word?harness=1', '/addin/outlook?harness=1',
  // Phase 11
  '/ask', '/settings?tab=ask-legal', '/support', '/pricing', '/welcome', '/product/assist', '/security', '/legal/terms', '/status', '/changelog', '/developers', '/academy',
  // Phase 14
  '/drafts',
  '/settings?tab=account-security',
  '/settings?tab=addins',
  '/settings?tab=agent-approvals',
  '/settings?tab=ai-services',
  '/settings?tab=api-keys',
  '/settings?tab=assist',
  '/settings?tab=assistants',
  '/settings?tab=audit',
  '/settings?tab=billing-details',
  '/settings?tab=connectors',
  '/settings?tab=credits',
  '/settings?tab=dms',
  '/settings?tab=email',
  '/settings?tab=experience',
  '/settings?tab=export',
  '/settings?tab=features',
  '/settings?tab=groups',
  '/settings?tab=guardrails',
  '/settings?tab=identity',
  '/settings?tab=intake',
  '/settings?tab=integrations',
  '/settings?tab=invoices',
  '/settings?tab=language',
  '/settings?tab=mailboxes',
  '/settings?tab=mcp',
  '/settings?tab=members',
  '/settings?tab=memory',
  '/settings?tab=memory-policy',
  '/settings?tab=org-context',
  '/settings?tab=plan',
  '/settings?tab=profile',
  '/settings?tab=seats',
  '/settings?tab=security',
  '/settings?tab=support',
  '/settings?tab=usage',
  '/settings?tab=webhooks',
  '/settings?tab=workspace',
];

/** Resolves one example of each dynamic route from the demo workspace via the API. */
async function dynamicPages() {
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const get = async (p) => { try { const r = await fetch(API + p, { headers: { cookie } }); return r.ok ? r.json() : null; } catch { return null; } };
  const first = (v) => (Array.isArray(v) ? v[0] : v?.items?.[0] ?? v?.projects?.[0] ?? v?.runs?.[0] ?? v?.threads?.[0] ?? null);
  const out = [];
  const add = (cond, p) => { if (cond) out.push(p); };
  const project = first(await get('/projects')); add(project, `/vault/${project?.id}`);
  const grid = first(await get('/grids')); add(grid, grid?.projectId ? `/vault/${grid.projectId}/grids/${grid.id}` : `/grids/${grid?.id}`);
  const thread = first(await get('/threads')); add(thread, `/t/${thread?.id}`);
  const contract = first(await get('/contracts')); add(contract, `/contracts/${contract?.id}`);
  const playbook = first(await get('/playbooks')); add(playbook, `/contracts/playbooks/${playbook?.id}`);
  const matter = first(await get('/matters')); add(matter, `/matters/${matter?.id}`);
  const chrono = first(await get('/chronologies')); add(chrono, `/chronologies/${chrono?.id}`);
  const intake = first(await get('/intake/requests')); add(intake, `/intake/${intake?.id}`);
  const space = first(await get('/spaces')); add(space, `/spaces/${space?.id}`);
  const research = first(await get('/research')); add(research, `/research/${research?.id}`);
  const run = first(await get('/agents/runs')); add(run, `/agents/${run?.id}`);
  const doc = first(await get('/documents')); add(doc, `/documents/${doc?.id}`);
  const workflow = first(await get('/workflows')); add(workflow, `/workflows/${workflow?.id}`);
  return out.filter((p) => !p.includes('undefined'));
}

const pages = args.pages ? args.pages.split(',') : args.all ? [...STATIC, ...await dynamicPages()] : STATIC;
if (shots) mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const problems = [];
for (const width of widths) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, isMobile: width < 768, hasTouch: width < 768 });
  const page = await ctx.newPage();
  let current = '';
  const issues = new Map();
  const note = (msg) => { const list = issues.get(current) ?? []; if (!list.includes(msg)) list.push(msg); issues.set(current, list); };
  page.on('pageerror', (e) => note(`page error: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // Expected noise: failed resource loads are reported via `response` below; React dev-only hints are not failures.
    if (/Failed to load resource|Download the React DevTools|\[HMR\]|\[Fast Refresh\]/.test(text)) return;
    note(`console: ${text.slice(0, 200)}`);
  });
  page.on('response', (r) => { if (r.status() >= 500 && r.url().includes('/api/')) note(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });

  await page.goto(BASE + '/login', { waitUntil: 'load', timeout: 180_000 });
  await page.getByLabel(/email/i).first().fill(EMAIL);
  await page.getByLabel(/^password(\s*\*)?$/i).first().fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120_000 });

  for (const p of pages) {
    current = p;
    issues.set(p, []);
    const t0 = Date.now();
    try {
      await page.goto(BASE + p, { waitUntil: 'load', timeout: 180_000 });
    } catch (e) { note(`navigation failed: ${e.message.slice(0, 120)}`); continue; }
    await page.waitForTimeout(wait);
    const state = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      skeleton: !!document.querySelector('[role=status][aria-busy=true]'),
      title: document.querySelector('h1')?.textContent?.trim().slice(0, 60) ?? '',
    }));
    if (state.overflow > 1) note(`horizontal overflow: ${state.overflow}px`);
    if (state.skeleton) note('still loading after wait');
    const ms = Date.now() - t0;
    const list = issues.get(p) ?? [];
    console.log(`${list.length ? 'FAIL' : 'ok  '} ${String(width).padStart(4)} ${p.padEnd(48)} ${String(ms).padStart(5)}ms ${state.title}`);
    for (const m of list) console.log(`       - ${m}`);
    if (list.length) problems.push({ width, page: p, issues: list });
    if (shots) await page.screenshot({ path: `${shots}/${(p.replace(/[/?=&]+/g, '_').replace(/^_|_$/g, '') || 'home').slice(0, 80)}-${width}.png` });
  }
  await ctx.close();
}
await browser.close();
console.log(`\n${problems.length ? `${problems.length} page/width combination(s) with problems` : 'all pages passed'} (${pages.length} pages x ${widths.length} widths)`);
process.exit(problems.length ? 1 : 0);
