/**
 * Phase 8 — W: Word and Outlook add-in additions, end to end against the compiled API (dist/) and the docker Postgres + Redis:
 * Vault projects / knowledge sources / writing style / model on Word edits (same access checks as Assist), memory and
 * organisation context in the prompt, the preset actions (proofread, translate, redact, convert to template, fill template),
 * template prefill from a Vault file, edit feedback into memory suggestions, Outlook agents with attachments, and the
 * first-pass review of a draft. Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from sessions limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[addin-p8 e2e] Postgres/Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@addin-p8.edura.test`;
const PASSWORD = 'correct-horse-battery';

const NDA = `MUTUAL NON-DISCLOSURE AGREEMENT

This Agreement is made on 1 January 2026 between Northwind Analytics Inc. (the "Discloser") and Contoso Legal LLP (the "Recipient").

1. Confidentiality. The Recipient shal keep teh Confidential Information secret. Contact jo.smith@northwind.example for questions.

2. Fees. The Recipient shall pay $50,000 to Northwind Analytics Inc. by March 3, 2026.`;

const TEMPLATE = 'This Agreement is between [Party A] and [Party B]. It starts on [Effective Date]. [Party A] shall pay [Fee Amount].';

const REFERENCE_FILE = `Matter sheet\nParty A: Acme Holdings Ltd\nParty B: Beta GmbH\nEffective Date: 5 May 2025\nThe fee is $12,000 a year.`;

const EMAIL = {
  subject: `Renewal ${run}: liability cap`,
  from: 'Dana Smith <dana@client.example>',
  to: ['owner@firm.example'],
  cc: [],
  date: '2026-11-10T09:00:00Z',
  body: 'Hi,\nOur board wants the liability cap raised to 2x fees. Please review the attached amendment.\nThanks, Dana',
};

type Agent = ReturnType<typeof request.agent>;
interface Captured { task: string; model: string; system: string; systemDynamic: string; user: string }

describe.skipIf(!ok)('Phase 8 W: add-in additions e2e', () => {
  let app: INestApplication;
  let owner: Agent; let member: Agent; let viewer: Agent;
  let workspaceId: string;
  let ai: typeof import('@edura/ai');
  let retrieval: typeof import('@edura/retrieval');
  let projectId: string;
  let fileId: string;
  let styleId: string;
  let modelId: string;
  const captured: Captured[] = [];

  beforeAll(async () => {
    ai = require('@edura/ai') as typeof import('@edura/ai');
    retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
    // A spy over the mock model, so the tests can see exactly what each add-in call sent.
    class Spy extends ai.MockProvider {
      override async chat(req: Parameters<InstanceType<typeof ai.MockProvider>['chat']>[0]) {
        captured.push({
          task: req.task, model: req.model, system: req.system, systemDynamic: req.systemDynamic ?? '',
          user: req.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'),
        });
        return super.chat(req);
      }
    }
    ai.setLLMForTesting(new Spy());
    ai.setUsageSinkForTesting(async () => undefined);

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    [owner, member, viewer] = Array.from({ length: 3 }, () => request.agent(http));
    const res = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `AddinP8 ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
    for (const [who, role, agent] of [['member', 'member', member], ['viewer', 'viewer', viewer]] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      expect((await signupVerified(agent, { email: email(who), password: PASSWORD, name: who, workspaceName: 'ignored' })).status).toBe(201);
    }

    // A Vault project with a reference file (ready, so it can be searched and read), a personal style and a remembered preference.
    const p = await owner.post('/api/projects').send({ name: `Reference ${run}` });
    expect(p.status).toBe(201);
    projectId = p.body.id;
    const up = await owner.post(`/api/projects/${projectId}/files`).attach('files', Buffer.from(REFERENCE_FILE), 'matter-sheet.txt');
    expect(up.status).toBe(201);
    fileId = up.body[0].id;
    await retrieval.ingestFile(fileId);
    const style = await owner.post('/api/writing-styles').send({ name: `Crisp ${run}`, instructions: 'Short sentences. British spelling.' });
    expect(style.status).toBe(201);
    styleId = style.body.id;
    expect((await owner.post('/api/memories').send({ content: 'Always use British spelling', category: 'style' })).status).toBe(201);
    const cfg = await owner.get('/api/assist-p7/config');
    modelId = cfg.body.models.find((m: { allowed: boolean }) => m.allowed).id;
  }, 120_000);

  afterAll(async () => {
    ai?.setLLMForTesting(null);
    ai?.setUsageSinkForTesting(null);
    ai?.setUsageGuard(null);
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@addin-p8.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  const last = (task = 'addin') => [...captured].reverse().find((c) => c.task === task)!;

  describe('context: projects, sources, style, model, memory', () => {
    it('grounds Word suggestions in a Vault project, and applies the style, the model and the remembered preferences', async () => {
      const r = await owner.post('/api/addin/word/suggestions').send({
        text: NDA, instruction: 'Matter sheet: align the parties and fee', projectIds: [projectId], styleId, model: modelId,
      });
      expect(r.status).toBe(200);
      expect(r.body.suggestions.length).toBeGreaterThan(0);
      for (const s of r.body.suggestions) expect(NDA.slice(s.start, s.start + s.original.length)).toBe(s.original);
      expect(r.body.applied).toMatchObject({ style: `Crisp ${run}`, model: modelId, projects: 1 });
      expect(r.body.applied.memories).toBeGreaterThanOrEqual(1);
      expect(r.body.applied.passages.join(' ')).toContain('matter-sheet.txt');
      const c = last();
      expect(c.model).toBe(modelId);
      expect(c.systemDynamic).toContain('British spelling'); // the writing style
      expect(c.systemDynamic).toContain('Always use British spelling'); // memory
      expect(c.user).toContain('<sources>');
      expect(c.user).toContain('Beta GmbH'); // a passage of the project file
    });

    it('uses the same checks as Assist: unreadable projects, disabled sources, unknown or foreign styles, disallowed models', async () => {
      expect((await member.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'x', projectIds: [projectId] })).status).toBe(404);
      expect((await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'x', sources: ['web'] })).status).toBe(400); // not enabled for the workspace
      expect((await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'x', projectIds: [randomUUID()] })).status).toBe(404);
      expect((await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'x', styleId: 'nope' })).status).toBe(400);
      // A personal style of another user, an unknown model: ignored (Assist falls back the same way), and the response says so.
      const mine = await member.post('/api/writing-styles').send({ name: `Mine ${run}`, instructions: 'Use bullet points.' });
      const foreign = await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'tighten', styleId: mine.body.id, model: 'claude-made-up-9' });
      expect(foreign.status).toBe(200);
      expect(foreign.body.applied.style).toBeNull();
      expect(foreign.body.applied.model).toBeNull();
      expect(last().systemDynamic).not.toContain('bullet points');
      // Viewers may ask (read-only).
      expect((await viewer.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'tighten' })).status).toBe(200);
    });

    it('applies context to alternatives, agents-free paths and reply drafts too', async () => {
      const alt = await owner.post('/api/addin/word/alternatives').send({ text: NDA, instruction: 'tighten', count: 3, styleId, projectIds: [projectId] });
      expect(alt.status).toBe(200);
      expect(last().systemDynamic).toContain('British spelling');
      expect(last().user).toContain('<sources>');
      expect((await member.post('/api/addin/word/alternatives').send({ text: NDA, instruction: 'tighten', count: 3, projectIds: [projectId] })).status).toBe(404);

      const reply = await owner.post('/api/addin/outlook/draft-reply').send({ email: EMAIL, projectIds: [projectId], styleId });
      expect(reply.status).toBe(200);
      expect(last().systemDynamic).toContain('Always use British spelling');
      expect(last().systemDynamic).toContain('British spelling');
    });

    it('goes through callLLM: usage limits apply to model-backed presets, while redact never calls a model', async () => {
      ai.setUsageGuard(() => { throw new ai.UsageLimitError('Usage limit reached'); });
      try {
        expect((await owner.post('/api/addin/word/preset').send({ preset: 'proofread', text: NDA })).status).toBe(429);
        expect((await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'tighten' })).status).toBe(429);
        expect((await owner.post('/api/addin/word/preset').send({ preset: 'redact', text: NDA })).status).toBe(200);
      } finally {
        ai.setUsageGuard(null);
      }
      ai.setPromptFilter(() => { throw new ai.PolicyBlockedError('Blocked by policy'); });
      try {
        expect((await owner.post('/api/addin/word/preset').send({ preset: 'translate', language: 'German', text: NDA })).status).toBe(422);
      } finally {
        ai.setPromptFilter(null);
      }
    });
  });

  describe('preset actions', () => {
    it('proofread: minimal exact edits for typos', async () => {
      const r = await owner.post('/api/addin/word/preset').send({ preset: 'proofread', text: NDA, scope: 'document' });
      expect(r.status).toBe(200);
      expect(r.body.preset).toBe('proofread');
      const pairs = r.body.suggestions.map((s: { original: string; replacement: string }) => `${s.original}=>${s.replacement}`);
      expect(pairs).toEqual(expect.arrayContaining(['shal=>shall', 'teh=>the']));
      for (const s of r.body.suggestions) expect(NDA.slice(s.start, s.start + s.original.length)).toBe(s.original);
      expect(last().user).toContain('Proofread the text');
      expect(last().systemDynamic).toContain('Always use British spelling');
    });

    it('translate: needs a language; one suggestion per paragraph', async () => {
      expect((await owner.post('/api/addin/word/preset').send({ preset: 'translate', text: NDA })).status).toBe(400);
      const r = await owner.post('/api/addin/word/preset').send({ preset: 'translate', language: 'German', text: NDA });
      expect(r.status).toBe(200);
      expect(r.body.suggestions.length).toBeGreaterThan(2);
      for (const s of r.body.suggestions) expect(s.replacement.startsWith('[German] ')).toBe(true);
      expect(last().user).toContain('Translate the text into German');
    });

    it('redact: finds DLP entities (no model call) and replaces every occurrence with a typed token', async () => {
      const before = captured.length;
      const text = `${NDA}\nAgain: jo.smith@northwind.example. Card 4111 1111 1111 1111. Project Falcon.`;
      const r = await owner.post('/api/addin/word/preset').send({ preset: 'redact', text, terms: ['falcon'] });
      expect(r.status).toBe(200);
      expect(captured.length).toBe(before);
      const email = r.body.suggestions.find((s: { original: string }) => s.original === 'jo.smith@northwind.example');
      expect(email).toMatchObject({ replacement: '[REDACTED: EMAIL]', all: true, count: 2 });
      expect(r.body.suggestions.some((s: { replacement: string }) => s.replacement === '[REDACTED: CARD]')).toBe(true);
      expect(r.body.suggestions.find((s: { original: string }) => s.original === 'Falcon')?.replacement).toBe('[REDACTED]');
      expect(r.body.entities.map((e: { detector: string }) => e.detector)).toEqual(expect.arrayContaining(['email', 'card', 'term']));
      const only = await owner.post('/api/addin/word/preset').send({ preset: 'redact', text, entityTypes: ['card'] });
      expect(only.body.suggestions.map((s: { replacement: string }) => s.replacement)).toEqual(['[REDACTED: CARD]']);
      // The audit event carries counts, never the values.
      const rows = await db.getDb().select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'addin.preset')));
      expect(rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(rows.map((x) => x.metadata))).not.toContain('northwind.example');
    });

    it('convert to template: parties, dates and amounts become consistent placeholders', async () => {
      const r = await owner.post('/api/addin/word/preset').send({ preset: 'to_template', text: NDA, scope: 'document' });
      expect(r.status).toBe(200);
      const by = Object.fromEntries(r.body.suggestions.map((s: { original: string; replacement: string }) => [s.original, s.replacement]));
      expect(by['Northwind Analytics Inc.']).toBe('[Party A]');
      expect(by['Contoso Legal LLP']).toBe('[Party B]');
      expect(by['$50,000']).toMatch(/^\[.+\]$/);
      expect(by['1 January 2026']).toMatch(/^\[.+\]$/);
      const party = r.body.suggestions.find((s: { original: string }) => s.original === 'Northwind Analytics Inc.');
      expect(party).toMatchObject({ all: true, count: 2 });
      expect(r.body.placeholders.map((p: { label: string }) => p.label)).toEqual(expect.arrayContaining(['Party A', 'Party B']));
    });

    it('fill template: scans placeholders, prefills from a Vault file, then fills from the answers', async () => {
      const scan = await viewer.post('/api/addin/word/template/scan').send({ text: TEMPLATE });
      expect(scan.status).toBe(200);
      expect(scan.body.placeholders.map((p: { label: string; count: number }) => [p.label, p.count])).toEqual([['Party A', 2], ['Party B', 1], ['Effective Date', 1], ['Fee Amount', 1]]);

      const pre = await owner.post('/api/addin/word/template/prefill').send({ fileId, placeholders: ['Party A', 'Party B', 'Effective Date', 'Fee Amount', 'Governing Law'] });
      expect(pre.status).toBe(200);
      expect(pre.body.fileName).toBe('matter-sheet.txt');
      expect(pre.body.values).toMatchObject({ 'Party A': 'Acme Holdings Ltd', 'Party B': 'Beta GmbH', 'Effective Date': '5 May 2025', 'Fee Amount': '$12,000' });
      expect(pre.body.values['Governing Law']).toBeUndefined();
      expect(pre.body.found).toBe(4);
      // Access: the member cannot read the owner's project file; unknown files are 404.
      expect((await member.post('/api/addin/word/template/prefill').send({ fileId, placeholders: ['Party A'] })).status).toBe(404);
      expect((await owner.post('/api/addin/word/template/prefill').send({ fileId: randomUUID(), placeholders: ['Party A'] })).status).toBe(404);

      const fill = await owner.post('/api/addin/word/preset').send({
        preset: 'fill_template', text: TEMPLATE, answers: { ...pre.body.values, 'Fee Amount': '' },
      });
      expect(fill.status).toBe(200);
      expect(fill.body.suggestions.map((s: { original: string; replacement: string; count: number }) => [s.original, s.replacement, s.count])).toEqual([
        ['[Party A]', 'Acme Holdings Ltd', 2], ['[Party B]', 'Beta GmbH', 1], ['[Effective Date]', '5 May 2025', 1],
      ]);
      expect(fill.body.placeholders.filter((p: { value: string | null }) => p.value === null).map((p: { label: string }) => p.label)).toEqual(['Fee Amount']);
    });

    it('validates input', async () => {
      expect((await owner.post('/api/addin/word/preset').send({ preset: 'nope', text: 'x' })).status).toBe(400);
      expect((await owner.post('/api/addin/word/preset').send({ preset: 'redact', text: '' })).status).toBe(400);
      expect((await owner.post('/api/addin/word/preset').send({ preset: 'redact', text: 'x', projectIds: [randomUUID(), randomUUID(), randomUUID()] })).status).toBe(400);
    });
  });

  describe('memory from add-in edits', () => {
    it('proposes a "Remember this?" card from a standing instruction, which the user can accept', async () => {
      const r = await owner.post('/api/addin/edit-feedback').send({
        instruction: 'From now on use the term "Counterparty" rather than "Recipient" in my drafts', host: 'word',
        edits: [{ original: 'the Recipient shall', replacement: 'the Counterparty shall' }],
      });
      expect(r.status).toBe(200);
      expect(r.body.suggestion).toMatchObject({ status: 'pending' });
      expect(r.body.suggestion.content).toContain('Counterparty');
      const listed = await owner.get('/api/memory-p7/suggestions');
      expect(listed.body.map((s: { id: string }) => s.id)).toContain(r.body.suggestion.id);
      // The same preference is not proposed twice.
      const again = await owner.post('/api/addin/edit-feedback').send({
        instruction: 'From now on use the term "Counterparty" rather than "Recipient" in my drafts', host: 'word',
        edits: [{ original: 'the Recipient shall', replacement: 'the Counterparty shall' }],
      });
      expect(again.body.suggestion).toBeNull();
      const accepted = await owner.post(`/api/memory-p7/suggestions/${r.body.suggestion.id}/accept`).send({});
      expect(accepted.status).toBe(200);
      // The accepted memory now shapes the next add-in prompt.
      await owner.post('/api/addin/word/suggestions').send({ text: NDA, instruction: 'tighten' });
      expect(last().systemDynamic).toContain('Counterparty');
    });

    it('infers a preference from one wording swap repeated across accepted edits', async () => {
      const r = await owner.post('/api/addin/edit-feedback').send({
        instruction: 'Plain English', host: 'word',
        edits: ['shall pay', 'shall deliver', 'it shall end'].map((o) => ({ original: o, replacement: o.replace('shall', 'will') })),
      });
      expect(r.status).toBe(200);
      expect(r.body.suggestion?.content).toBe('Use "will" instead of "shall" when drafting.');
      expect((await owner.post('/api/addin/edit-feedback').send({ instruction: 'x', edits: [] })).status).toBe(400);
    });

    it('is read-only for viewers (they store nothing)', async () => {
      expect((await viewer.post('/api/addin/edit-feedback').send({ instruction: 'Always use UK spelling', edits: [{ original: 'a', replacement: 'b' }] })).status).toBe(403);
    });
  });

  describe('Outlook', () => {
    let agentId: string;

    it('lists text-based custom agents and runs one on the email and its attachments', async () => {
      const agent = await owner.post('/api/agent-builder/agents').send({
        name: `Email triager ${run}`, description: 'Pulls the asks and deadlines out of an email', instructions: 'List the asks, deadlines and risks.',
        outputTemplate: '## Asks\n## Risks', inputs: [{ key: 'party', label: 'We act for', type: 'text', required: true }],
      });
      expect(agent.status).toBe(201);
      agentId = agent.body.id;
      expect((await owner.get('/api/addin/outlook/agents')).body.map((a: { id: string }) => a.id)).toContain(agentId);
      expect((await member.get('/api/addin/outlook/agents')).body.map((a: { id: string }) => a.id)).not.toContain(agentId);

      const payload = JSON.stringify({ email: EMAIL, task: 'Triage this email', inputs: { party: 'Customer' } });
      const r = await owner.post(`/api/addin/outlook/agents/${agentId}/run`)
        .field('payload', payload)
        .attach('files', Buffer.from('Amendment No. 1: the liability cap is raised to two times the annual fees, effective 1 December 2026.'), 'amendment.txt')
        .attach('files', Buffer.from('MZ'), 'setup.exe');
      expect(r.status).toBe(200);
      expect(r.body.agentName).toBe(`Email triager ${run}`);
      expect(r.body.markdown).toContain('## Asks');
      expect(r.body.attachmentsRead).toEqual(['amendment.txt']);
      expect(r.body.attachmentsSkipped).toEqual([expect.objectContaining({ name: 'setup.exe' })]);
      expect(r.body.passages.length).toBeGreaterThan(0);
      const sources = new Set(r.body.passages.map((p: { source: string }) => p.source));
      expect([...sources].every((s) => s === 'Email' || s === 'Attachment: amendment.txt')).toBe(true);
      const c = last();
      expect(c.user).toContain('=== Email ===');
      expect(c.user).toContain('=== Attachment: amendment.txt ===');
      expect(c.user).toContain('two times the annual fees');
      expect(c.systemDynamic).toContain('Always use British spelling'); // memory applies to agents too

      // JSON form with base64 attachments.
      const j = await owner.post(`/api/addin/outlook/agents/${agentId}/run`).send({
        email: EMAIL, inputs: { party: 'Customer' }, attachments: [{ name: 'note.md', contentBase64: Buffer.from('# Note\nPlease sign by Friday.').toString('base64') }],
      });
      expect(j.status).toBe(200);
      expect(j.body.attachmentsRead).toEqual(['note.md']);
    });

    it('validates agent runs: required inputs, access, payload', async () => {
      expect((await owner.post(`/api/addin/outlook/agents/${agentId}/run`).send({ email: EMAIL })).status).toBe(400);
      expect((await member.post(`/api/addin/outlook/agents/${agentId}/run`).send({ email: EMAIL, inputs: { party: 'x' } })).status).toBe(404);
      expect((await owner.post(`/api/addin/outlook/agents/${randomUUID()}/run`).send({ email: EMAIL })).status).toBe(404);
      expect((await owner.post(`/api/addin/outlook/agents/${agentId}/run`).field('payload', '{not json')).status).toBe(400);
    });

    it('reviews a draft: placeholders, missing attachment, recipients, sensitive numbers, commitments', async () => {
      const draft = {
        subject: '', from: 'me@firm.example', to: [], cc: [], date: null,
        body: 'Hi [client name], please find attached the amendment. We guarantee the cap. Card 4111 1111 1111 1111.',
      };
      const r = await viewer.post('/api/addin/outlook/review-draft').send({ email: draft, attachmentNames: [] });
      expect(r.status).toBe(200);
      expect(r.body.readyToSend).toBe(false);
      const cats = r.body.issues.map((i: { category: string }) => i.category);
      expect(cats).toEqual(expect.arrayContaining(['recipient', 'clarity', 'placeholder', 'attachment', 'sensitive', 'commitment']));
      for (const i of r.body.issues) if (i.quote) expect(draft.body).toContain(i.quote);
      expect(r.body.issues[0].severity).toBe('high'); // sorted, worst first
      expect(r.body.summary).toContain('(mock)');

      const clean = await owner.post('/api/addin/outlook/review-draft').send({
        email: { ...draft, subject: 'Amendment', to: ['dana@client.example'], body: 'Hi Dana, the amendment is attached for your review.' },
        attachmentNames: ['amendment.docx'], styleId,
      });
      expect(clean.status).toBe(200);
      expect(clean.body.readyToSend).toBe(true);
      expect(clean.body.issues).toEqual([]);
      expect(clean.body.applied.style).toBe(`Crisp ${run}`);
      expect(last().systemDynamic).toContain('British spelling');
      expect((await owner.post('/api/addin/outlook/review-draft').send({ email: draft, projectIds: [randomUUID()] })).status).toBe(404);
    });
  });
});
