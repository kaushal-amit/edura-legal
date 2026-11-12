#!/usr/bin/env node
/**
 * Phase 3 end-to-end check against a running stack (API on :4000 + worker), real or mock model.
 *   node scripts/e2e-phase3.mjs [--base http://localhost:4000/api]
 * Covers: Facts & Chronologies (extract → facts with exact quotes → inconsistencies → draft → export),
 *         Intake (portal → public submit → triage → internal note hidden → reply → resolve),
 *         Office add-ins (pairing code → bearer token → Word suggestions, Outlook summary),
 *         Scan (two photographed pages → PDF → transcription → searchable text).
 */
import { deflateSync } from 'node:zlib';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:4000/api';
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...m);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A tiny client with its own cookie jar (or a bearer token). */
function client(name, { bearer } = {}) {
  let cookie = '';
  const call = async (method, p, body, { raw = false, form, expect } = {}) => {
    const res = await fetch(BASE + p, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}),
      },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (expect !== undefined) {
      if (res.status !== expect) fail(`${name} ${method} ${p} → expected ${expect}, got ${res.status} ${await res.text()}`);
      return null;
    }
    if (!res.ok) fail(`${name} ${method} ${p} → ${res.status} ${await res.text()}`);
    if (raw) return res;
    return res.status === 204 || res.status === 202 ? null : res.headers.get('content-type')?.includes('json') ? res.json() : res.text();
  };
  return {
    call, get: (p, o) => call('GET', p, undefined, o), post: (p, b, o) => call('POST', p, b, o),
    patch: (p, b, o) => call('PATCH', p, b, o), put: (p, b, o) => call('PUT', p, b, o),
  };
}
async function poll(fn, ok, label, timeoutMs = 600_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) fail(`timeout waiting for ${label}`);
    await wait(2000);
  }
}

// ── a dispute record: two accounts of the same events that disagree on a key date ──
const EMAIL_RECORD = `From: Dana Ruiz (Head of Procurement, Northwind Logistics)
To: Sam Patel (Account Director, Brightline Analytics)
Date: 4 March 2024
Subject: Outage and service credits

Sam,

On 1 March 2024 the Brightline platform was unavailable for the whole business day. Our dispatch team could not schedule deliveries and we missed 140 customer deliveries.

We notified Brightline support of the outage by email at 9:05 am on 1 March 2024, ticket NW-4471.

Under clause 9.2 of the Master Subscription Agreement we claim service credits of 10% of the monthly fee.

On 15 March 2024 Northwind withheld payment of the March invoice pending the service-credit claim.

Dana Ruiz
`;
const WITNESS_RECORD = `WITNESS STATEMENT OF SAM PATEL

1. I am the Account Director at Brightline Analytics and I manage the Northwind Logistics account.

2. Brightline first learned of any outage affecting Northwind on 6 March 2024, when Dana Ruiz called me. No support ticket was raised before that call.

3. Our monitoring shows the platform was degraded on 1 March 2024 between 10:00 and 11:30 only, not for the whole day.

4. On 20 March 2024 I wrote to Northwind proposing a credit of 2% of the monthly fee as a goodwill gesture.

5. On 2 April 2024 Northwind gave notice that it was terminating the Master Subscription Agreement for material breach.

Signed: Sam Patel, 30 April 2024
`;

// ── a minimal PNG writer with a 5×7 pixel font, so "photographed pages" contain real text ──
const FONT = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'], B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'], D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'], F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'], H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'], J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'], L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'], N: ['10001', '10001', '11001', '10101', '10011', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'], R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'], V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'], X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'], Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'], 1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], 3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], 5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'], 7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], 9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'], '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'], ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
};
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** White page, black text lines, scale 4 (each font pixel is 4×4). */
function textPng(lines) {
  const S = 4, cw = 6 * S, lh = 11 * S, pad = 40;
  const W = pad * 2 + Math.max(...lines.map((l) => l.length)) * cw, H = pad * 2 + lines.length * lh;
  const px = Buffer.alloc(W * H, 255);
  lines.forEach((line, li) => [...line.toUpperCase()].forEach((ch, ci) => {
    const g = FONT[ch] ?? FONT[' '];
    g.forEach((row, y) => [...row].forEach((bit, x) => {
      if (bit !== '1') return;
      for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) px[(pad + li * lh + y * S + dy) * W + pad + ci * cw + x * S + dx] = 0;
    }));
  }));
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W + 1)] = 0; px.copy(raw, y * (W + 1) + 1, y * W, (y + 1) * W); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const stamp = Date.now();
const owner = client('owner');
const ownerEmail = `p3owner+${stamp}@example.com`;

