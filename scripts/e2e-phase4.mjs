#!/usr/bin/env node
/**
 * Phase 4 end-to-end check against a running stack (API on :4000 + worker), real or mock model.
 *   node scripts/e2e-phase4.mjs [--base http://localhost:4000/api]
 * Covers: Research (plan → approve → cited report) and the citator (text cite check; grey flags without a
 *         CourtListener token), Agent Builder (create → run → approve plan → cited deliverable → @-mention
 *         suggestion), the contract precedent bank (executed deals → positions → playbook recommendation →
 *         benchmarks on a new review), and Channels (inbound email webhook → Intake request; outbound log).
 */
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:4000/api';
const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...m);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  let cookie = '';
  const call = async (method, p, body, { raw = false, form, expect } = {}) => {
    const res = await fetch(BASE + p, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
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
    const text = await res.text();
    return text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text || null;
  };
  return { get: (p, o) => call('GET', p, undefined, o), post: (p, b, o) => call('POST', p, b, o), patch: (p, b, o) => call('PATCH', p, b, o) };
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
const items = (r) => (Array.isArray(r) ? r : r?.items ?? []);

// ── a short SaaS MSA whose liability cap is set by `capText`; used for executed deals and a live review ──
const msa = (customer, capText) => `MASTER SUBSCRIPTION AGREEMENT

This Master Subscription Agreement is made between ${customer} ("Customer") and Brightline Analytics Inc. ("Provider").

1. SERVICES
1.1 Provider will provide the subscription services described in each order form.

2. FEES
2.1 Customer shall pay all invoices within thirty (30) days of the invoice date.

3. TERM
3.1 This Agreement continues for 12 months and renews automatically for successive 12-month terms unless either party gives notice 60 days before renewal.

4. LIMITATION OF LIABILITY
4.1 Each party's aggregate liability under this Agreement shall not exceed ${capText}.

5. CONFIDENTIALITY
5.1 Each party shall keep the other party's Confidential Information confidential for three (3) years after termination.

6. GOVERNING LAW
6.1 This Agreement is governed by the laws of the State of New York.
`;
const SIX_MONTHS = 'the fees paid by Customer in the six (6) months preceding the claim';

const stamp = Date.now();
const owner = client('owner');
await owner.post('/auth/signup', { email: `p4owner+${stamp}@example.com`, password: 'phase4-pass-123', name: 'Morgan Owner', workspaceName: 'Phase4 LLP' });
const me = await owner.get('/auth/me');
log('owner signed up', me.user.email, 'llm', me.mockLlm ? 'mock' : 'anthropic');

// ═════════ Research & citator ═════════
const project = await owner.post('/projects', { name: 'Data protection research', description: 'Phase 4 check' });
{
  const form = new FormData();
  form.append('files', new Blob([`INTERNAL NOTE: CROSS-BORDER TRANSFERS

Our client Northwind Logistics transfers EU customer personal data to its US analytics provider, Brightline Analytics Inc.
The transfer relies on the EU Standard Contractual Clauses adopted by Commission Implementing Decision (EU) 2021/914.
A transfer impact assessment was completed on 10 January 2026 and concluded that supplementary measures (encryption in transit and at rest) are sufficient.
Brightline is also self-certified under the EU-US Data Privacy Framework.
`], { type: 'text/plain' }), 'transfer-note.txt');
  await owner.post(`/projects/${project.id}/files`, undefined, { form });
}
await poll(() => owner.get(`/projects/${project.id}/files`), (fs) => fs.length === 1 && fs[0].status === 'ready', 'research note ingest');
const cfg = await owner.get('/research/config');
const usable = cfg.sources.filter((s) => s.enabled && s.configured).map((s) => s.id).filter((id) => ['eurlex', 'uk_legislation', 'ecfr', 'edgar'].includes(id));
const run = await owner.post('/research', {
  question: 'What safeguards does EU law require when transferring personal data to a US service provider, and is our client\'s approach in the internal note sufficient?',
  jurisdictions: ['EU'], sources: usable.includes('eurlex') ? ['eurlex'] : usable.slice(0, 1), projectIds: [project.id],
  budget: { maxSearches: 6 },
});
const runId = run.id ?? run.run?.id;
const planned = await poll(() => owner.get(`/research/${runId}`), (r) => (r.run ?? r).status !== 'planning', 'research plan', 300_000);
const pr = planned.run ?? planned;
if (pr.status !== 'awaiting_approval') fail(`research plan ended as ${pr.status}: ${pr.error}`);
log(`research plan: ${pr.plan.length} steps, ${pr.plan.reduce((n, s) => n + (s.searches?.length ?? 0), 0)} searches (courtListener configured: ${cfg.courtListenerConfigured})`);
await owner.post(`/research/${runId}/approve`, {});
const done = await poll(() => owner.get(`/research/${runId}`), (r) => ['done', 'failed', 'cancelled'].includes((r.run ?? r).status), 'research report');
const dr = done.run ?? done;
if (dr.status !== 'done') fail(`research ended as ${dr.status}: ${dr.error}`);
if (!dr.report || !(dr.citations ?? []).length) fail('research report has no citations');
const vstate = dr.citations.reduce((m, c) => ({ ...m, [c.verification]: (m[c.verification] ?? 0) + 1 }), {});
log(`research report: ${dr.report.length} chars, ${dr.citations.length} citations ${JSON.stringify(vstate)}, sources ${[...new Set(dr.citations.map((c) => c.target.kind === 'file' ? 'vault' : c.target.title?.slice(0, 30)))].slice(0, 4).join(' | ')}`);
const brief = 'As held in Marbury v. Madison, 5 U.S. 137 (1803), courts may review the constitutionality of statutes. See also Brown v. Board of Education, 347 U.S. 483 (1954).';
const check = await owner.post('/citator/checks', { sourceKind: 'text', text: brief, title: 'Brief excerpt' });
const checkId = check.id ?? check.check?.id;
const checked = await poll(() => owner.get(`/citator/checks/${checkId}`), (c) => ['done', 'failed'].includes((c.check ?? c).status), 'cite check', 300_000);
const ck = checked.check ?? checked;
if (ck.status !== 'done') fail(`cite check ended as ${ck.status}: ${ck.error}`);
log(`cite check: ${ck.results.length} citations found — ${ck.results.map((r) => `${r.citation ?? r.text} [${r.flag}]`).join(', ')}`);
if (ck.results.length < 2) fail('cite check missed citations in the text');

// ═════════ Agent Builder ═════════
const agent = await owner.post('/agent-builder/agents', {
  name: 'Transfer risk reviewer', handle: `transfer-review-${String(stamp).slice(-5)}`,
  description: 'Reviews cross-border personal data transfers and lists the gaps.',
  instructions: 'Identify the transfer mechanism, the safeguards relied on, and any gaps. Cite the documents for every point.',
  knowledge: { projectIds: [project.id] },
  outputTemplate: '## Transfer mechanism\n## Safeguards\n## Gaps and next steps',
});
const agentId = agent.id ?? agent.agent?.id;
const handle = agent.handle ?? agent.agent?.handle;
const arun = await owner.post(`/agent-builder/agents/${agentId}/run`, { task: 'Review the Northwind to Brightline transfer.', test: true });
const runIdA = arun.runId ?? arun.id ?? arun.run?.id;
let ag = await poll(() => owner.get(`/agents/runs/${runIdA}`), (r) => ['awaiting_approval', 'failed', 'completed'].includes(r.status), 'agent plan', 300_000);
if (ag.status === 'awaiting_approval') await owner.post(`/agents/runs/${runIdA}/approve`, { steps: ag.plan.map((s) => ({ id: s.id, title: s.title, kind: s.kind, detail: s.detail })) });
for (;;) {
  ag = await poll(() => owner.get(`/agents/runs/${runIdA}`), (r) => ['completed', 'failed', 'awaiting_input', 'cancelled'].includes(r.status) || !!r.pendingQuestion, 'custom agent run');
  if (ag.pendingQuestion && ag.status !== 'completed') {
    const q = ag.pendingQuestion;
    await owner.post(`/agents/runs/${runIdA}/answer`, { questionId: q.questionId, answer: q.options?.[0] ?? 'Continue' });
    log(`agent nudge answered: "${q.question.slice(0, 80)}"`);
    continue;
  }
  break;
}
if (ag.status !== 'completed') fail(`custom agent run ended as ${ag.status}: ${ag.error}`);
if (!/Transfer mechanism/i.test(ag.output ?? '') || !(ag.outputCitations ?? []).length) fail('agent deliverable does not follow the template or has no citations');
log(`custom agent @${handle}: ${ag.plan.length} steps, deliverable ${ag.output.length} chars with ${ag.outputCitations.length} citations, follows the output template`);
const sug = await owner.post('/agent-builder/suggest', { prompt: 'Can you review our cross-border personal data transfer to the US provider?' });
const sugList = sug.suggestions ?? (sug.agent ? [sug.agent] : items(sug));
log(`suggested agent for a matching prompt: ${sugList.map((s) => s.name ?? s.agent?.name).filter(Boolean).join(', ') || 'none'}`);

// ═════════ Contract precedent bank ═════════
const playbooks = await owner.get('/playbooks');
const saas = playbooks.find((p) => /saas/i.test(p.name));
if (!saas) fail('SaaS playbook missing');
async function contractFrom(name, text) {
  const form = new FormData();
  form.append('files', new Blob([text], { type: 'text/plain' }), `${name}.txt`);
  form.append('playbookId', saas.id);
  form.append('autoReview', 'true');
  const created = await owner.post('/contracts', undefined, { form });
  return (Array.isArray(created) ? created[0] : created.contract ?? created).id;
}
const executed = [];
for (const customer of ['Acme Robotics Ltd', 'Cedar Health Inc', 'Vertex Foods plc']) executed.push(await contractFrom(`MSA-${customer.split(' ')[0]}`, msa(customer, SIX_MONTHS)));
for (const id of executed) await poll(() => owner.get(`/contracts/${id}`), (c) => ['reviewed', 'negotiating', 'failed'].includes((c.contract ?? c).status), 'executed-deal review');
for (const id of executed) await owner.post(`/contracts/${id}/executed`, {}, { raw: true });
log(`executed deals: ${executed.length} reviewed and marked executed (liability cap: 6 months of fees)`);
const recs = await poll(() => owner.get(`/playbook-recommendations?playbookId=${saas.id}`), (r) => items(r).length > 0, 'playbook recommendation', 300_000);
const recList = items(recs);
log(`playbook recommendations: ${recList.map((r) => `[${r.kind}] ${r.title} (${(r.evidence ?? r.deals ?? []).length || r.evidenceCount || '?'} deals)`).join('; ')}`);
const live = await contractFrom('MSA-Juniper', msa('Juniper Media LLC', 'the fees paid by Customer in the three (3) months preceding the claim'));
await poll(() => owner.get(`/contracts/${live}`), (c) => ['reviewed', 'negotiating', 'failed'].includes((c.contract ?? c).status), 'live review');
const bm = await owner.get(`/contracts/${live}/benchmarks`);
const bmList = items(bm.benchmarks ?? bm);
const capBm = bmList.find((b) => /liab/i.test(b.topic ?? b.ruleTitle ?? ''));
if (!capBm) fail(`no liability benchmark on the live review (${bmList.length} benchmarks)`);
const brief4 = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && typeof v !== 'object').slice(0, 12));
log(`benchmark (liability cap): ${JSON.stringify(brief4(capBm))}`);
const portfolio = await owner.get('/contracts/portfolio');
log(`portfolio: ${Object.keys(portfolio).join(', ')}`);

