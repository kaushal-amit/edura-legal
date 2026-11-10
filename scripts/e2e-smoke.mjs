#!/usr/bin/env node
/**
 * Phase 1 end-to-end smoke test against a running stack (API on :4000 + worker).
 *   node scripts/e2e-smoke.mjs [--base http://localhost:4000/api] [--files 50]
 * Flow: signup → project → upload N synthetic contracts → wait ready → cited question (SSE)
 *       → review grid N×6 → agent plan → approve → complete → .docx export → audit log.
 */
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:4000/api';
const N = Number(args.files ?? 50);
let cookie = '';
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...m);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };

async function req(method, path, body, { raw = false, form } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (!res.ok) fail(`${method} ${path} → ${res.status} ${await res.text()}`);
  if (raw) return res;
  return res.status === 204 ? null : res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
}

async function sse(method, path, body, until) {
  const res = await req(method, path, body, { raw: true });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const events = [];
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i); buf = buf.slice(i + 2);
      for (const line of frame.split('\n')) if (line.startsWith('data:')) {
        try { const e = JSON.parse(line.slice(5)); events.push(e); if (until?.(e)) { reader.cancel(); return events; } } catch { /* heartbeat */ }
      }
    }
  }
  return events;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function poll(fn, ok, label, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) fail(`timeout waiting for ${label}`);
    await wait(1500);
  }
}

// ── synthetic contracts ─────────────────────────────────────────────
const parties = ['Northwind Logistics', 'Acme Robotics', 'Bluefin Capital', 'Cedar Health', 'Orion Software', 'Helix Biotech', 'Summit Energy', 'Atlas Retail', 'Juniper Media', 'Vertex Foods'];
const laws = ['the State of New York', 'the State of Delaware', 'England and Wales', 'the State of California'];
function contract(i) {
  const a = parties[i % parties.length], b = parties[(i * 3 + 1) % parties.length];
  const coc = i % 3 !== 0;
  const term = [12, 24, 36, 60][i % 4];
  const cap = [500000, 1000000, 2500000, 5000000][i % 4];
  const notice = [30, 60, 90][i % 3];
  return `MASTER SERVICES AGREEMENT No. MSA-${1000 + i}

This Master Services Agreement is entered into as of ${['January', 'March', 'June', 'September'][i % 4]} ${1 + (i % 27)}, 202${4 + (i % 3)} between ${a} ("Customer") and ${b} ("Supplier").

ARTICLE 1 DEFINITIONS
1.1 "Services" means the services described in each Statement of Work.
1.2 "Confidential Information" means non-public information disclosed by either party.

ARTICLE 2 TERM AND TERMINATION
2.1 Term. This Agreement commences on the Effective Date and continues for ${term} months unless terminated earlier.
2.2 Termination for Convenience. Either party may terminate this Agreement on ${notice} days' prior written notice.
2.3 Termination for Cause. Either party may terminate immediately if the other party materially breaches and fails to cure within 30 days.

ARTICLE 3 ASSIGNMENT AND CHANGE OF CONTROL
${coc
  ? `3.1 Change of Control. In the event of a Change of Control of Supplier, Customer may terminate this Agreement upon written notice within ${notice} days of such Change of Control. "Change of Control" means the acquisition of more than 50% of the voting securities of a party.`
  : '3.1 Assignment. Neither party may assign this Agreement without prior written consent, except to an affiliate. This Agreement contains no change of control restriction.'}

ARTICLE 4 LIABILITY
4.1 Limitation of Liability. Except for breaches of confidentiality, each party's aggregate liability shall not exceed USD ${cap.toLocaleString('en-US')}.
4.2 Exclusion. Neither party is liable for indirect or consequential damages.

ARTICLE 5 GOVERNING LAW
5.1 This Agreement is governed by the laws of ${laws[i % laws.length]}.

IN WITNESS WHEREOF the parties have executed this Agreement.
`;
}

// ── flow ────────────────────────────────────────────────────────────
const email = `smoke+${Date.now()}@example.com`;
await req('POST', '/auth/signup', { email, password: 'smoke-pass-123', name: 'Smoke Tester', workspaceName: 'Smoke LLP' });
const me = await req('GET', '/auth/me');
log('signed up', me.user.email, 'llm', me.mockLlm ? 'mock' : 'anthropic');

