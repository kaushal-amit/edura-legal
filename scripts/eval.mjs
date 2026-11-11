#!/usr/bin/env node
// Quality & evals CLI: runs a built-in golden set against a running Edura stack.
//
//   node scripts/eval.mjs --set assist-basic [--mode live|batch] [--yes]
//
// Env (the password is read from the environment, never from the command line):
//   EDURA_API_URL   default http://localhost:4000
//   EDURA_EMAIL     an owner or admin of the workspace
//   EDURA_PASSWORD  that user's password
//
// The script shows the estimate, then asks for confirmation (type "yes") unless --yes is given. It starts the run
// through the API, which re-checks the estimate, and follows progress until the run ends.
// Exit codes: 0 done with no regressions, 1 failed or cancelled or error, 2 done with regressions.
import readline from 'node:readline/promises';
import { stdin as input, stdout as output, argv, env, exit } from 'node:process';

const args = parseArgs(argv.slice(2));
const API = (args.api ?? env.EDURA_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const MODE = args.mode ?? 'live';

if (args.help || !args.set) {
  console.log('Usage: node scripts/eval.mjs --set <slug> [--mode live|batch] [--yes]');
  console.log('Sets: assist-basic, grid-extraction-basic, contract-review-basic, chronology-facts-basic');
  console.log('Set EDURA_EMAIL and EDURA_PASSWORD (an owner or admin).');
  exit(args.help ? 0 : 2);
}
if (!['live', 'batch'].includes(MODE)) fail(`--mode must be live or batch (got ${MODE})`, 2);
if (!env.EDURA_EMAIL || !env.EDURA_PASSWORD) fail('Set EDURA_EMAIL and EDURA_PASSWORD in the environment.', 2);

const cookie = await login();
const sets = await api('GET', '/api/evals/sets');
const set = sets.find((s) => s.slug === args.set);
if (!set) fail(`No set "${args.set}". Available: ${sets.map((s) => s.slug).join(', ')}`, 2);

const est = await api('GET', `/api/evals/sets/${set.id}/estimate?mode=${MODE}`);
console.log(`\n${set.name} (${set.caseCount} cases, ${MODE} mode)`);
console.log(`Estimated cost: $${est.estimateUsd.toFixed(est.estimateUsd < 1 ? 3 : 2)} (about $${est.perCaseUsd.toFixed(3)} per case)`);
if (est.mockMode) console.log('Mock mode: the server uses the deterministic model. No real charge.');
for (const a of est.assumptions) console.log(`  - ${a}`);
console.log(`Models: ${Object.entries(est.models).map(([k, v]) => `${k} ${v}`).join(', ')}\n`);

if (!args.yes) {
  const rl = readline.createInterface({ input, output });
  const answer = (await rl.question('Type "yes" to start this run and accept the estimate: ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'yes') {
    console.log('Not started.');
    exit(0);
  }
}

let run;
try {
  run = await api('POST', '/api/evals/runs', { setId: set.id, mode: MODE, confirmEstimateUsd: est.estimateUsd, confirm: true });
} catch (err) {
  if (err.status === 409) {
    const now = err.body?.details?.estimateUsd;
    fail(`${err.message}${now !== undefined ? ` The new estimate is $${Number(now).toFixed(3)}.` : ''}`, 1);
  }
  throw err;
}
console.log(`Run ${run.id} queued.`);

let lastLine = '';
const started = Date.now();
for (;;) {
  await sleep(MODE === 'batch' ? 10_000 : 3_000);
  const r = await api('GET', `/api/evals/runs/${run.id}`);
  const line = `${r.status.replace('_', ' ')}  ${r.progress.done}/${r.progress.total} cases`;
  if (line !== lastLine) {
    console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${line}`);
    lastLine = line;
  }
  if (['done', 'failed', 'cancelled'].includes(r.status)) {
    report(r);
    const regressions = r.totals?.regressions?.length ?? 0;
    if (r.status !== 'done') exit(1);
    exit(regressions > 0 ? 2 : 0);
  }
}

function report(r) {
  const t = r.totals ?? {};
  console.log('');
  if (r.status !== 'done') {
    console.log(`Run ${r.status}${r.error ? `: ${r.error}` : ''}`);
    return;
  }
  const m = t.metrics ?? {};
  const pctOf = (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : 'n/a');
  console.log(`${t.primaryMetric ?? 'headline'}: ${pctOf(t.primaryValue)}   pass rate: ${pctOf(m.pass_rate)} (${t.passed ?? 0} of ${t.cases ?? 0})`);
  for (const [k, v] of Object.entries(m).filter(([k]) => k !== 'pass_rate').sort()) console.log(`  ${k}: ${pctOf(v)}`);
  console.log(`Cost: $${Number(r.costUsd ?? 0).toFixed(4)}  (estimate $${Number(r.estimateUsd ?? 0).toFixed(4)})`);
  if (t.previousRunId) {
    if (t.regressions?.length) {
      console.log('Regressions against the previous run:');
      for (const g of t.regressions) console.log(`  ${g.metric}: ${pctOf(g.previous)} -> ${pctOf(g.current)}`);
    } else {
      console.log('No regressions against the previous run.');
    }
  } else {
    console.log('First run of this set: nothing to compare against.');
  }
  console.log(`Details: ${API}/quality`);
}

async function login() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: env.EDURA_EMAIL, password: env.EDURA_PASSWORD }),
  });
  if (!res.ok) fail(`Sign-in failed (HTTP ${res.status}). Check EDURA_EMAIL and EDURA_PASSWORD.`, 1);
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const pair = raw.map((c) => c.split(';')[0]).find((c) => c.startsWith('edura_session='));
  if (!pair) fail('The API did not return a session cookie.', 1);
  return pair;
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { cookie: cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(typeof data?.message === 'string' ? data.message : `HTTP ${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--yes' || a === '-y') out.yes = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = list[i + 1];
      if (val === undefined || val.startsWith('--')) fail(`--${key} needs a value`, 2);
      out[key] = val;
      i++;
    }
  }
  return out;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function fail(message, code) {
  console.error(message);
  exit(code);
}
