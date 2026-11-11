#!/usr/bin/env node
/**
 * Phase 5 end-to-end check against a running stack (API on :4000 + worker), real or mock model.
 *   node scripts/e2e-phase5.mjs [--base http://localhost:4000/api] [--skip-eval]
 * Covers: the legal knowledge graph (index an EU act, search, precedent flags), Quality & evals (estimate →
 *         confirmed live run of the smallest built-in set on the configured model), Enterprise hardening (DLP
 *         preview, redact and block on Assist prompts, a blocking usage limit, region and key status, the security
 *         event log) and Live sync & Teams (live-sync status, the Teams endpoint rejects unsigned activities,
 *         mailbox providers). Mailbox and DMS OAuth and real Teams traffic need provider accounts and are covered
 *         by the API e2e tests with fakes.
 */
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : a), []));
const BASE = typeof args.base === 'string' ? args.base : 'http://localhost:4000/api';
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
    if (expect !== undefined) {
      if (res.status !== expect) fail(`${name} ${method} ${p} → expected ${expect}, got ${res.status} ${await res.text()}`);
      const t = await res.text();
      try { return JSON.parse(t); } catch { return t; }
    }
    if (!res.ok) fail(`${name} ${method} ${p} → ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text || null;
  };
  return {
    get: (p, o) => call('GET', p, undefined, o), post: (p, b, o) => call('POST', p, b, o),
    put: (p, b, o) => call('PUT', p, b, o), patch: (p, b, o) => call('PATCH', p, b, o), del: (p, o) => call('DELETE', p, undefined, o),
  };
}
async function poll(fn, ok, label, timeoutMs = 900_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) fail(`timeout waiting for ${label}`);
    await wait(2500);
  }
}
/** Send an Assist message; returns { status, text } (the SSE body when the stream opened). */
async function ask(c, threadId, content) {
  const res = await c.post(`/threads/${threadId}/messages`, { content, mode: 'answer' }, { raw: true });
  return { status: res.status, text: await res.text() };
}

const stamp = Date.now();
const owner = client('owner');
await owner.post('/auth/signup', { email: `p5owner+${stamp}@example.com`, password: 'phase5-pass-123', name: 'Riley Owner', workspaceName: 'Phase5 LLP' });
const me = await owner.get('/auth/me');
log('owner signed up', me.user.email, 'llm', me.mockLlm ? 'mock' : 'anthropic');

// ═════════ Legal knowledge graph ═════════
{
  const before = await owner.get('/graph/stats');
  await owner.post('/graph/ingest', { source: 'celex', id: '32016R0679' }, { expect: 202 });
  const node = await poll(async () => {
    const r = await owner.get(`/graph/lookup/${encodeURIComponent('celex:32016R0679')}`, { raw: true });
    return r.ok ? r.json() : null;
  }, (n) => !!n, 'GDPR in the graph', 300_000);
  log(`graph: GDPR node "${node.label.slice(0, 70)}" (${node.kind}, ${node.subtitle ?? ''}); public nodes before ${before.publicNodes}`);
  const found = await owner.get(`/graph/search?q=${encodeURIComponent('data protection')}&scope=public`);
  if (!found.length) fail('graph search found nothing for "data protection"');
  const detail = await owner.get(`/graph/nodes/${node.id}`);
  log(`graph: search returned ${found.length} nodes; GDPR detail: flag ${detail.flag?.status ?? detail.flag?.kind ?? 'none'}, ${detail.groups.reduce((n, g) => n + (g.nodes?.length ?? g.items?.length ?? 0), 0)} neighbours, ${detail.provisions.length} provisions, ${detail.timeline.length} timeline events`);
  // The 1995 Directive is not in the graph yet: the first call queues it, later calls should flag it as repealed.
  const DIRECTIVE = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:31995L0046';
  const authorities = [{ url: 'https://eur-lex.europa.eu/eli/reg/2016/679/oj', title: 'Regulation (EU) 2016/679' }, { url: DIRECTIVE, title: 'Directive 95/46/EC' }];
  const flags = await poll(() => owner.post('/graph/flags', { authorities }), (f) => !!f.flags?.[DIRECTIVE], 'precedent flag for Directive 95/46/EC', 180_000);
  log(`graph flags: ${JSON.stringify(flags.flags).slice(0, 400)}`);
}

// ═════════ Enterprise hardening ═════════
const thread = await owner.post('/threads', { title: 'Phase 5 policy check' });
{
  const overview = await owner.get('/security/overview');
  log(`security overview: ${JSON.stringify(overview).slice(0, 200)}`);
  const region = await owner.get('/security/region');
  const keys = await owner.get('/security/keys');
  log(`region ${JSON.stringify(region).slice(0, 120)}; keys ${JSON.stringify(keys).slice(0, 120)}`);

  const SAMPLE = 'Please email jane.doe@northwind.example and charge card 4111 1111 1111 1111 for the retainer.';
  const preview = await owner.post('/security/dlp/test', { text: SAMPLE, policy: { mode: 'redact', detectors: ['email', 'card'], customPatterns: [], scope: { prompts: true, uploads: false, exports: false, sources: false }, allowList: [] } });
  log(`dlp preview: ${JSON.stringify(preview).slice(0, 240)}`);
  if (!JSON.stringify(preview).includes('card')) fail('DLP preview did not detect the card number');

  await owner.put('/security/dlp', { mode: 'redact', detectors: ['email', 'card'], customPatterns: [], scope: { prompts: true, uploads: false, exports: false, sources: false }, allowList: [] });
  const redacted = await ask(owner, thread.id, `Repeat back exactly, word for word: ${SAMPLE}`);
  if (redacted.status !== 200 && redacted.status !== 201) fail(`redact-mode message failed ${redacted.status} ${redacted.text.slice(0, 200)}`);
  const leaked = redacted.text.includes('4111 1111 1111 1111') || redacted.text.includes('jane.doe@northwind.example');
  log(`dlp redact: assistant reply ${leaked ? 'CONTAINS' : 'does not contain'} the raw values`);
  if (leaked) fail('redact mode let the raw values reach the model');

  await owner.put('/security/dlp', { mode: 'block', detectors: ['email', 'card'], customPatterns: [], scope: { prompts: true, uploads: false, exports: false, sources: false }, allowList: [] });
  const blocked = await ask(owner, thread.id, SAMPLE);
  const blockedOk = blocked.status === 422 || /"type":"error","message":"Blocked by your workspace's data-loss policy/.test(blocked.text);
  log(`dlp block: status ${blocked.status} ${(blocked.text.match(/"type":"error","message":"([^"]*)/)?.[1] ?? 'no error event').slice(0, 160)}`);
  if (!blockedOk) fail('block mode did not stop the prompt');
  await owner.put('/security/dlp', { mode: 'off', detectors: [], customPatterns: [], scope: { prompts: true, uploads: false, exports: false, sources: false }, allowList: [] });

  // A cap below what one answer uses: the first request after the limit may run, the next must be refused at once
  // (back to back, inside the guard's usage cache window).
  const limit = await owner.post('/security/limits', { scope: 'workspace', period: 'day', maxTokens: 1, action: 'block', enabled: true }, { expect: 201 });
  await ask(owner, thread.id, 'Say hello.');
  const capped = await ask(owner, thread.id, 'What is an indemnity?');
  const refused = capped.status === 429 || /"type":"error","message":"[^"]*usage limit/i.test(capped.text);
  log(`usage limit: status ${capped.status} ${(capped.text.match(/"type":"error","message":"([^"]*)/)?.[1] ?? 'no error event').slice(0, 160)}`);
  if (!refused) fail('the blocking usage limit did not stop the request');
  await owner.del(`/security/limits/${limit.id}`);

  const events = await owner.get('/security/events');
  const list = Array.isArray(events) ? events : events.items ?? events.events ?? [];
  log(`security events: ${list.length} — ${[...new Set(list.map((e) => e.action ?? e.kind))].slice(0, 8).join(', ')}`);
}

// ═════════ Live sync & Teams ═════════
{
  const live = await owner.get('/dms/live');
  log(`dms live: ${JSON.stringify(live).slice(0, 200)}`);
  const teams = await owner.get('/teams/installation');
  log(`teams: configured ${teams.configured}, endpoint ${teams.messagingEndpoint} (https ${teams.endpointIsHttps})`);
  const unsigned = await fetch(`${BASE}/teams/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'message', id: 'x', text: 'hi' }) });
  if (unsigned.status !== 401) fail(`unsigned Teams activity → expected 401, got ${unsigned.status}`);
  const providers = await owner.get('/mail/providers');
  log(`teams rejects unsigned activities (401); mail providers ${JSON.stringify(providers).slice(0, 200)}`);
}

