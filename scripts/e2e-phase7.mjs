#!/usr/bin/env node
/**
 * Phases 6 and 7 end-to-end check against a running stack (API :4000, worker, collab :4100), real or mock model.
 *   node scripts/e2e-phase7.mjs [--base http://localhost:4000/api]
 * Covers:
 * - Public API: an API key asks a question through /api/v1, and a signed webhook reaches a local receiver.
 * - Documents: create, AI rewrite and explain, version snapshot.
 * - Assist extras: Ctrl+K search, writing style, translation.
 * - File generation: an answer exported as .xlsx and .pdf.
 * - Feature controls: switching a feature off refuses it, switching it back on restores it.
 * - Governance: recycle bin delete and restore.
 */
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:4000/api';
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...m);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  let cookie = '';
  const call = async (method, p, body, { raw = false, expect, headers = {} } = {}) => {
    const res = await fetch(BASE + p, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    const json = (() => { try { return JSON.parse(text); } catch { return text; } })();
    if (expect !== undefined) { if (res.status !== expect) fail(`${name} ${method} ${p} → expected ${expect}, got ${res.status} ${text.slice(0, 300)}`); return json; }
    if (!res.ok) fail(`${name} ${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
    return json;
  };
  return { get: (p, o) => call('GET', p, undefined, o), post: (p, b, o) => call('POST', p, b, o), put: (p, b, o) => call('PUT', p, b, o), del: (p, o) => call('DELETE', p, undefined, o) };
}
async function poll(fn, ok, label, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) fail(`timeout waiting for ${label}`); await wait(2000); }
}

const stamp = Date.now();
const owner = client('owner');
await owner.post('/auth/signup', { email: `p7owner+${stamp}@example.com`, password: 'phase7-pass-123', name: 'Avery Owner', workspaceName: 'Phase7 LLP' });
const me = await owner.get('/auth/me');
log('owner signed up; llm', me.mockLlm ? 'mock' : 'anthropic');

// ═════════ Public API and webhooks ═════════
const received = [];
const receiver = createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(200).end('ok'); });
});
await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
const hookUrl = `http://127.0.0.1:${receiver.address().port}/hook`;
const endpoint = await owner.post('/webhooks', { url: hookUrl, description: 'e2e', events: ['*'] });
const secret = endpoint.secret ?? endpoint.endpoint?.secret;
const endpointId = endpoint.id ?? endpoint.endpoint?.id;
if (!secret?.startsWith('whsec_')) fail('webhook secret not returned once on create');
await owner.post(`/webhooks/${endpointId}/test`, {});
const test = await poll(async () => received.find((r) => r.headers['webhook-signature']), Boolean, 'signed test webhook', 30_000);
const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
const expected = createHmac('sha256', key).update(`${test.headers['webhook-id']}.${test.headers['webhook-timestamp']}.${test.body}`).digest('base64');
if (!String(test.headers['webhook-signature']).split(' ').some((s) => s === `v1,${expected}`)) fail('webhook signature does not verify');
log('webhook: test event delivered and the Standard Webhooks signature verifies');

const created = await owner.post('/api-keys', { name: 'e2e key', scopes: ['assist', 'files:read', 'events:read'] });
const apiKey = created.key ?? created.secret ?? created.apiKey;
if (!apiKey?.startsWith('edk_live_')) fail('API key not returned once on create');
const v1 = (method, p, body) => fetch(`${BASE}/v1${p}`, {
  method, headers: { authorization: `Bearer ${apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
if ((await fetch(`${BASE}/v1/me`)).status !== 401) fail('/api/v1 without a key should be 401');
const thread = await (await v1('POST', '/threads', { title: 'API question' })).json();
const askRes = await v1('POST', `/threads/${thread.id}/messages`, { content: 'In one sentence, what is a limitation of liability clause?' });
const ask = await askRes.json();
if (askRes.status !== 200 && askRes.status !== 201) fail(`v1 ask → ${askRes.status} ${JSON.stringify(ask).slice(0, 200)}`);
const answer = ask.message?.content ?? ask.content ?? ask.answer?.content ?? '';
if (!answer) fail('v1 ask returned no answer');
log(`public API: answered "${answer.slice(0, 90).replace(/\s+/g, ' ')}…", rate limit ${askRes.headers.get('x-ratelimit-limit')}/min`);
const events = await (await v1('GET', '/events?limit=50')).json();
log(`public API events: ${(events.data ?? events.events ?? []).length} so far`);

// ═════════ Documents ═════════
const doc = await owner.post('/documents', { title: 'Engagement letter' });
const docId = doc.id ?? doc.document?.id;
const rewrite = await owner.post(`/documents/${docId}/ai`, { action: 'shorten', text: 'The Client hereby acknowledges and agrees that the Firm shall not, under any circumstances whatsoever, be liable for any indirect or consequential losses.' });
const explain = await owner.post(`/documents/${docId}/ai`, { action: 'explain', text: 'Time is of the essence of this Agreement.' });
log(`documents: shorten → "${String(rewrite.text ?? rewrite.result ?? '').slice(0, 90)}"; explain → ${String(explain.text ?? explain.result ?? '').length} chars`);
const snap = await owner.post(`/documents/${docId}/snapshots`, { label: 'First version' });
log(`documents: snapshot ${snap.id ?? snap.snapshot?.id ? 'saved' : JSON.stringify(snap).slice(0, 80)}`);
const ticket = await owner.post(`/documents/${docId}/ticket`, {});
log(`documents: collaboration ticket for ${ticket.url ?? ticket.wsUrl ?? 'the collab server'}`);

// ═════════ Assist extras ═════════
const project = await owner.post('/projects', { name: 'Phase 7 vault project' });
const found = await owner.get(`/search?q=${encodeURIComponent('Phase 7 vault')}`);
const groups = found.groups ?? found.results ?? found;
const hit = JSON.stringify(groups).includes(project.id);
if (!hit) fail('global search did not find the new project');
log('search: Ctrl+K search finds the new project');
const style = await owner.post('/writing-styles', { name: 'Plain English', instructions: 'Short sentences. No legalese. Address the reader as "you".' });
log(`writing style saved (${style.id ? 'ok' : 'unexpected'})`);
const tr = await owner.post('/translate/text', { text: 'The Supplier shall indemnify the Customer against all third-party claims.', targetLanguage: 'German', acknowledged: true });
log(`translate → German: "${String(tr.text ?? tr.translation ?? tr.output ?? '').slice(0, 100)}"`);

// ═════════ File generation ═════════
const t = await owner.post('/threads', { title: 'Export check' });
const sse = await owner.post(`/threads/${t.id}/messages`, { content: 'List three common contract termination rights, one line each.', mode: 'answer' }, { raw: true });
await sse.text();
const detail = await owner.get(`/threads/${t.id}`);
const assistant = detail.messages.find((m) => m.role === 'assistant' && m.content.trim());
if (!assistant) fail('no assistant answer to export');
for (const format of ['xlsx', 'pdf']) {
  const res = await owner.post('/exports-p7/generate', { format, source: { kind: 'message', threadId: t.id, messageId: assistant.id, part: 'answer' }, includeCitations: true }, { raw: true });
  const buf = Buffer.from(await res.arrayBuffer());
  const ok = res.ok && (format === 'pdf' ? buf.subarray(0, 4).toString() === '%PDF' : buf.subarray(0, 2).toString() === 'PK');
  if (!ok) fail(`export ${format} → ${res.status} ${buf.subarray(0, 120).toString()}`);
  log(`export: answer as .${format} (${buf.length} bytes)`);
}

// ═════════ Feature controls ═════════
await owner.put('/admin/features', { features: [{ key: 'translate', enabled: false, scope: 'workspace', groupIds: [] }] });
await owner.post('/translate/text', { text: 'Hello', targetLanguage: 'French', acknowledged: true }, { expect: 403 });
const flags = await owner.get('/features');
if ((flags.flags ?? flags).translate !== false) fail('feature flags still show translate on');
await owner.put('/admin/features', { features: [{ key: 'translate', enabled: true, scope: 'workspace', groupIds: [] }] });
await owner.post('/translate/text', { text: 'Hello', targetLanguage: 'French', acknowledged: true });
log('features: translate switched off (403, hidden) and back on');

// ═════════ Governance: recycle bin ═════════
await owner.del(`/projects/${project.id}`, { expect: 204 });
const bin = await owner.get('/vault-p7/recycle');
if (!JSON.stringify(bin).includes(project.id)) fail('deleted project is not in the recycle bin');
await owner.get(`/projects/${project.id}`, { expect: 404 });
await owner.post(`/vault-p7/recycle/project/${project.id}/restore`, {});
await owner.get(`/projects/${project.id}`);
log('recycle bin: project deleted, hidden, listed in the bin and restored');

receiver.close();
log('PHASE 6–7 E2E OK');
