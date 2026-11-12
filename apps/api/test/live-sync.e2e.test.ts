/**
 * Phase 5 — Live sync and Teams (agent L) end to end against the compiled API (dist/), Postgres + Redis, and local
 * fake providers (test/fakes): Drive channels and Graph subscriptions (with real validation callbacks to the API,
 * which listens on a local port), live DMS search + import into an Assist thread, the Teams bot (Bot Framework JWT
 * signed by a fake OpenID/JWKS server), and Gmail / Outlook mailboxes (threads, summary, filing, push).
 * Mock LLM only. Worker handlers are called directly. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeGoogle, type FakeGoogle } from './fakes/google.js';
import { startFakeGraph, type FakeGraph } from './fakes/graph.js';
import { startFakeTeams, type FakeTeams } from './fakes/teams.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const aiMod = require('@edura/ai') as typeof import('@edura/ai');
aiMod.setLLMForTesting(new aiMod.MockProvider());
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from dms_watches limit 1`),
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
const TENANT = randomUUID();
const BOT_APP_ID = randomUUID();
const BOT_SECRET = `bot-secret-${run}`;
const PUSH_TOKEN = `push-${run}`;

describe.skipIf(!ok)('Live sync, Teams and mailboxes e2e', () => {
  let app: INestApplication;
  let base: string;
  let owner: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let google: FakeGoogle;
  let graph: FakeGraph;
  let teams: FakeTeams;
  type DmsWorker = typeof import('../../worker/src/handlers/dms');
  type MailWorker = typeof import('../../worker/src/handlers/mail');
  let dmsWorker: DmsWorker;
  let mailWorker: MailWorker;
  const redis = () => (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
  const watches = (syncId: string) => db.getDb().select().from(db.dmsWatches).where(db.eq(db.dmsWatches.syncId, syncId)).orderBy(db.dmsWatches.createdAt);

  beforeAll(async () => {
    google = await startFakeGoogle({ clientId: 'g-client', clientSecret: 'g-secret', email: 'drive.user@example.com' });
    graph = await startFakeGraph({ clientId: 'ms-client', clientSecret: 'ms-secret', tenant: 'contoso', email: 'graph.user@contoso.example' });
    teams = await startFakeTeams({ appId: BOT_APP_ID, secret: BOT_SECRET, tenantId: TENANT });
    Object.assign(process.env, {
      GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret', GOOGLE_OAUTH_AUTH_URL: google.authUrl, GOOGLE_OAUTH_TOKEN_URL: google.tokenUrl,
      GOOGLE_DRIVE_API_BASE: google.driveBase, GMAIL_API_BASE: google.url,
      MS_CLIENT_ID: 'ms-client', MS_CLIENT_SECRET: 'ms-secret', MS_TENANT: 'contoso', MS_LOGIN_BASE: graph.loginBase, MS_GRAPH_BASE: graph.graphBase,
      OAUTH_REDIRECT_BASE: 'http://localhost:3000', WEB_ORIGIN: 'http://localhost:3000',
      TEAMS_OPENID_METADATA_URL: teams.openIdUrl, TEAMS_LOGIN_BASE: teams.loginBase, TEAMS_ALLOW_HTTP_SERVICE_URL: '1',
      DMS_PUSH: 'on', DMS_PUSH_DEBOUNCE_SECONDS: '1',
      GMAIL_PUBSUB_TOPIC: 'projects/edura-test/topics/gmail', GMAIL_PUSH_TOKEN: PUSH_TOKEN,
    });
    aiMod.resetTeamsKeyCache();

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    process.env.API_PUBLIC_URL = base; // webhook URLs the fakes call back
    const http = app.getHttpServer();
    owner = request.agent(http);
    member = request.agent(http);
    dmsWorker = await import('../../worker/src/handlers/dms');
    mailWorker = await import('../../worker/src/handlers/mail');

    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Live ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    expect((await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' })).status).toBe(201);
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await Promise.all([google?.close(), graph?.close(), teams?.close()]);
    await db.closeDb();
    try { redis().disconnect(); } catch { /* never opened */ }
  });

  const oauth = async (agent: ReturnType<typeof request.agent>, path: string) => {
    const start = await agent.post(`/api/${path}/start`);
    expect(start.status).toBe(200);
    const auth = await fetch(start.body.url, { redirect: 'manual' });
    expect(auth.status).toBe(302);
    const cb = new URL(auth.headers.get('location')!);
    const res = await agent.get(`${cb.pathname}${cb.search}`);
    expect(res.status).toBe(302);
    return res.headers.location as string;
  };

  // ───────────────────────── DMS push: Google Drive ─────────────────────────

  describe('dms push: google drive channels', () => {
    let connectionId: string;
    let syncId: string;
    let folderId: string;
    let aId: string;
    let exeId: string;

    it('opens a changes.watch channel after the first run of a scheduled sync', async () => {
      await oauth(owner, 'dms/oauth/google_drive');
      connectionId = (await owner.get('/api/dms/connections')).body.find((c: { provider: string }) => c.provider === 'google_drive').id;
      folderId = google.addFolder('Live', 'root');
      aId = google.addFile('alpha-memo.txt', folderId, 'Alpha indemnity memo');
      exeId = google.addFile('alpha-tool.exe', folderId, 'MZ', 'application/octet-stream');
      const projectId = (await owner.post('/api/projects').send({ name: `Live ${run}` })).body.id;
      const created = await owner.post('/api/dms/syncs').send({ connectionId, projectId, remoteFolderId: folderId, remotePath: '/Live', schedule: 'hourly' });
      expect(created.status).toBe(201);
      syncId = created.body.id;
      await dmsWorker.process({ data: { syncId } } as Parameters<DmsWorker['process']>[0]);
      const ws = await watches(syncId);
      expect(ws).toHaveLength(1);
      expect(ws[0]).toMatchObject({ provider: 'google_drive', status: 'active' });
      const ch = google.channels.get(ws[0]!.externalId)!;
      expect(ch.address).toBe(`${base}/api/dms/notify/google_drive`);
      expect(ws[0]!.secretHash).toBe(aiMod.channelsSha256(ch.token));
      expect(ws[0]!.secretHash).not.toContain(ch.token);
      expect(ws[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(6 * 24 * 3600_000);
      const live = await owner.get('/api/dms/live');
      expect(live.body).toMatchObject({ pushEnabled: true, watches: [{ syncId, provider: 'google_drive', status: 'active', notifications: 0 }] });
      expect(await dmsWorker.maintainDmsWatches(new Date())).toBe(0); // fresh: nothing to renew
    });

    it('verifies the channel token in constant time and only queues a sync', async () => {
      expect(await google.pushChange({ state: 'sync' })).toEqual([200]);
      expect((await watches(syncId))[0]!.metadata).toMatchObject({ notifications: 0 });
      expect(await google.pushChange({ token: 'wrong-token' })).toEqual([403]);
      await redis().del(`edura:dms:push:${syncId}`);
      expect(await google.pushChange()).toEqual([200]);
      expect((await watches(syncId))[0]!.metadata).toMatchObject({ notifications: 1 });
      expect(await redis().get(`edura:dms:push:${syncId}`)).toBe('1'); // debounce marker of the queued sync
      const unknown = await fetch(`${base}/api/dms/notify/google_drive`, { method: 'POST', headers: { 'X-Goog-Channel-ID': randomUUID(), 'X-Goog-Channel-Token': 'x', 'X-Goog-Resource-State': 'change' } });
      expect(unknown.status).toBe(403);
    });

    it('renews before expiry by opening a new channel and stopping the old one', async () => {
      const [old] = await watches(syncId);
      const r = await aiMod.ensureDmsWatch(syncId, { now: new Date(Date.now() + 6.5 * 24 * 3600_000) });
      expect(r.outcome).toBe('renewed');
      const ws = await watches(syncId);
      expect(ws.find((w) => w.id === old!.id)!.status).toBe('stopped');
      expect(ws.filter((w) => w.status === 'active')).toHaveLength(1);
      expect(google.stopped).toContain(old!.externalId);
      expect(google.channels.size).toBe(1);
    });

    it('searches Drive live and imports chosen files into an Assist thread', async () => {
      const res = await owner.get(`/api/dms/connections/${connectionId}/search`).query({ q: 'alpha' });
      expect(res.status).toBe(200);
      const memo = res.body.find((r: { id: string }) => r.id === aId);
      expect(memo).toMatchObject({ name: 'alpha-memo.txt', importable: true, webUrl: `https://drive.example.com/${aId}` });
      expect(res.body.find((r: { id: string }) => r.id === exeId)).toMatchObject({ importable: false });
      expect((await member.get(`/api/dms/connections/${connectionId}/search`).query({ q: 'alpha' })).status).toBe(404);
      const thread = (await owner.post('/api/threads').send({ title: 'DMS import' })).body;
      const imp = await owner.post('/api/dms/import').send({ connectionId, threadId: thread.id, ids: [aId, exeId] });
      expect(imp.status).toBe(201);
      expect(imp.body.files).toHaveLength(1);
      expect(imp.body.skipped).toEqual([expect.objectContaining({ id: exeId, reason: expect.stringMatching(/Unsupported/) })]);
      const [f] = await db.getDb().select().from(db.files).where(db.eq(db.files.id, imp.body.files[0].id));
      expect(f).toMatchObject({ threadId: thread.id, projectId: null, name: 'alpha-memo.txt', metadata: { dmsImport: { provider: 'google_drive', remoteId: aId } } });
      // Only the connecting user's token is ever used: another member cannot import through this connection.
      const otherThread = (await member.post('/api/threads').send({ title: 'Mine' })).body;
      expect((await member.post('/api/dms/import').send({ connectionId, threadId: otherThread.id, ids: [aId] })).status).toBe(404);
      expect((await member.post('/api/dms/import').send({ connectionId, threadId: thread.id, ids: [aId] })).status).toBe(404);
    });

    it('stops the channel when the sync is deleted', async () => {
      expect((await owner.delete(`/api/dms/syncs/${syncId}`)).status).toBe(204);
      expect(google.channels.size).toBe(0);
    });
  });

  // ───────────────────────── DMS push: Microsoft Graph ─────────────────────────

  describe('dms push: graph subscriptions', () => {
    let connectionId: string;
    let syncId: string;
    let subId: string;

    it('answers validation requests within the time limit as text/plain', async () => {
      const t0 = Date.now();
      const r = await fetch(`${base}/api/dms/notify/sharepoint?validationToken=${encodeURIComponent('Validation: Testing <123>')}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' } });
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/^text\/plain/);
      expect(await r.text()).toBe('Validation: Testing <123>');
      expect(Date.now() - t0).toBeLessThan(10_000);
    });

    it('creates a drive-root subscription that Graph validates against the API', async () => {
      await oauth(owner, 'dms/oauth/sharepoint');
      connectionId = (await owner.get('/api/dms/connections')).body.find((c: { provider: string }) => c.provider === 'sharepoint').id;
      const matters = graph.addFolder('Deals', graph.rootId);
      graph.addFile('one-pager.txt', matters, 'One pager about the Initech deal');
      const projectId = (await owner.post('/api/projects').send({ name: `Graph live ${run}` })).body.id;
      syncId = (await owner.post('/api/dms/syncs').send({ connectionId, projectId, remoteFolderId: `${graph.driveId}|${matters}`, remotePath: '/OneDrive/Deals', schedule: 'daily' })).body.id;
      const before = graph.validations;
      await dmsWorker.process({ data: { syncId } } as Parameters<DmsWorker['process']>[0]);
      expect(graph.validations).toBe(before + 1);
      const [w] = await watches(syncId);
      expect(w).toMatchObject({ provider: 'sharepoint', status: 'active', resourceId: `/drives/${graph.driveId}/root` });
      subId = w!.externalId;
      const sub = graph.subscriptions.get(subId)!;
      expect(sub).toMatchObject({ resource: `/drives/${graph.driveId}/root`, changeType: 'updated', notificationUrl: `${base}/api/dms/notify/sharepoint` });
      expect(Date.parse(sub.expirationDateTime) - Date.now()).toBeLessThanOrEqual(42_300 * 60_000);
      expect(w!.secretHash).toBe(aiMod.channelsSha256(sub.clientState));
    });

    it('accepts notifications with the right clientState only', async () => {
      await redis().del(`edura:dms:push:${syncId}`);
      expect(await graph.notify(subId)).toBe(202);
      expect((await watches(syncId))[0]!.metadata).toMatchObject({ notifications: 1 });
      expect(await graph.notify(subId, { clientState: 'forged' })).toBe(403);
      const bad = await fetch(`${base}/api/dms/notify/sharepoint`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"nope":1}' });
      expect(bad.status).toBe(400);
    });

    it('renews on reauthorizationRequired and recreates after subscriptionRemoved', async () => {
      expect(await graph.notify(subId, { lifecycleEvent: 'reauthorizationRequired' })).toBe(202);
      expect((await watches(syncId))[0]!.metadata).toMatchObject({ reauthorize: true, lastLifecycleEvent: 'reauthorizationRequired' });
      expect((await aiMod.ensureDmsWatch(syncId)).outcome).toBe('renewed');
      expect(graph.subscriptions.get(subId)!.renewals).toBe(1);
      expect(await graph.notify(subId, { lifecycleEvent: 'subscriptionRemoved' })).toBe(202);
      expect((await watches(syncId))[0]!.status).toBe('expired');
      expect((await aiMod.ensureDmsWatch(syncId)).outcome).toBe('created');
      const active = (await watches(syncId)).filter((w) => w.status === 'active');
      expect(active).toHaveLength(1);
      expect(active[0]!.externalId).not.toBe(subId);
      subId = active[0]!.externalId;
    });

    it('searches SharePoint / OneDrive live through the search API', async () => {
      const res = await owner.get(`/api/dms/connections/${connectionId}/search`).query({ q: 'initech' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual([expect.objectContaining({ name: 'one-pager.txt', importable: true, id: expect.stringContaining(`${graph.driveId}|`) })]);
      const thread = (await owner.post('/api/threads').send({ title: 'Graph import' })).body;
      const imp = await owner.post('/api/dms/import').send({ connectionId, threadId: thread.id, ids: [res.body[0].id] });
      expect(imp.body.files).toEqual([expect.objectContaining({ name: 'one-pager.txt' })]);
    });

    it('deletes the subscription when the connection is removed', async () => {
      expect((await owner.delete(`/api/dms/connections/${connectionId}`)).status).toBe(204);
      expect(graph.deletedSubscriptions).toContain(subId);
    });
  });

  // ───────────────────────── Teams ─────────────────────────

  describe('teams bot', () => {
    const send = (activity: Record<string, unknown>, token: string | null = teams.sign()) => {
      let r = request(app.getHttpServer()).post('/api/teams/messages').set('Content-Type', 'application/json');
      if (token) r = r.set('Authorization', `Bearer ${token}`);
      return r.send(activity);
    };
    const pending = async () => (await redis().zrange(`edura:teams:pending:bull-test`, 0, -1)).length;

    it('checks the bot credentials, stores the secret encrypted and never returns it', async () => {
      expect((await owner.get('/api/teams/installation')).body).toMatchObject({ configured: false, messagingEndpoint: `${base}/api/teams/messages` });
      const bad = await owner.put('/api/teams/installation').send({ tenantId: TENANT, botAppId: BOT_APP_ID, botSecret: 'not-the-secret', actingUserId: ownerId });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('invalid_client');
      const res = await owner.put('/api/teams/installation').send({ tenantId: TENANT, botAppId: BOT_APP_ID, botSecret: BOT_SECRET, actingUserId: ownerId });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ configured: true, tenantId: TENANT, botAppId: BOT_APP_ID, actingUser: { id: ownerId }, enabled: true });
      expect(JSON.stringify(res.body)).not.toContain(BOT_SECRET);
      const [row] = await db.getDb().select().from(db.teamsInstallations).where(db.eq(db.teamsInstallations.workspaceId, workspaceId));
      expect(row!.botSecretEnc).not.toContain(BOT_SECRET);
      expect(await aiMod.decryptChannelSecret(workspaceId, row!.botSecretEnc)).toBe(BOT_SECRET);
      expect((await member.get('/api/teams/installation')).status).toBe(403);
    });

    it('generates the Teams app package', async () => {
      const res = await owner.get('/api/teams/manifest').buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      const body = res.body as Buffer;
      expect(body.subarray(0, 2).toString('latin1')).toBe('PK');
      expect(body.includes(Buffer.from('manifest.json'))).toBe(true);
      expect((await member.get('/api/teams/manifest')).status).toBe(403);
    });

    it('rejects missing, forged, expired, wrong-audience and wrong-serviceUrl tokens', async () => {
      const act = teams.activity({ text: 'hello', conversationId: '19:x@thread.tacv2;messageid=1', tenantId: TENANT });
      expect((await send(act, null)).status).toBe(401);
      expect((await send(act, teams.sign({ aud: randomUUID() }))).status).toBe(401);
      expect((await send(act, teams.sign({ exp: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(401);
      expect((await send(act, teams.sign({ serviceurl: 'https://elsewhere.example.com/' }))).status).toBe(401);
      expect((await send(act, teams.sign({ iss: 'https://login.microsoftonline.com/x/v2.0' }))).status).toBe(401);
      expect((await send(act, `${teams.sign().slice(0, -6)}AAAAAA`)).status).toBe(401);
      expect((await send(teams.activity({ text: 'hi', conversationId: 'c', tenantId: randomUUID() }))).status).toBe(403);
      expect(await pending()).toBe(0);
    });

    it('answers a channel mention in the thread as the acting user, once per activity id', async () => {
      const conv = `19:legal@thread.tacv2;messageid=${run}1`;
      const act = teams.activity({ id: `${run}-q1`, text: 'What is a force majeure clause?', conversationId: conv, tenantId: TENANT });
      expect((await send(act)).status).toBe(200);
      expect((await send(act)).status).toBe(200); // Bot Framework retry: ignored
      expect(await pending()).toBe(1);
      expect(await aiMod.drainTeamsEvents(Date.now() + 60_000)).toBe(1);
      expect(await pending()).toBe(0);
      const posts = teams.posts.filter((p) => p.conversationId === conv);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ replyToId: `${run}-q1`, textFormat: 'markdown' });
      expect(posts[0]!.text).toContain('(mock)');
      const threadId = /\/t\/([0-9a-f-]{36})\)/.exec(posts[0]!.text)![1]!;
      const [t] = await db.getDb().select().from(db.threads).where(db.eq(db.threads.id, threadId));
      expect(t).toMatchObject({ workspaceId, ownerId });
      // A follow-up in the same channel thread continues the same Edura thread.
      expect((await send(teams.activity({ text: 'And in New York?', conversationId: conv, tenantId: TENANT }))).status).toBe(200);
      await aiMod.drainTeamsEvents(Date.now() + 60_000);
      const again = teams.posts.filter((p) => p.conversationId === conv);
      expect(again).toHaveLength(2);
      expect(again[1]!.text).toContain(`/t/${threadId}`);
    });

    it('ignores channel messages without a mention and answers personal chats', async () => {
      expect((await send(teams.activity({ text: 'chit chat', conversationId: '19:x@thread.tacv2;messageid=9', tenantId: TENANT, mention: false }))).status).toBe(200);
      expect(await pending()).toBe(0);
      const dm = `a:1personal${run}`;
      expect((await send(teams.activity({ text: 'Summarise the NDA rules', conversationId: dm, conversationType: 'personal', tenantId: TENANT }))).status).toBe(200);
      expect(await aiMod.drainTeamsEvents(Date.now() + 60_000)).toBe(1);
      expect(teams.posts.find((p) => p.conversationId === dm)!.text).toContain('Open in Edura');
    });

    it('creates an intake request from "request: …" and acknowledges it', async () => {
      const conv = `19:legal@thread.tacv2;messageid=${run}2`;
      expect((await send(teams.activity({ text: 'request: Please review the Initech reseller agreement', conversationId: conv, tenantId: TENANT, fromName: 'Rita Requester' }))).status).toBe(200);
      const [req] = await db.getDb().select().from(db.intakeRequests)
        .where(db.and(db.eq(db.intakeRequests.workspaceId, workspaceId), db.sql`${db.intakeRequests.metadata}->'teams'->>'conversationId' = ${conv}`));
      expect(req).toMatchObject({ title: 'Please review the Initech reseller agreement', requesterName: 'Rita Requester', channel: 'api' });
      await aiMod.drainTeamsEvents(Date.now() + 60_000);
      expect(teams.posts.at(-1)!.text).toContain(`logged as **${req!.reference}**`);
      // A follow-up mention in that channel thread is a requester reply on the request.
      expect((await send(teams.activity({ text: 'It renews on 1 March.', conversationId: conv, tenantId: TENANT }))).status).toBe(200);
      const msgs = await db.getDb().select().from(db.intakeMessages).where(db.eq(db.intakeMessages.requestId, req!.id));
      expect(msgs.find((m) => m.fromRequester)!.body).toBe('It renews on 1 March.');
      await aiMod.drainTeamsEvents(Date.now() + 60_000);
      expect(teams.posts.at(-1)!.text).toContain(`Added to **${req!.reference}**`);
    });
  });

  // ───────────────────────── Mailboxes ─────────────────────────

  describe('mailboxes: gmail', () => {
    let connectionId: string;
    let threadId: string;
    let projectId: string;

    it('connects with OAuth (state bound to the user, PKCE) and keeps tokens encrypted', async () => {
      const providers = await owner.get('/api/mail/providers');
      expect(providers.body).toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'gmail', configured: true, pushAvailable: true, scopes: ['https://www.googleapis.com/auth/gmail.readonly'] })]));
      expect(await oauth(owner, 'mail/oauth/gmail')).toBe('http://localhost:3000/settings?tab=mailboxes&mail=connected');
      const list = await owner.get('/api/mail/connections');
      expect(list.body).toEqual([expect.objectContaining({ provider: 'gmail', accountEmail: 'drive.user@example.com', status: 'active', push: expect.objectContaining({ enabled: false }) })]);
      connectionId = list.body[0].id;
      const [row] = await db.getDb().select().from(db.mailboxConnections).where(db.eq(db.mailboxConnections.id, connectionId));
      expect(row!.tokensEnc).not.toContain('ya29.');
      expect((await member.get('/api/mail/connections')).body).toEqual([]);
      expect((await member.get(`/api/mail/connections/${connectionId}/threads`)).status).toBe(404);
    });

    it('lists, searches and opens threads', async () => {
      const first = google.gmail.addMessage({ from: 'Ana <ana@client.example>', to: 'drive.user@example.com', subject: 'Lease renewal Unit 4', body: 'Can we renew on the same terms?', attachments: [{ filename: 'lease-terms.txt', mimeType: 'text/plain', content: 'Rent 1000' }, { filename: 'run.exe', mimeType: 'application/octet-stream', content: 'MZ' }] });
      google.gmail.addMessage({ threadId: first.threadId, from: 'drive.user@example.com', to: 'ana@client.example', subject: 'Re: Lease renewal Unit 4', body: 'Yes, with a 3% uplift.' });
      google.gmail.addMessage({ from: 'news@vendor.example', to: 'drive.user@example.com', subject: 'Newsletter', body: 'Unrelated' });
      threadId = first.threadId;
      const all = await owner.get(`/api/mail/connections/${connectionId}/threads`);
      expect(all.status).toBe(200);
      expect(all.body.threads.map((t: { subject: string }) => t.subject)).toEqual(['Newsletter', 'Lease renewal Unit 4']);
      expect(all.body.threads[1]).toMatchObject({ id: threadId, messageCount: 2, hasAttachments: true, filed: false });
      const found = await owner.get(`/api/mail/connections/${connectionId}/threads`).query({ q: 'lease' });
      expect(found.body.threads).toHaveLength(1);
      const t = await owner.get(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(threadId)}`);
      expect(t.status).toBe(200);
      expect(t.body.messages).toHaveLength(2);
      expect(t.body.messages[0]).toMatchObject({ from: 'Ana <ana@client.example>', body: 'Can we renew on the same terms?', attachments: [expect.objectContaining({ name: 'lease-terms.txt' }), expect.objectContaining({ name: 'run.exe' })] });
    });

    it('summarises a thread with the add-in summariser (mock model)', async () => {
      const res = await owner.post(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(threadId)}/summary`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ summary: expect.any(String), keyPoints: expect.any(Array), actionItems: expect.any(Array), needsJudgment: expect.any(Boolean) });
    });

    it('files the thread as .eml plus attachments into a matter\'s Vault project', async () => {
      const matter = await owner.post('/api/matters').send({ name: `Lease ${run}`, createProject: true });
      expect(matter.status).toBe(201);
      projectId = matter.body.projectId ?? matter.body.project?.id;
      expect(projectId).toBeTruthy();
      expect((await member.post(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(threadId)}/file`).send({ matterId: matter.body.id })).status).toBe(404);
      expect((await owner.post(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(threadId)}/file`).send({})).status).toBe(400);
      const res = await owner.post(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(threadId)}/file`).send({ matterId: matter.body.id });
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ status: 'queued', matter: { id: matter.body.id }, project: { id: projectId }, subject: 'Lease renewal Unit 4' });
      await mailWorker.process({ data: { action: 'file', connectionId, filingId: res.body.id } } as Parameters<MailWorker['process']>[0]);
      const filing = await owner.get(`/api/mail/filings/${res.body.id}`);
      expect(filing.body).toMatchObject({ status: 'filed', fileIds: [expect.any(String), expect.any(String)] });
      const fs = await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId));
      expect(fs.map((f) => f.name).sort()).toEqual(['Lease renewal Unit 4.eml', 'lease-terms.txt']);
      const eml = fs.find((f) => f.name.endsWith('.eml'))!;
      expect(eml).toMatchObject({ uploadedBy: ownerId, mimeType: 'message/rfc822', metadata: { mail: { provider: 'gmail', threadId, kind: 'email' } } });
      const [row] = await db.getDb().select().from(db.mailFilings).where(db.eq(db.mailFilings.id, res.body.id));
      expect((row!.metadata as { skipped: unknown[] }).skipped).toEqual([expect.objectContaining({ name: 'run.exe' })]);
      expect(await aiMod.fileMailThread(res.body.id)).toBe('skipped'); // never filed twice
      const list = await owner.get(`/api/mail/connections/${connectionId}/threads`);
      expect(list.body.threads.find((t: { id: string }) => t.id === threadId).filed).toBe(true);
    });

    it('turns on push (users.watch), verifies the Pub/Sub token and counts new mail', async () => {
      const on = await owner.put(`/api/mail/connections/${connectionId}/push`).send({ enabled: true });
      expect(on.status).toBe(200);
      expect(on.body.push).toMatchObject({ enabled: true, expiresAt: expect.any(String) });
      expect(google.gmail.watches).toEqual([{ topicName: 'projects/edura-test/topics/gmail' }]);
      const data = Buffer.from(JSON.stringify({ emailAddress: 'drive.user@example.com', historyId: google.gmail.historyId + 1 })).toString('base64');
      const push = (token: string) => request(app.getHttpServer()).post(`/api/mail/notify/gmail?token=${encodeURIComponent(token)}`).send({ message: { data, messageId: '1' }, subscription: 'projects/x/subscriptions/y' });
      expect((await push('wrong')).status).toBe(403);
      google.gmail.addMessage({ from: 'new@client.example', to: 'drive.user@example.com', subject: 'New matter', body: 'Hello' });
      await redis().del(`edura:mail:push:${connectionId}`);
      expect((await push(PUSH_TOKEN)).status).toBe(204);
      await mailWorker.process({ data: { action: 'sync', connectionId } } as Parameters<MailWorker['process']>[0]);
      expect((await owner.get('/api/mail/connections')).body[0].push.newMessages).toBe(1);
      await owner.get(`/api/mail/connections/${connectionId}/threads`); // opening the inbox clears the counter
      expect((await owner.get('/api/mail/connections')).body[0].push.newMessages).toBe(0);
      const off = await owner.put(`/api/mail/connections/${connectionId}/push`).send({ enabled: false });
      expect(off.body.push.enabled).toBe(false);
      expect(google.gmail.stops).toBe(1);
    });
  });

  describe('mailboxes: outlook', () => {
    let connectionId: string;
    let conversationId: string;

    it('connects, lists conversations and files one into a Vault project', async () => {
      expect(await oauth(owner, 'mail/oauth/outlook')).toContain('mail=connected');
      connectionId = (await owner.get('/api/mail/connections')).body.find((c: { provider: string }) => c.provider === 'outlook').id;
      const m1 = graph.addMail({ from: 'cfo@initech.example', to: 'graph.user@contoso.example', subject: 'Initech SOW', body: 'Draft SOW attached', attachments: [{ name: 'sow.txt', contentType: 'text/plain', content: 'Scope of work' }] });
      graph.addMail({ conversationId: m1.conversationId, from: 'graph.user@contoso.example', to: 'cfo@initech.example', subject: 'RE: Initech SOW', body: 'Thanks, reviewing.' });
      conversationId = m1.conversationId;
      const list = await owner.get(`/api/mail/connections/${connectionId}/threads`);
      expect(list.body.threads).toEqual([expect.objectContaining({ id: conversationId, subject: 'Initech SOW', messageCount: 2, hasAttachments: true })]);
      const t = await owner.get(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(conversationId)}`);
      expect(t.body.messages.map((m: { body: string }) => m.body)).toEqual(['Draft SOW attached', 'Thanks, reviewing.']);
      const projectId = (await owner.post('/api/projects').send({ name: `Mail ${run}` })).body.id;
      const res = await owner.post(`/api/mail/connections/${connectionId}/threads/${encodeURIComponent(conversationId)}/file`).send({ projectId });
      expect(res.status).toBe(202);
      expect(await aiMod.fileMailThread(res.body.id)).toBe('filed');
      const names = (await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId))).map((f) => f.name).sort();
      expect(names).toEqual(['Initech SOW.eml', 'sow.txt']);
    });

    it('subscribes to new inbox mail (validated by Graph) and checks clientState', async () => {
      const on = await owner.put(`/api/mail/connections/${connectionId}/push`).send({ enabled: true });
      expect(on.status).toBe(200);
      const [row] = await db.getDb().select().from(db.mailboxConnections).where(db.eq(db.mailboxConnections.id, connectionId));
      const subId = (row!.watch as { subscriptionId: string }).subscriptionId;
      const sub = graph.subscriptions.get(subId)!;
      expect(sub).toMatchObject({ resource: "/me/mailFolders('inbox')/messages", changeType: 'created', notificationUrl: `${base}/api/mail/notify/outlook` });
      expect(Date.parse(sub.expirationDateTime) - Date.now()).toBeLessThanOrEqual(10_080 * 60_000);
      expect(await graph.notify(subId, { clientState: 'forged' })).toBe(403);
      graph.addMail({ from: 'x@y.example', to: 'graph.user@contoso.example', subject: 'Ping', body: 'New' });
      await redis().del(`edura:mail:push:${connectionId}`);
      expect(await graph.notify(subId)).toBe(202);
      await aiMod.syncMailbox(connectionId);
      expect((await owner.get('/api/mail/connections')).body.find((c: { id: string }) => c.id === connectionId).push.newMessages).toBeGreaterThanOrEqual(1);
      expect((await owner.delete(`/api/mail/connections/${connectionId}`)).status).toBe(204);
      expect(graph.deletedSubscriptions).toContain(subId);
    });
  });
});