// ═════════ Quality & evals ═════════
if (!args['skip-eval']) {
  const sets = await owner.get('/evals/sets');
  const set = [...sets].sort((a, b) => a.caseCount - b.caseCount)[0];
  if (!set) fail('no eval sets');
  const est = await owner.get(`/evals/sets/${set.id}/estimate?mode=live`);
  log(`eval set ${set.slug} (${set.caseCount} cases): estimate $${est.estimateUsd.toFixed(4)} ${est.mockMode ? '(mock)' : ''} models ${JSON.stringify(est.models)}`);
  await owner.post('/evals/runs', { setId: set.id, mode: 'live', confirmEstimateUsd: est.estimateUsd + 1, confirm: true }, { expect: 409 });
  const started = await owner.post('/evals/runs', { setId: set.id, mode: 'live', confirmEstimateUsd: est.estimateUsd, confirm: true });
  const done = await poll(() => owner.get(`/evals/runs/${started.id}`), (r) => ['done', 'failed', 'cancelled'].includes(r.status), 'eval run');
  if (done.status !== 'done') fail(`eval run ended as ${done.status}: ${done.error}`);
  const passed = done.results.filter((r) => r.passed ?? r.pass).length;
  log(`eval run: ${passed}/${done.results.length} passed, totals ${JSON.stringify(done.totals).slice(0, 200)}, cost $${done.costUsd ?? '?'}`);
  const dash = await owner.get('/evals/dashboard');
  log(`eval dashboard: ${JSON.stringify(dash).slice(0, 160)}`);
}

log('PHASE 5 E2E OK');