// ═════════ Channels: inbound email → Intake ═════════
await owner.get('/intake/types'); // seeds request types
const inbox = await owner.post('/channels/inboxes', { target: 'intake', address: `legal-${stamp}@inbound.example` });
const hook = new URL(inbox.webhookUrlWithAuth);
const basic = 'Basic ' + Buffer.from(`${decodeURIComponent(hook.username)}:${decodeURIComponent(hook.password)}`).toString('base64');
const hookPath = hook.pathname.replace(/^\/api/, '');
const mail = {
  From: 'Jordan Sales <jordan@client.example>', FromFull: { Email: 'jordan@client.example', Name: 'Jordan Sales' },
  To: inbox.inbox?.address ?? `legal-${stamp}@inbound.example`, Subject: 'Need an NDA reviewed before Friday',
  MessageID: `<e2e-${stamp}@client.example>`, TextBody: 'Hi Legal, a prospect sent us their mutual NDA. Can you review it before our call on Friday?',
  StrippedTextReply: '', Headers: [{ Name: 'Message-ID', Value: `<e2e-${stamp}@client.example>` }], Attachments: [],
};
const bad = await fetch(BASE + hookPath, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from('x:wrong').toString('base64') }, body: JSON.stringify(mail) });
if (bad.status !== 403) fail(`inbound email with a wrong secret should be 403, got ${bad.status}`);
const good = await fetch(BASE + hookPath, { method: 'POST', headers: { 'content-type': 'application/json', authorization: basic }, body: JSON.stringify(mail) });
if (!good.ok) fail(`inbound email webhook → ${good.status} ${await good.text()}`);
const emailReq = await poll(() => owner.get('/intake/requests?view=all'), (r) => items(r).some((x) => x.channel === 'email'), 'email intake request', 120_000);
const er = items(emailReq).find((x) => x.channel === 'email');
log(`inbound email → intake ${er.reference} "${er.title}" (wrong secret 403)`);
const outbound = await poll(() => owner.get('/channels/outbound'), (r) => items(r).length > 0, 'acknowledgement email (log transport)', 180_000);
log(`outbound log: ${items(outbound).length} message(s), e.g. "${items(outbound)[0].subject}" → ${items(outbound)[0].to} [${items(outbound)[0].status}]`);

// ═════════ audit ═════════
const audit = await owner.get('/admin/audit?limit=300');
const actions = new Set(items(audit).map((e) => e.action));
for (const a of ['research.create', 'research.approve', 'citecheck.run', 'agent_builder.create', 'agent_builder.run', 'precedent.extract', 'channel.configure', 'channel.inbound']) if (!actions.has(a)) fail('audit missing ' + a);
log(`audit: ${actions.size} action types incl. all Phase 4 checks`);
console.log(`\nPASS: Phase 4 end-to-end flow (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