// ── setup ──
await owner.post('/auth/signup', { email: ownerEmail, password: 'phase3-pass-123', name: 'Riley Owner', workspaceName: 'Phase3 LLP' });
const me = await owner.get('/auth/me');
log('owner signed up', me.user.email, 'llm', me.mockLlm ? 'mock' : 'anthropic');
const project = await owner.post('/projects', { name: 'Northwind v Brightline', description: 'Phase 3 check' });
{
  const form = new FormData();
  form.append('files', new Blob([EMAIL_RECORD], { type: 'text/plain' }), 'Ruiz-email-4-March-2024.txt');
  form.append('files', new Blob([WITNESS_RECORD], { type: 'text/plain' }), 'Patel-witness-statement.txt');
  await owner.post(`/projects/${project.id}/files`, undefined, { form });
}
const files = await poll(() => owner.get(`/projects/${project.id}/files`), (fs) => fs.length === 2 && fs.every((f) => f.status === 'ready' || f.status === 'failed'), 'ingestion');
if (files.some((f) => f.status === 'failed')) fail('a record file failed to ingest');
log('dispute record ingested: 2 files');

// ═════════ Facts & Chronologies ═════════
const chron = await owner.post('/chronologies', {
  name: 'Northwind outage dispute', perspective: 'We act for Northwind Logistics (customer).', projectId: project.id,
  fileIds: files.map((f) => f.id), extract: true,
});
const chronDone = await poll(() => owner.get(`/chronologies/${chron.id}`), (c) => c.status === 'ready' || c.status === 'failed', 'chronology extraction', 900_000);
if (chronDone.status === 'failed') fail('chronology failed: ' + chronDone.error);
const facts = await owner.get(`/chronologies/${chron.id}/facts`);
const factList = facts.items ?? facts;
if (factList.length < 5) fail(`expected several facts from the record, got ${factList.length}`);
let exactQuotes = 0; let quotes = 0;
const texts = Object.fromEntries(await Promise.all(files.map(async (f) => [f.id, (await owner.get(`/files/${f.id}/text`)).text])));
for (const f of factList) for (const c of f.citations ?? []) {
  quotes++;
  if (c.target.kind === 'file' && texts[c.target.fileId]?.includes(c.quote)) exactQuotes++;
}
if (quotes === 0 || exactQuotes !== quotes) fail(`fact quotes must all be exact: ${exactQuotes}/${quotes}`);
const dated = factList.filter((f) => f.dateIso).map((f) => f.dateIso);
log(`chronology: ${factList.length} facts (${dated.length} dated, ${[...new Set(dated)].sort().slice(0, 4).join(', ')}…), ${quotes} quotes all exact, ${chronDone.entityCount} entities, ${chronDone.issueCount} issues`);
const incs = await owner.get(`/chronologies/${chron.id}/inconsistencies`);
const incList = incs.items ?? incs;
log(`inconsistencies: ${incList.length}${incList[0] ? ` — e.g. [${incList[0].kind}] ${incList[0].explanation.slice(0, 140)}` : ''}`);
if (!incList.length) fail('expected the conflicting accounts (notice date, outage length) to be flagged');
// accept the first two facts, then a draft memo grounded in the facts
await owner.post(`/chronologies/${chron.id}/facts/bulk`, { factIds: factList.slice(0, 2).map((f) => f.id), status: 'accepted' });
const draft = await owner.post(`/chronologies/${chron.id}/drafts`, { kind: 'chronology_memo' });
const d = draft.draft ?? draft;
if (!d.markdown || !(d.citations ?? []).length) fail('draft memo has no citations');
for (const c of d.citations) if (c.target.kind === 'file' && !texts[c.target.fileId]?.includes(c.quote)) fail('draft citation quote is not exact');
log(`draft memo: ${d.markdown.length} chars, ${d.citations.length} citations (all quotes exact; ${d.citations.filter((c) => c.verification === 'verified').length} verified)`);
const csv = await owner.get(`/chronologies/${chron.id}/export?format=csv`);
const docx = await owner.get(`/chronologies/${chron.id}/export?format=docx`, { raw: true });
const docxBuf = Buffer.from(await docx.arrayBuffer());
if (docxBuf.subarray(0, 2).toString() !== 'PK') fail('chronology export is not a .docx');
log(`exports: CSV ${csv.split('\n').length - 1} rows, .docx ${docxBuf.length} bytes`);

