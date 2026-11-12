#!/usr/bin/env node
/**
 * Seeds the local demo workspace with realistic data for UI work and demos (real or mock model).
 *   node scripts/seed-demo.mjs [--base http://localhost:4000/api]
 * Signs in as DEMO_EMAIL / DEMO_PASSWORD (default: the README's local demo account) and creates:
 * a commercial contracts project (12 agreements) with a 6-column review grid, a cited Assist thread,
 * a litigation project, a reviewed contract and a matter from a template. Safe to re-run (adds more).
 */
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const BASE = args.base ?? 'http://localhost:4000/api';
const log = (...m) => console.log('[seed]', ...m);
const fail = (m) => { console.error('FAIL:', m); process.exit(1); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = '';
async function call(method, p, body, form) {
  const res = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) }, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
  const text = await res.text();
  if (!res.ok) fail(`${method} ${p} -> ${res.status} ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return text; }
}
async function poll(fn, ok, label, ms = 900_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) fail('timeout: ' + label); await wait(2000); }
}
const upload = async (projectId, files) => {
  const form = new FormData();
  for (const [name, text] of files) form.append('files', new Blob([text], { type: 'text/plain' }), name);
  return call('POST', `/projects/${projectId}/files`, undefined, form);
};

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


await call('POST', '/auth/login', { email: process.env.DEMO_EMAIL ?? 'demo@edura.test', password: process.env.DEMO_PASSWORD ?? 'Northwind-Briefing-2026' });
log('signed in');

// 1. Commercial contracts project with a review grid
const commercial = await call('POST', '/projects', { name: 'Northwind — Commercial contracts', description: 'Supplier and customer MSAs under review for the Q4 renewal programme.' });
await upload(commercial.id, Array.from({ length: 12 }, (_, i) => [`MSA-${1000 + i}.txt`, contract(i)]));
await poll(() => call('GET', `/projects/${commercial.id}/files`), (fs) => fs.length === 12 && fs.every((f) => f.status === 'ready'), 'ingest');
log('12 agreements ready');
const columns = [
  { title: 'Customer', prompt: 'Who is the Customer?', type: 'text' },
  { title: 'Change of control', prompt: 'Does the agreement give a termination right on change of control?', type: 'yes_no' },
  { title: 'Liability cap', prompt: 'What is the aggregate liability cap?', type: 'currency' },
  { title: 'Term (months)', prompt: 'What is the initial term in months?', type: 'number' },
  { title: 'Governing law', prompt: 'Which law governs the agreement?', type: 'classification', options: ['New York', 'Delaware', 'England and Wales', 'California', 'Other'] },
  { title: 'Termination notice', prompt: 'How many days notice are required to terminate for convenience?', type: 'number' },
];
const grid = await call('POST', '/grids', { projectId: commercial.id, name: 'MSA renewal review', columns });
await poll(() => call('GET', `/grids/${grid.id}`), (g) => g.cells.every((c) => ['done', 'error', 'edited'].includes(c.status)), 'grid');
log('grid complete');

// 2. A cited Assist thread over the project
const thread = await call('POST', '/threads', { title: 'Change-of-control exposure' });
const res = await fetch(`${BASE}/threads/${thread.id}/messages`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Which of these agreements let the customer terminate on a change of control of the supplier, and what notice applies? Cite each agreement.', context: { sources: [], projectIds: [commercial.id], fileIds: [] }, mode: 'answer' }) });
await res.text();
log('assist answer saved');

// 3. Litigation project
const lit = await call('POST', '/projects', { name: 'Orion v. Helix — Litigation', description: 'Breach of supply agreement; witness statements and correspondence.' });
await upload(lit.id, [
  ['witness-statement-patel.txt', [
    'WITNESS STATEMENT OF PRIYA PATEL', '',
    '1. I am Head of Procurement at Orion Software. On 3 January 2024 I met Helix Biotech to agree delivery dates.',
    '2. On 20 May 2024 Helix confirmed by email that the first shipment would arrive on 1 June 2024.',
    '3. The shipment did not arrive until 14 August 2024, which caused Orion to miss its product launch.',
  ].join('\n')],
  ['email-okafor-2024-05-20.txt', [
    'From: David Okafor (Helix Biotech)', 'To: Priya Patel (Orion Software)', 'Date: 20 May 2024', 'Subject: Shipment schedule', '',
    'Priya, I can confirm the first shipment will leave our facility on 28 May and arrive by 1 June 2024. Regards, David',
  ].join('\n')],
  ['supply-agreement-extract.txt', [
    'SUPPLY AGREEMENT (EXTRACT)', '',
    'Clause 6.1 Delivery. Supplier shall deliver the Products by the dates in Schedule 2. Time is of the essence.',
    'Clause 6.4 Late delivery. If delivery is more than 30 days late, Customer may claim liquidated damages of 1% of the order value per week, capped at 10%.',
  ].join('\n')],
]);
log('litigation project created');

// 4. A reviewed contract against the SaaS playbook
const playbooks = await call('GET', '/playbooks');
const saas = playbooks.find((p) => /saas/i.test(p.name)) ?? playbooks[0];
const form = new FormData();
form.append('files', new Blob([contract(3)], { type: 'text/plain' }), 'Bluefin-Capital-MSA.txt');
if (saas) form.append('playbookId', saas.id);
form.append('projectId', commercial.id);
form.append('autoReview', 'true');
await call('POST', '/contracts', undefined, form);
log('contract uploaded for review');

// 5. A matter from a template
const templates = await call('GET', '/matter-templates');
const tpl = templates.find((t) => /negotiation/i.test(t.name)) ?? templates[0];
await call('POST', '/matters', { name: 'Northwind Q4 renewals', clientName: 'Northwind Logistics', templateId: tpl.id, projectId: commercial.id });
log('matter created');
log('done');