const project = await req('POST', '/projects', { name: 'Smoke data room', description: 'Synthetic MSAs' });
for (let start = 0; start < N; start += 10) {
  const form = new FormData();
  for (let i = start; i < Math.min(N, start + 10); i++) form.append('files', new Blob([contract(i)], { type: 'text/plain' }), `MSA-${1000 + i}.txt`);
  await req('POST', `/projects/${project.id}/files`, undefined, { form });
}
log(`uploaded ${N} files`);
const files = await poll(() => req('GET', `/projects/${project.id}/files`), (fs) => fs.length === N && fs.every((f) => f.status === 'ready' || f.status === 'failed'), 'ingestion');
const failed = files.filter((f) => f.status === 'failed');
if (failed.length) fail(`${failed.length} files failed: ${failed[0].error}`);
log('all files ready');

const thread = await req('POST', '/threads', {});
const ev = await sse('POST', `/threads/${thread.id}/messages`, {
  content: 'Which agreements allow the customer to terminate on a change of control, and what notice applies?',
  context: { sources: [], projectIds: [project.id], fileIds: [] }, mode: 'answer',
}, (e) => e.type === 'message.done' || e.type === 'error');
const err = ev.find((e) => e.type === 'error'); if (err) fail(err.message);
const cites = ev.filter((e) => e.type === 'citation').map((e) => e.citation);
if (!cites.length) fail('answer had no citations');
const c0 = cites[0];
log(`cited answer: ${ev.filter((e) => e.type === 'text.delta').length} deltas, ${cites.length} citations (${cites.map((c) => c.verification).join(',')})`);
if (c0.target.kind === 'file') {
  const text = await req('GET', `/files/${c0.target.fileId}/text`);
  if (!text.text.includes(c0.quote)) fail('citation quote not found in file text (highlight would fail)');
  log('citation quote resolves to an exact passage in', c0.target.fileName);
}

const columns = [
  { title: 'Customer', prompt: 'Who is the Customer?', type: 'text' },
  { title: 'Change of control', prompt: 'Does the agreement give a termination right on change of control?', type: 'yes_no' },
  { title: 'Liability cap', prompt: 'What is the aggregate liability cap?', type: 'currency' },
  { title: 'Term (months)', prompt: 'What is the initial term in months?', type: 'number' },
  { title: 'Governing law', prompt: 'Which law governs the agreement?', type: 'classification', options: ['New York', 'Delaware', 'England and Wales', 'California', 'Other'] },
  { title: 'Effective date', prompt: 'What is the effective date?', type: 'date' },
];
const grid = await req('POST', '/grids', { projectId: project.id, name: 'MSA review', columns });
log(`grid created ${grid.rows.length}×${grid.columns.length}`);
const done = await poll(() => req('GET', `/grids/${grid.id}`), (g) => g.cells.every((c) => ['done', 'error', 'edited'].includes(c.status)), 'grid cells', 600_000);
const errs = done.cells.filter((c) => c.status === 'error');
log(`grid complete: ${done.cells.length} cells, ${errs.length} errors`);
if (errs.length) fail(`grid cell error: ${errs[0].error}`);
const csv = await req('GET', `/grids/${grid.id}/export?format=csv`);
log('grid csv export lines:', String(csv).trim().split('\n').length);

const { runId } = await req('POST', '/agents/runs', { task: 'Prepare a short memo ranking the five agreements with the highest liability caps and flag change-of-control risk.', context: { sources: [], projectIds: [project.id], fileIds: [] } });
const planned = await poll(() => req('GET', `/agents/runs/${runId}`), (r) => r.status !== 'planning', 'plan');
if (planned.status !== 'awaiting_approval') fail('unexpected run status ' + planned.status);
log(`plan proposed: ${planned.plan.length} steps`);
await req('POST', `/agents/runs/${runId}/approve`, { steps: planned.plan.map(({ id, title, detail, kind }) => ({ id, title, detail, kind })) });
const finished = await poll(() => req('GET', `/agents/runs/${runId}`), (r) => ['completed', 'failed', 'cancelled', 'awaiting_input'].includes(r.status), 'agent run', 600_000);
if (finished.status !== 'completed') fail('agent run ended ' + finished.status + ' ' + (finished.error ?? ''));
log(`agent run completed: ${finished.steps.length} steps, ${finished.outputCitations.length} citations`);

const docx = await req('GET', `/agents/runs/${runId}/export`, undefined, { raw: true });
const buf = Buffer.from(await docx.arrayBuffer());
if (buf.subarray(0, 2).toString() !== 'PK') fail('docx export is not a zip');
log(`docx export ${buf.length} bytes`);

const audit = await req('GET', '/admin/audit?limit=200');
const actions = new Set(audit.items.map((a) => a.action));
for (const a of ['auth.signup', 'project.create', 'file.upload', 'thread.message', 'grid.create', 'agent.approve']) if (!actions.has(a)) fail('audit missing ' + a);
log(`audit log has ${audit.items.length} events incl. ${[...actions].length} action types`);
console.log(`\nPASS: Phase 1 end-to-end flow (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