// ═════════ Intake ═════════
const slug = `phase3-${stamp}`;
await owner.put('/intake/portal', { enabled: true, slug, title: 'Ask Legal', intro: 'Requests to the legal team.', allowedDomains: [] });
const types = await owner.get('/intake/types');
const typeList = types.items ?? types;
const policy = typeList.find((t) => /policy/i.test(t.name)) ?? typeList.find((t) => t.public);
if (!policy) fail('no public intake request type was seeded');
const portal = await (await fetch(`${BASE}/intake/public/${slug}`)).json();
if (!(portal.types ?? []).some((t) => t.id === policy.id)) fail('portal does not list the public type');
const answers = {};
for (const f of policy.fields ?? []) {
  if (!f.required) continue;
  answers[f.key] = f.type === 'select' ? f.options?.[0] : f.type === 'checkbox' ? true : f.type === 'number' ? 1 : f.type === 'date' ? '2026-12-01' : 'Contractors in Germany and France';
}
const form = new FormData();
form.append('requesterName', 'Jordan Sales');
form.append('requesterEmail', 'jordan@client.example');
form.append('typeId', policy.id);
form.append('title', 'Can contractors in Germany use the travel expense policy?');
form.append('description', 'We are onboarding three contractors based in Germany next month. Does our travel and expense policy apply to them, or do we need a separate agreement?');
form.append('answers', JSON.stringify(answers));
const submitted = await (await fetch(`${BASE}/intake/public/${slug}/requests`, { method: 'POST', body: form })).json();
if (!submitted.statusToken || !submitted.reference) fail('portal submit did not return a reference and private link token');
log(`portal submit: ${submitted.reference} (type "${policy.name}")`);
const reqList = await poll(() => owner.get('/intake/requests?view=all'), (r) => (r.items ?? r).some((x) => x.reference === submitted.reference && x.status !== 'new'), 'intake triage', 300_000);
const reqRow = (reqList.items ?? reqList).find((x) => x.reference === submitted.reference);
const detail = await owner.get(`/intake/requests/${reqRow.id}`);
const det = detail.request ?? detail;
log(`triage: status ${det.status}, priority ${det.priority}${det.triage?.summary ? ` — "${String(det.triage.summary).slice(0, 120)}"` : ''}`);
await owner.post(`/intake/requests/${reqRow.id}/messages`, { body: 'Internal: check the contractor agreements before answering.', internal: true });
const statusUrl = `${BASE}/intake/public/requests/${submitted.statusToken}`;
let pub = await (await fetch(statusUrl)).json();
if (pub.messages.some((m) => /Internal: check the contractor/.test(m.body))) fail('internal note leaked to the requester');
if ((await fetch(`${BASE}/intake/public/requests/${'x'.repeat(32)}`)).status !== 404) fail('a wrong status token did not give 404');
await fetch(`${statusUrl}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'They will travel twice a month to client sites.' }) });
await owner.post(`/intake/requests/${reqRow.id}/resolve`, { resolution: 'Contractors are not covered by the employee travel policy. Use the contractor expense schedule in their agreements.' });
pub = await (await fetch(statusUrl)).json();
if (pub.status !== 'resolved' || !pub.resolution) fail('requester does not see the resolution');
log(`requester view: ${pub.messages.length} messages (internal note hidden), wrong token 404, status ${pub.status} with resolution`);

// ═════════ Office add-ins ═════════
const { code } = await owner.post('/auth/addin/code');
const paired = await (await fetch(`${BASE}/auth/addin/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json();
if (!paired.token) fail('pairing code did not give a token');
const reused = await fetch(`${BASE}/auth/addin/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
if (reused.status !== 401) fail(`a used pairing code should be refused, got ${reused.status}`);
const addin = client('addin', { bearer: paired.token });
const nda = 'The Recipient shall keep the Confidential Information confidential for a period of one (1) year after disclosure. The Recipient may disclose Confidential Information to any third party it considers appropriate.';
const sugg = await addin.post('/addin/word/suggestions', { text: nda, scope: 'document', instruction: 'Make this protective for the Discloser: longer confidentiality period and need-to-know disclosure only.' });
const sList = sugg.suggestions ?? [];
if (!sList.length) fail('no Word edit suggestions');
for (const s of sList) if (!nda.includes(s.original)) fail('a suggestion original is not an exact substring of the document');
log(`Word suggestions (bearer): ${sList.length}, all originals exact — e.g. "${sList[0].original.slice(0, 60)}…" → "${sList[0].replacement.slice(0, 60)}…"`);
const summary = await addin.post('/addin/outlook/summarize', { email: { subject: 'Outage and service credits', from: 'Dana Ruiz', to: ['Sam Patel'], body: EMAIL_RECORD } });
log(`Outlook summary: needsJudgment ${summary.needsJudgment}; ${summary.actionItems.length} action items — "${summary.summary.slice(0, 120)}"`);
if ((await fetch(`${BASE}/addin/outlook/summarize`, { method: 'POST', headers: { authorization: `Bearer ${'0'.repeat(64)}`, 'content-type': 'application/json' }, body: '{}' })).status !== 401) fail('an unknown bearer token was accepted');

// ═════════ Scan ═════════
const pages = [
  textPng(['NOTICE OF TERMINATION', '', 'DATE: 2 APRIL 2024', 'FROM: NORTHWIND LOGISTICS', 'TO: BRIGHTLINE ANALYTICS']),
  textPng(['WE TERMINATE THE MASTER', 'SUBSCRIPTION AGREEMENT FOR', 'MATERIAL BREACH UNDER CLAUSE 12.1']),
];
const scanForm = new FormData();
scanForm.append('title', 'Termination notice (scan)');
scanForm.append('projectId', project.id);
pages.forEach((p, i) => scanForm.append('pages', new Blob([p], { type: 'image/png' }), `page-${i + 1}.png`));
const scanned = await owner.post('/scans', undefined, { form: scanForm });
const ready = await poll(() => owner.get(`/files/${scanned.id}`), (f) => f.status === 'ready' || f.status === 'failed', 'scan ingest');
if (ready.status === 'failed') fail('scanned PDF failed to ingest: ' + ready.error);
const scanText = (await owner.get(`/files/${scanned.id}/text`)).text;
// With Claude the transcription is corrected, so the words must be exact. With the mock model it is raw OCR, which
// can misread a letter or two depending on the machine's fonts: accept a near match (edit distance <= 2) instead.
const words = scanText.toUpperCase().split(/[^A-Z0-9.]+/).filter(Boolean);
const near = (w, target) => {
  const d = Array.from({ length: target.length + 1 }, (_, i) => i);
  for (let i = 1; i <= w.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= target.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (w[i - 1] === target[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[target.length] <= 2;
};
const found = (target) => (me.mockLlm ? words.some((w) => near(w, target)) : new RegExp(target, 'i').test(scanText));
if (!found('TERMINATION') || !found('BREACH')) fail(`scan transcription missed the text: ${scanText.slice(0, 200)}`);
if (me.mockLlm) log(`scan (raw OCR, mock model): ${scanText.replace(/\s+/g, ' ').slice(0, 90)}`);
log(`scan: ${ready.name}, ${ready.sizeBytes} bytes; transcribed text "${scanText.replace(/\s+/g, ' ').slice(0, 110)}…"`);

// ═════════ audit ═════════
const audit = await owner.get('/admin/audit?limit=200');
const actions = new Set((audit.items ?? audit).map((e) => e.action));
for (const a of ['chronology.create', 'chronology.draft', 'intake.portal_update', 'intake.resolve', 'addin.pair', 'scan.create']) if (!actions.has(a)) fail('audit missing ' + a);
log(`audit: ${actions.size} action types incl. all Phase 3 checks`);
console.log(`\nPASS: Phase 3 end-to-end flow (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
