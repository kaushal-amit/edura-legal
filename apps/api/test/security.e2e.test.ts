/**
 * Enterprise hardening (agent S) end to end against the compiled API (dist/), Postgres + Redis, and local fakes
 * (test/fakes/kms.ts: Vault Transit and AWS KMS; test/fakes/siem.ts: webhook, Splunk HEC, Datadog, Sentinel).
 * Mock LLM only. The security hooks are registered for this file and removed in afterAll.
 * Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeKms, startFakeVault, type FakeKms, type FakeVault } from './fakes/kms.js';
import { startFakeSiem, type FakeSiem } from './fakes/siem.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const aiMod = require('@edura/ai') as typeof import('@edura/ai');
const retrieval = require('@edura/retrieval') as typeof import('@edura/retrieval');
db.loadEnv();

/** Records what the model received, answering like the MockProvider. */
class Recording {
  readonly name = 'mock' as const;
  seen: import('@edura/ai').ChatRequest[] = [];
  private inner = new aiMod.MockProvider();
  async chat(req: import('@edura/ai').ChatRequest) { this.seen.push(req); return this.inner.chat(req); }
}
const llm = new Recording();
aiMod.setLLMForTesting(llm);

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from workspace_keys limit 1`),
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

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!ok)('Security e2e', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let owner2: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let workspace2Id: string;
  let ownerId: string;
  let memberId: string;
  let projectId: string;
  let fileId: string;
  let vault: FakeVault;
  let kms: FakeKms;
  let siem: FakeSiem;
  let euDir: string;

  const audits = (action: string, ws = workspaceId) => db.getDb().select().from(db.auditEvents)
    .where(db.and(db.eq(db.auditEvents.workspaceId, ws), db.eq(db.auditEvents.action, action as never))).orderBy(db.auditEvents.createdAt);
  const call = (text: string, feature = 'assist', userId: string | null = null) => aiMod.callLLM({
    task: 'assist', tier: 'fast', model: 'm', system: 's', messages: [{ role: 'user', content: text }], mock: { reply: '(mock) ok' },
  }, { workspaceId, userId, feature });

  beforeAll(async () => {
    vault = await startFakeVault();
    kms = await startFakeKms();
    siem = await startFakeSiem();
    euDir = mkdtempSync(join(tmpdir(), `edura-eu-${run}-`));
    Object.assign(process.env, { SENTINEL_LOGIN_BASE: siem.url, STORAGE_DIR_EU: euDir, ANTHROPIC_BASE_URL_EU: 'https://eu.anthropic.example' });
    aiMod.registerSecurityHooks();

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http);
    member = request.agent(http);
    owner2 = request.agent(http);
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Security ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    memberId = (await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' })).body.user.id;
    const s2 = await signupVerified(owner2, { email: email('owner2'), password: PASSWORD, name: 'Uma Owner', workspaceName: `Security EU ${run}` });
    workspace2Id = s2.body.workspace.id;
    projectId = (await owner.post('/api/projects').send({ name: `Keys ${run}` })).body.id;
    fileId = (await retrieval.saveUpload({ workspaceId, userId: ownerId, projectId, name: 'secret.txt', mimeType: 'text/plain', buffer: Buffer.from('Privileged memo') })).id;
  });

  afterAll(async () => {
    aiMod.unregisterSecurityHooks();
    aiMod.setLLMForTesting(null);
    const d = db.getDb();
    for (const ws of [workspaceId, workspace2Id].filter(Boolean)) {
      const fs = await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, ws));
      for (const f of fs) await retrieval.deleteFile(f.id).catch(() => undefined);
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, ws));
      await d.delete(db.usageEvents).where(db.eq(db.usageEvents.workspaceId, ws));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, ws));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await Promise.all([vault?.close(), kms?.close(), siem?.close()]);
    if (euDir) rmSync(euDir, { recursive: true, force: true });
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('is admin only', async () => {
    for (const path of ['/api/security/overview', '/api/security/keys', '/api/security/dlp', '/api/security/siem', '/api/security/limits', '/api/security/region']) {
      expect((await member.get(path)).status).toBe(403);
    }
    expect((await member.put('/api/security/dlp').send({ mode: 'off', detectors: [] })).status).toBe(403);
    const o = await owner.get('/api/security/overview');
    expect(o.status).toBe(200);
    expect(o.body.status.map((s: { id: string }) => s.id)).toEqual(['sso', 'scim', 'ip', 'keys', 'region', 'dlp', 'siem', 'limits']);
    expect(o.body.daily).toHaveLength(30);
  });

  // ───────────────────────── DLP ─────────────────────────

  describe('DLP', () => {
    it('validates the policy and previews redaction', async () => {
      expect((await owner.put('/api/security/dlp').send({ mode: 'redact', detectors: ['email'], customPatterns: [{ name: 'bad', pattern: '(' }] })).status).toBe(400);
      const t = await owner.post('/api/security/dlp/test').send({
        text: 'Mail jane@client.example re MAT-123456',
        policy: { mode: 'redact', detectors: ['email'], customPatterns: [{ name: 'matter', pattern: 'MAT-\\d{6}' }] },
      });
      expect(t.status).toBe(200);
      expect(t.body).toMatchObject({ outcome: 'redact', output: 'Mail [EMAIL_1] re [MATTER_1]', counts: { email: 1, 'custom:matter': 1 } });
    });

    it('redact mode: the model sees stable tokens; the audit holds counts only', async () => {
      const put = await owner.put('/api/security/dlp').send({ mode: 'redact', detectors: ['email', 'card', 'iban'], allowList: ['@firm.example'] });
      expect(put.status).toBe(200);
      expect(put.body).toMatchObject({ mode: 'redact', scope: { prompts: true, sources: false } });
      llm.seen = [];
      await call('Email jane@client.example and JANE@client.example, cc ops@firm.example. Card 4111 1111 1111 1111.\n<source cite="c:1" title="Memo">\nContact pat@client.example\n</source>', 'assist', ownerId);
      const seen = llm.seen[0]!.messages[0]!.content as string;
      expect(seen).toContain('Email [EMAIL_1] and [EMAIL_1], cc ops@firm.example. Card [CARD_1].');
      expect(seen).toContain('Contact pat@client.example'); // source passages are kept by default (exact-quote citations)
      const hits = await audits('security.dlp_hit');
      expect(hits).toHaveLength(1);
      expect(hits[0]!.metadata).toMatchObject({ mode: 'redact', outcome: 'redacted', counts: { email: 2, card: 1 }, feature: 'assist' });
      expect(JSON.stringify(hits[0]!.metadata)).not.toMatch(/jane|4111/i);
    });

    it('block mode refuses the call with 422 over HTTP', async () => {
      expect((await owner.put('/api/security/dlp').send({ mode: 'block', detectors: ['card', 'us_ssn'] })).status).toBe(200);
      const res = await owner.post('/api/assist/improve').send({ content: 'Draft a letter quoting SSN 123-45-6789' });
      expect(res.status).toBe(422);
      expect(res.body.message).toMatch(/data-loss policy.*1 × us social security numbers/i);
      expect(res.body.message).not.toContain('123-45-6789');
      const ok2 = await owner.post('/api/assist/improve').send({ content: 'Draft a polite letter' });
      expect(ok2.status).toBe(200);

      // In Assist the refusal arrives on the stream, and the blocked prompt is kept in the thread only redacted.
      const thread = await owner.post('/api/threads').send({ title: 'DLP block' });
      expect(thread.status).toBe(201);
      const sent = await owner.post(`/api/threads/${thread.body.id}/messages`).send({ content: 'Please file SSN 123-45-6789 today', mode: 'answer' });
      expect(sent.text).toMatch(/"type":"error","message":"Blocked by your workspace's data-loss policy/);
      const detail = await owner.get(`/api/threads/${thread.body.id}`);
      const [userMsg, reply] = detail.body.messages as { role: string; content: string }[];
      expect(userMsg).toMatchObject({ role: 'user' });
      expect(userMsg!.content).not.toContain('123-45-6789');
      expect(userMsg!.content).toContain('[SSN_1]');
      expect(reply!.content).toMatch(/data-loss policy/);
      expect((await owner.put('/api/security/dlp').send({ mode: 'off', detectors: [] })).status).toBe(200);
    });
  });

  // ───────────────────────── usage limits ─────────────────────────

  describe('usage limits', () => {
    it('blocks with 429, the limit and the reset time; warns without blocking; scopes to user and feature', async () => {
      expect((await owner.post('/api/security/limits').send({ scope: 'user', subject: randomUUID(), maxTokens: 10 })).status).toBe(400);
      expect((await owner.post('/api/security/limits').send({ scope: 'workspace' })).status).toBe(400);
      await db.getDb().insert(db.usageEvents).values([
        { workspaceId, userId: memberId, feature: 'grid', model: 'm', tier: 'fast', inputTokens: 900, outputTokens: 300 },
        { workspaceId, userId: ownerId, feature: 'assist', model: 'm', tier: 'deep', inputTokens: 100, outputTokens: 100 },
      ]);
      const feat = await owner.post('/api/security/limits').send({ scope: 'feature', subject: 'grid', period: 'day', maxTokens: 1000, action: 'block' });
      expect(feat.status).toBe(201);
      expect(feat.body).toMatchObject({ exceeded: true, usage: { tokens: 1200 } });
      await expect(call('hi', 'grid')).rejects.toMatchObject({ status: 429 });
      await call('hi', 'assist'); // other features unaffected

      const warn = await owner.post('/api/security/limits').send({ scope: 'user', subject: ownerId, period: 'month', maxCostUsd: 0.001, action: 'warn' });
      expect(warn.status).toBe(201);
      expect(warn.body.subjectLabel).toBe('Olive Owner');
      await call('hi', 'assist', ownerId); // warn: allowed
      const ws = await owner.post('/api/security/limits').send({ scope: 'workspace', period: 'month', maxTokens: 1400, action: 'block' });
      expect(ws.status).toBe(201);
      const res = await owner.post('/api/assist/improve').send({ content: 'Tighten this' });
      expect(res.status).toBe(429);
      expect(res.body.message).toMatch(/Monthly AI usage limit of 1,400 tokens for this workspace reached.*resets at \d{4}-\d{2}-01T00:00:00\.000Z/);
      const err = await call('hi', 'assist').catch((e) => e);
      expect(err).toBeInstanceOf(aiMod.UsageLimitError);
      expect(err.resetAt).toMatch(/-01T00:00:00\.000Z$/);

      const hits = await audits('security.limit_hit');
      expect(hits.map((h) => (h.metadata as { scope: string }).scope).sort()).toEqual(['feature', 'user', 'workspace']);
      const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'security.limit')));
      expect(notes.length).toBe(3);
      expect(notes.every((n) => n.userId === ownerId)).toBe(true);

      const list = await owner.get('/api/security/limits');
      expect(list.body.limits).toHaveLength(3);
      expect(list.body.features).toContain('grid');
      expect(list.body.members.map((m: { name: string }) => m.name)).toContain('Mo Member');
      // Disable the workspace limit again so the rest of the suite can call the model.
      expect((await owner.patch(`/api/security/limits/${ws.body.id}`).send({ enabled: false })).status).toBe(200);
      expect((await owner.delete(`/api/security/limits/${feat.body.id}`)).status).toBe(204);
      await call('hi', 'grid');
    });
  });

  // ───────────────────────── customer-managed keys ─────────────────────────

  describe('customer-managed keys', () => {
    const vaultCfg = () => ({ provider: 'vault_transit', address: vault.url, token: vault.token, keyName: 'edura-ws' });

    it('tests the connection without saving', async () => {
      vault.createKey('edura-ws');
      const bad = await owner.post('/api/security/keys/test').send({ ...vaultCfg(), token: 'wrong' });
      expect(bad.body).toMatchObject({ ok: false });
      expect(bad.body.error).toMatch(/403/);
      const good = await owner.post('/api/security/keys/test').send(vaultCfg());
      expect(good.body).toMatchObject({ ok: true, error: null });
      expect((await owner.get('/api/security/keys')).body).toMatchObject({ provider: 'local', status: 'active' });
      expect((await owner.post('/api/security/keys/test').send({ ...vaultCfg(), address: 'http://vault.example:8200' })).status).toBe(400);
    });

    it('enables Vault Transit: re-wraps the data key, destroys the master-wrapped copy, files stay readable', async () => {
      const res = await owner.put('/api/security/keys').send(vaultCfg());
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ provider: 'vault_transit', keyRef: 'edura-ws', status: 'active', details: { key: 'edura-ws' } });
      expect(JSON.stringify(res.body)).not.toContain(vault.token);
      const [ws] = await db.getDb().select().from(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
      expect(aiMod.isCmkSentinel(ws!.wrappedDataKey)).toBe(true);
      const [row] = await db.getDb().select().from(db.workspaceKeys).where(db.eq(db.workspaceKeys.workspaceId, workspaceId));
      expect(row!.wrappedByCustomerKey).toMatch(/^vault:v1:/);
      expect(row!.configEnc).not.toContain(vault.token);
      const dl = await owner.get(`/api/files/${fileId}/content`);
      expect(dl.status).toBe(200);
      expect(dl.text).toBe('Privileged memo');
      // Without the resolver the workspace fails closed: no silent fallback to the master key.
      retrieval.setDataKeyResolver(null);
      await expect(retrieval.readFileContent(fileId)).rejects.toThrow();
      aiMod.registerSecurityHooks();
      expect((await audits('security.key_configure'))[0]!.metadata).toMatchObject({ op: 'enable', provider: 'vault_transit' });
    });

    it('rotates by re-wrapping (no file re-encryption)', async () => {
      const [before] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, fileId));
      vault.rotate('edura-ws');
      const res = await owner.post('/api/security/keys/rotate').send({});
      expect(res.status).toBe(200);
      expect(res.body.rotatedAt).toBeTruthy();
      const [row] = await db.getDb().select().from(db.workspaceKeys).where(db.eq(db.workspaceKeys.workspaceId, workspaceId));
      expect(row!.wrappedByCustomerKey).toMatch(/^vault:v2:/);
      expect(vault.calls.some((c) => c.op === 'rewrap')).toBe(true);
      const [after] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, fileId));
      expect(after!.storageKey).toBe(before!.storageKey);
      retrieval.invalidateWorkspaceDataKey(workspaceId);
      expect((await retrieval.readFileContent(fileId)).buffer.toString()).toBe('Privileged memo');
    });

    it('revocation turns the status red and makes reads fail with a clear 423', async () => {
      vault.revokeToken();
      retrieval.invalidateWorkspaceDataKey(workspaceId); // the 5-minute cache, expired
      const dl = await owner.get(`/api/files/${fileId}/content`);
      expect(dl.status).toBe(423);
      expect(dl.body.message).toMatch(/customer-managed key .*revoked or disabled/);
      const st = await owner.get('/api/security/keys');
      expect(st.body).toMatchObject({ status: 'revoked' });
      expect(st.body.error).toMatch(/403/);
      const revokes = await audits('security.key_revoke');
      expect(revokes[0]!.metadata).toMatchObject({ detected: true, provider: 'vault_transit' });
      const o = await owner.get('/api/security/overview');
      expect(o.body.status.find((s: { id: string }) => s.id === 'keys')).toMatchObject({ tone: 'error' });
      // Restoring access recovers after a check.
      vault.restoreToken();
      expect((await owner.post('/api/security/keys/check')).body).toMatchObject({ status: 'active', error: null });
      expect((await owner.get(`/api/files/${fileId}/content`)).status).toBe(200);
    });

    it('moves to AWS KMS (SigV4); a disabled KMS key is detected as revoked; disable returns to the platform key', async () => {
      const arn = kms.createKey('kms-key-1');
      const cfg = { provider: 'aws_kms', region: kms.region, keyId: arn, accessKeyId: kms.accessKeyId, secretAccessKey: kms.secretAccessKey, endpoint: kms.url };
      expect((await owner.put('/api/security/keys').send({ ...cfg, secretAccessKey: 'wrong' })).status).toBe(400);
      const res = await owner.put('/api/security/keys').send(cfg);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ provider: 'aws_kms', keyRef: arn, status: 'active' });
      expect(JSON.stringify(res.body)).not.toContain(kms.secretAccessKey);
      retrieval.invalidateWorkspaceDataKey(workspaceId);
      expect((await owner.get(`/api/files/${fileId}/content`)).text).toBe('Privileged memo');

      kms.disableKey('kms-key-1');
      expect((await owner.post('/api/security/keys/check')).body).toMatchObject({ status: 'revoked' });
      retrieval.invalidateWorkspaceDataKey(workspaceId);
      expect((await owner.get(`/api/files/${fileId}/content`)).status).toBe(423);
      expect((await owner.delete('/api/security/keys')).status).toBe(423); // cannot leave without the key
      kms.enableKey('kms-key-1');
      expect((await owner.post('/api/security/keys/check')).body).toMatchObject({ status: 'active' });

      const off = await owner.delete('/api/security/keys');
      expect(off.status).toBe(200);
      expect(off.body.provider).toBe('local');
      const [ws] = await db.getDb().select().from(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
      expect(db.unwrapDataKey(ws!.wrappedDataKey)).toHaveLength(32);
      retrieval.invalidateWorkspaceDataKey(workspaceId);
      expect((await owner.get(`/api/files/${fileId}/content`)).text).toBe('Privileged memo');
    });
  });

  // ───────────────────────── region ─────────────────────────

  describe('region', () => {
    it('only changes while the workspace is empty, and routes storage and the model endpoint by region', async () => {
      const r = await owner.put('/api/security/region').send({ region: 'eu' });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/no files/);
      const g = await owner2.get('/api/security/region');
      expect(g.body).toMatchObject({ region: 'us', canChange: true, fileCount: 0 });
      expect(g.body.options.find((o: { region: string }) => o.region === 'eu')).toMatchObject({ storageRegional: true, modelEndpoint: 'https://eu.anthropic.example', modelRegional: true });
      const up = await owner2.put('/api/security/region').send({ region: 'eu' });
      expect(up.status).toBe(200);
      expect(up.body.current).toMatchObject({ region: 'eu', storageRegional: true, storageLocation: euDir });
      expect(aiMod.modelEndpointForRegion('eu')).toBe('https://eu.anthropic.example');
      const f = await retrieval.saveUpload({ workspaceId: workspace2Id, userId: (await db.getDb().select().from(db.users).where(db.eq(db.users.email, email('owner2'))))[0]!.id, name: 'eu.txt', mimeType: 'text/plain', buffer: Buffer.from('EU data') });
      expect(existsSync(join(euDir, ...f.storageKey.split('/')))).toBe(true);
      expect((await retrieval.readFileContent(f.id)).buffer.toString()).toBe('EU data');
      expect((await owner2.get('/api/security/region')).body).toMatchObject({ canChange: false, fileCount: 1 });
      expect((await audits('security.region_update', workspace2Id))[0]!.metadata).toMatchObject({ from: 'us', to: 'eu' });
    });
  });

  // ───────────────────────── SIEM ─────────────────────────

  describe('SIEM export', () => {
    const ids: Record<string, string> = {};

    it('creates destinations without ever returning secrets', async () => {
      // Two events in the past (inside the 1-day backfill window), so shipping needs no waiting.
      const past = new Date(Date.now() - 60 * 60_000);
      await db.getDb().insert(db.auditEvents).values([
        { workspaceId, userId: ownerId, action: 'project.share', resourceType: 'project', resourceId: projectId, metadata: { n: 1 }, createdAt: past },
        { workspaceId, userId: ownerId, action: 'addin.pair', metadata: { n: 2 }, createdAt: new Date(past.getTime() + 1000) },
      ]);
      const mk = async (body: Record<string, unknown>) => {
        const r = await owner.post('/api/security/siem').send({ backfillDays: 1, ...body });
        expect(r.status).toBe(201);
        expect(JSON.stringify(r.body)).not.toContain(String(body.secret));
        return r.body.id as string;
      };
      expect((await owner.post('/api/security/siem').send({ kind: 'sentinel', name: 'S', endpoint: siem.url, secret: 'x' })).status).toBe(400);
      expect((await owner.post('/api/security/siem').send({ kind: 'webhook', name: 'W', endpoint: 'http://siem.example/hook', secret: 'x' })).status).toBe(400);
      ids.webhook = await mk({ kind: 'webhook', name: 'Webhook', endpoint: `${siem.url}/webhook`, secret: siem.webhookSecret });
      ids.splunk = await mk({ kind: 'splunk_hec', name: 'Splunk', endpoint: siem.url, secret: siem.hecToken, options: { sourcetype: 'edura:test' } });
      ids.datadog = await mk({ kind: 'datadog', name: 'Datadog', endpoint: siem.url, secret: siem.ddApiKey, options: { tags: 'env:test' } });
      ids.sentinel = await mk({
        kind: 'sentinel', name: 'Sentinel', endpoint: siem.url, secret: siem.sentinel.clientSecret,
        options: { tenantId: siem.sentinel.tenantId, clientId: siem.sentinel.clientId, dcrImmutableId: siem.sentinel.dcr, streamName: siem.sentinel.stream },
      });
      const list = await owner.get('/api/security/siem');
      expect(list.body).toHaveLength(4);
      expect(list.body.every((d: { pending: number }) => d.pending >= 2)).toBe(true);
    });

    it('"Send test event" reaches every destination', async () => {
      for (const id of Object.values(ids)) {
        const r = await owner.post(`/api/security/siem/${id}/test`);
        expect(r.body).toMatchObject({ ok: true, error: null });
      }
      expect(siem.received.webhook.at(-1)).toMatchObject({ action: 'security.siem_test', source: 'edura-legal' });
      expect(siem.received.splunk_hec.at(-1)).toMatchObject({ sourcetype: 'edura:test', event: { action: 'security.siem_test' } });
      expect(siem.received.datadog.at(-1)).toMatchObject({ ddsource: 'edura-legal', action: 'security.siem_test' });
      expect(siem.received.sentinel.at(-1)).toMatchObject({ Action: 'security.siem_test' });
      expect((await audits('security.siem_test')).length).toBe(4);
    });

    it('ships in order with a cursor, then nothing twice (worker handler)', async () => {
      await new Promise((r) => setTimeout(r, 3500)); // let recent audit rows settle past the shipping window
      const worker = await import('../../worker/src/handlers/siem');
      // A dev worker running against the same database also ships due destinations once a minute, so some events
      // may already have arrived before this call. Check what the receiver got in total, whoever sent it: real audit
      // events (not the synthetic test events) arrive in order, starting with the two oldest, and none twice.
      const auditIds = new Set((await db.getDb().select({ id: db.auditEvents.id }).from(db.auditEvents)
        .where(db.eq(db.auditEvents.workspaceId, workspaceId))).map((r) => r.id));
      for (const k of ['webhook', 'datadog', 'sentinel'] as const) {
        const before = siem.received[k].length;
        const r = await worker.shipDestination(ids[k]!);
        expect(r).toMatchObject({ ok: true });
        expect(r!.shipped).toBe(siem.received[k].length - before);
        const real = siem.received[k].filter((e) => auditIds.has((e.id ?? e.EventId) as string));
        const actions = real.map((e) => (e.action ?? e.Action) as string);
        expect(actions.slice(0, 2)).toEqual(['project.share', 'addin.pair']);
        const seen = real.map((e) => (e.id ?? e.EventId) as string);
        expect(new Set(seen).size).toBe(seen.length);
        const again = await worker.shipDestination(ids[k]!);
        expect(again).toMatchObject({ ok: true, shipped: 0 });
      }
      const [d] = await db.getDb().select().from(db.siemDestinations).where(db.eq(db.siemDestinations.id, ids.webhook!));
      expect(d!.status).toBe('ok');
      expect((d!.cursor as { createdAt: string }).createdAt).toMatch(/\.\d{3,6}/);
    });

    it('records failures with backoff and recovers', async () => {
      siem.failNext('splunk_hec', 1, 503);
      const fail = await aiMod.shipSiemDestination(ids.splunk!);
      expect(fail).toMatchObject({ ok: false, shipped: 0 });
      let [d] = await db.getDb().select().from(db.siemDestinations).where(db.eq(db.siemDestinations.id, ids.splunk!));
      expect(d).toMatchObject({ status: 'error' });
      expect(d!.lastError).toMatch(/HTTP 503/);
      expect(d!.metadata).toMatchObject({ failures: 1 });
      expect(await aiMod.shipSiemDestination(ids.splunk!)).toMatchObject({ skipped: 'backoff' });
      const listed = (await owner.get('/api/security/siem')).body.find((x: { id: string }) => x.id === ids.splunk);
      expect(listed).toMatchObject({ status: 'error', failures: 1 });
      expect(listed.nextAttemptAt).toBeTruthy();
      const ok2 = await aiMod.shipSiemDestination(ids.splunk!, { force: true });
      expect(ok2.ok).toBe(true);
      expect(ok2.shipped).toBeGreaterThanOrEqual(2);
      [d] = await db.getDb().select().from(db.siemDestinations).where(db.eq(db.siemDestinations.id, ids.splunk!));
      expect(d).toMatchObject({ status: 'ok', lastError: null });
      // A wrong token is an error, not a crash.
      expect((await owner.patch(`/api/security/siem/${ids.datadog}`).send({ secret: 'wrong-key' })).status).toBe(200);
      expect((await owner.post(`/api/security/siem/${ids.datadog}/test`)).body).toMatchObject({ ok: false, status: 403 });
      expect((await owner.delete(`/api/security/siem/${ids.datadog}`)).status).toBe(204);
    });
  });

  it('shows the last 30 days of security events on the dashboard', async () => {
    const o = await owner.get('/api/security/overview');
    expect(o.body.counts.dlp).toBeGreaterThanOrEqual(2);
    expect(o.body.counts.limit).toBe(3);
    expect(o.body.counts.key).toBeGreaterThanOrEqual(4);
    expect(o.body.counts.share).toBeGreaterThanOrEqual(1);
    expect(o.body.counts.addin).toBeGreaterThanOrEqual(1);
    expect(o.body.status.find((s: { id: string }) => s.id === 'siem')).toMatchObject({ value: '3 destinations' });
    const ev = await owner.get('/api/security/events?category=dlp');
    expect(ev.body.every((e: { action: string }) => e.action === 'security.dlp_hit')).toBe(true);
  });
});
