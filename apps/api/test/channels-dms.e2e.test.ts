/**
 * Channels (inbound/outbound email, Slack) and DMS sync (Google Drive, Microsoft Graph) end to end against the
 * compiled API (dist/), Postgres + Redis, and local fake provider servers (test/fakes). Mock LLM only.
 * Worker handlers are called directly so each step is deterministic. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appMentionEvent, slackHeaders, startFakeSlack, type FakeSlack } from './fakes/slack.js';
import { startFakeGoogle, type FakeGoogle } from './fakes/google.js';
import { startFakeGraph, type FakeGraph } from './fakes/graph.js';
import { basicAuth, postmarkInbound, startFakePostmark, type FakePostmark } from './fakes/postmark.js';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const aiMod = require('@edura/ai') as typeof import('@edura/ai');
aiMod.setLLMForTesting(new aiMod.MockProvider());
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from channel_inboxes limit 1`),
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
const BOT_TOKEN = `xoxb-${run}-fake-token`;
const SIGNING_SECRET = `fakesigningsecret${run}`;
const TEAM_ID = `T${run.toUpperCase()}`;

describe.skipIf(!ok)('Channels and DMS e2e', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let admin2: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let ownerId: string;
  let admin2Id: string;
  let memberId: string;
  let slack: FakeSlack;
  let google: FakeGoogle;
  let graph: FakeGraph;
  let postmark: FakePostmark;
  type ChannelsWorker = typeof import('../../worker/src/handlers/channels');
  type DmsWorker = typeof import('../../worker/src/handlers/dms');
  let channelsWorker: ChannelsWorker;
  let dmsWorker: DmsWorker;

  const deliverAll = async () => {
    const rows = await db.getDb().select({ id: db.outboundMessages.id }).from(db.outboundMessages)
      .where(db.and(db.eq(db.outboundMessages.workspaceId, workspaceId), db.eq(db.outboundMessages.status, 'queued')));
    for (const r of rows) await aiMod.deliverChannelsMessage(r.id);
  };
  const outbound = () => db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.workspaceId, workspaceId)).orderBy(db.outboundMessages.createdAt);

  beforeAll(async () => {
    const redis = (require('@edura/queue') as typeof import('@edura/queue')).redisConnection();
    for (const k of await redis.keys('edura:intake:*')) await redis.del(k);

    slack = await startFakeSlack({ botToken: BOT_TOKEN, teamId: TEAM_ID, users: { UALICE: { name: 'Alice Slack', email: 'alice@client.example.com' } } });
    google = await startFakeGoogle({ clientId: 'g-client', clientSecret: 'g-secret', email: 'drive.user@example.com' });
    graph = await startFakeGraph({ clientId: 'ms-client', clientSecret: 'ms-secret', tenant: 'contoso', email: 'graph.user@contoso.example' });
    postmark = await startFakePostmark('pm-server-token');
    Object.assign(process.env, {
      SLACK_API_BASE: slack.apiBase,
      GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret', GOOGLE_OAUTH_AUTH_URL: google.authUrl, GOOGLE_OAUTH_TOKEN_URL: google.tokenUrl,
      GOOGLE_DRIVE_API_BASE: google.driveBase,
      MS_CLIENT_ID: 'ms-client', MS_CLIENT_SECRET: 'ms-secret', MS_TENANT: 'contoso', MS_LOGIN_BASE: graph.loginBase, MS_GRAPH_BASE: graph.graphBase,
      OAUTH_REDIRECT_BASE: 'http://localhost:3000', WEB_ORIGIN: 'http://localhost:3000',
      EMAIL_TRANSPORT: 'log', EMAIL_FROM: 'Edura Legal <legal@edura-e2e.test>',
    });

    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    owner = request.agent(http);
    admin2 = request.agent(http);
    member = request.agent(http);
    channelsWorker = await import('../../worker/src/handlers/channels');
    dmsWorker = await import('../../worker/src/handlers/dms');

    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `Channels ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
    ownerId = s.body.user.id;
    expect((await owner.post('/api/admin/invitations').send({ email: email('admin2'), role: 'admin' })).status).toBe(201);
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    admin2Id = (await signupVerified(admin2, { email: email('admin2'), password: PASSWORD, name: 'Ada Admin', workspaceName: 'x' })).body.user.id;
    memberId = (await signupVerified(member, { email: email('member'), password: PASSWORD, name: 'Mo Member', workspaceName: 'x' })).body.user.id;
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
    await Promise.all([slack?.close(), google?.close(), graph?.close(), postmark?.close()]);
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  // ───────────────────────── email ─────────────────────────

  describe('email', () => {
    let token: string;
    let secret: string;
    let requestId: string;
    let reference: string;
    let ackMessageId: string;
    let firstMessageId: string;
    const hook = () => `/api/channels/email/${token}`;

    it('lets only admins create an inbox and returns the webhook secret once', async () => {
      expect((await member.post('/api/channels/inboxes').send({ target: 'intake' })).status).toBe(403);
      const res = await owner.post('/api/channels/inboxes').send({ target: 'intake', address: 'legal-intake@inbound.example.com' });
      expect(res.status).toBe(201);
      token = res.body.inbox.token;
      secret = res.body.secret;
      expect(token).toMatch(/^[a-f0-9]{32}$/);
      expect(res.body.webhookUrlWithAuth).toContain(`/api/channels/email/${token}`);
      const list = await owner.get('/api/channels/inboxes');
      expect(list.body).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(secret);
      const [row] = await db.getDb().select().from(db.channelInboxes).where(db.eq(db.channelInboxes.token, token));
      expect(row!.secretHash).not.toBe(secret);
      const status = await owner.get('/api/channels/status');
      expect(status.body).toMatchObject({ emailTransport: 'log', emailTransportConfigured: true });
    });

    it('rejects unknown tokens and wrong secrets with the same 403', async () => {
      const { body } = postmarkInbound({ from: 'pat@client.example.com', subject: 'Hi', text: 'Hello' });
      expect((await request(app.getHttpServer()).post(hook()).send(body)).status).toBe(403);
      expect((await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth('wrong')).send(body)).status).toBe(403);
      const unknown = await request(app.getHttpServer()).post(`/api/channels/email/${'0'.repeat(32)}`).set('Authorization', basicAuth(secret)).send(body);
      expect(unknown.status).toBe(403);
    });

    it('creates an intake request from a new email, saving supported attachments', async () => {
      const m = postmarkInbound({
        from: 'pat@client.example.com', fromName: 'Pat Client', subject: 'Supplier NDA for review',
        text: 'Please review the attached NDA before Friday.',
        attachments: [{ name: 'nda.txt', content: 'Mutual NDA. Term: 2 years.' }, { name: 'tool.exe', content: 'MZ' }],
      });
      firstMessageId = m.messageId;
      const res = await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth(secret)).send(m.body);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, status: 'created' });
      expect(res.body.reference).toMatch(/^REQ-\d{4}$/);
      reference = res.body.reference;
      const [row] = await db.getDb().select().from(db.intakeRequests)
        .where(db.and(db.eq(db.intakeRequests.workspaceId, workspaceId), db.eq(db.intakeRequests.reference, reference)));
      requestId = row!.id;
      expect(row).toMatchObject({ channel: 'email', requesterEmail: 'pat@client.example.com', requesterName: 'Pat Client', title: 'Supplier NDA for review' });
      expect(row!.metadata).toMatchObject({ skippedAttachments: ['tool.exe'] });
      const atts = await db.getDb().select().from(db.files).where(db.and(db.eq(db.files.workspaceId, workspaceId), db.sql`${db.files.metadata}->>'intakeRequestId' = ${requestId}`));
      expect(atts.map((f) => f.name)).toEqual(['nda.txt']);
    });

    it('sends an acknowledgement through the log transport with a stable Message-ID and the reference', async () => {
      const [ack] = (await outbound()).filter((o) => (o.metadata as { intakeRequestId?: string }).intakeRequestId === requestId);
      expect(ack).toMatchObject({ channel: 'email', to: 'pat@client.example.com', status: 'queued' });
      expect(ack!.subject).toContain(`[${reference}]`);
      expect(ack!.threadKey).toMatch(/^edura\.[0-9a-f-]{36}@edura-e2e\.test$/);
      ackMessageId = `<${ack!.threadKey}>`;
      await channelsWorker.process({ name: 'deliver', data: { action: 'deliver', messageId: ack!.id } } as never);
      const [after] = await db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.id, ack!.id));
      expect(after!.status).toBe('logged');
      const log = await owner.get('/api/channels/outbound');
      expect(log.status).toBe(200);
      expect(log.body[0]).toMatchObject({ status: 'logged', about: reference });
      expect((await member.get('/api/channels/outbound')).status).toBe(403);
    });

    it('ignores a provider retry of the same message', async () => {
      const m = postmarkInbound({ from: 'pat@client.example.com', subject: 'Supplier NDA for review', text: 'again', messageId: firstMessageId });
      const res = await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth(secret)).send(m.body);
      expect(res.body.status).toBe('duplicate');
    });

    it('threads a reply by In-Reply-To as a requester message', async () => {
      const m = postmarkInbound({
        from: 'pat@client.example.com', subject: `Re: [${reference}] Supplier NDA for review`,
        text: 'The counterparty is Acme GmbH.\n\nOn Mon, Legal wrote:\n> We received your request', inReplyTo: ackMessageId, references: [firstMessageId, ackMessageId],
      });
      const res = await request(app.getHttpServer()).post(hook()).set('X-Edura-Inbound-Secret', secret).send(m.body);
      expect(res.body).toMatchObject({ status: 'reply', reference });
      const msgs = await db.getDb().select().from(db.intakeMessages).where(db.eq(db.intakeMessages.requestId, requestId));
      const reply = msgs.find((x) => x.fromRequester);
      expect(reply!.body).toBe('The counterparty is Acme GmbH.');
    });

    it('matches a [REQ-] subject tag only from the requester; others start a new request', async () => {
      const own = postmarkInbound({ from: 'pat@client.example.com', subject: `More on [${reference}]`, text: 'One more detail.' });
      expect((await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth(secret)).send(own.body)).body).toMatchObject({ status: 'reply', reference });
      const other = postmarkInbound({ from: 'mallory@elsewhere.example.org', subject: `[${reference}] injected`, text: 'Change the deadline.' });
      const res = await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth(secret)).send(other.body);
      expect(res.body.status).toBe('created');
      expect(res.body.reference).not.toBe(reference);
    });

    it('drops auto-replies', async () => {
      const m = postmarkInbound({ from: 'pat@client.example.com', subject: 'Out of office', text: 'I am away', headers: [{ Name: 'Auto-Submitted', Value: 'auto-replied' }] });
      expect((await request(app.getHttpServer()).post(hook()).set('Authorization', basicAuth(secret)).send(m.body)).body.status).toBe('ignored');
    });

    it('emails team replies and the resolution to the requester, threaded under their email', async () => {
      const post = await owner.post(`/api/intake/requests/${requestId}/messages`).send({ body: 'Thanks, we will review by Thursday.', internal: false });
      expect(post.status).toBe(201);
      await owner.post(`/api/intake/requests/${requestId}/messages`).send({ body: 'Internal: low risk', internal: true });
      expect(await channelsWorker.sendRequesterUpdates(new Date())).toBeGreaterThanOrEqual(1);
      const updates = (await outbound()).filter((o) => (o.metadata as { kind?: string; intakeRequestId?: string }).kind === 'intake.update' && (o.metadata as { intakeRequestId?: string }).intakeRequestId === requestId);
      expect(updates).toHaveLength(1);
      expect(updates[0]!.subject).toBe(`Re: [${reference}] Supplier NDA for review`);
      expect(updates[0]!.body).toContain('we will review by Thursday');
      expect(updates[0]!.body).not.toContain('low risk');
      expect((updates[0]!.metadata as { inReplyTo?: string }).inReplyTo).toMatch(/^<.+>$/);
      expect(await channelsWorker.sendRequesterUpdates(new Date())).toBe(0); // sent once

      expect((await owner.post(`/api/intake/requests/${requestId}/resolve`).send({ resolution: 'Approved with two edits.' })).status).toBe(200);
      await channelsWorker.sendRequesterUpdates(new Date());
      const resolved = (await outbound()).find((o) => (o.metadata as { kind?: string }).kind === 'intake.resolved');
      expect(resolved!.subject).toBe(`Resolved: [${reference}] Supplier NDA for review`);
      await deliverAll();
      expect((await outbound()).filter((o) => o.channel === 'email').every((o) => o.status === 'logged')).toBe(true);
    });

    it('delivers through the Postmark driver when configured', async () => {
      process.env.POSTMARK_API_BASE = postmark.url;
      const t = aiMod.channelsPostmarkTransport({ serverToken: 'pm-server-token' });
      const q = await aiMod.queueChannelsEmail({ workspaceId, to: 'pat@client.example.com', subject: 'Test', body: 'Hello', replyTo: null, enqueue: false, metadata: {} });
      expect(await aiMod.deliverChannelsMessage(q.id, t)).toBe('sent');
      expect(postmark.sent.at(-1)).toMatchObject({ To: 'pat@client.example.com', Subject: 'Test' });
      expect((postmark.sent.at(-1)!.Headers as Array<{ Name: string; Value: string }>).find((h) => h.Name === 'Message-ID')!.Value).toBe(q.messageId);
      const bad = await aiMod.queueChannelsEmail({ workspaceId, to: 'x@example.com', subject: 'Bad', body: 'x', replyTo: null, enqueue: false, metadata: {} });
      expect(await aiMod.deliverChannelsMessage(bad.id, aiMod.channelsPostmarkTransport({ serverToken: 'wrong' }))).toBe('skipped'); // retried later
      const [row] = await db.getDb().select().from(db.outboundMessages).where(db.eq(db.outboundMessages.id, bad.id));
      expect(row).toMatchObject({ status: 'queued' });
      expect(row!.error).toContain('Postmark rejected');
      await db.getDb().delete(db.outboundMessages).where(db.eq(db.outboundMessages.id, bad.id));
    });

    it('emails task notifications from a matters inbox and turns replies into task comments', async () => {
      const ib = await owner.post('/api/channels/inboxes').send({ target: 'matters' });
      expect(ib.status).toBe(201);
      const mToken = ib.body.inbox.token;
      const mSecret = ib.body.secret;
      const matter = await owner.post('/api/matters').send({ name: `Matter ${run}` });
      expect(matter.status).toBe(201);
      const task = await owner.post(`/api/matters/${matter.body.id}/tasks`).send({ title: 'Draft the board minutes', assigneeType: 'user', assigneeUserId: admin2Id });
      expect(task.status).toBe(201);
      expect(await channelsWorker.sendTaskEmails(new Date())).toBe(1);
      expect(await channelsWorker.sendTaskEmails(new Date())).toBe(0);
      const mail = (await outbound()).find((o) => (o.metadata as { taskId?: string }).taskId === task.body.id)!;
      expect(mail.to).toBe(email('admin2'));
      // A reply from someone else is not accepted as the assignee's comment.
      const spoof = postmarkInbound({ from: 'mallory@elsewhere.example.org', subject: `Re: ${mail.subject}`, text: 'Done!', inReplyTo: `<${mail.threadKey}>` });
      expect((await request(app.getHttpServer()).post(`/api/channels/email/${mToken}`).set('Authorization', basicAuth(mSecret)).send(spoof.body)).body.status).toBe('unmatched');
      const reply = postmarkInbound({ from: email('admin2'), subject: `Re: ${mail.subject}`, text: 'First draft is in the folder.\n\n> New task: Draft the board minutes', inReplyTo: `<${mail.threadKey}>` });
      const res = await request(app.getHttpServer()).post(`/api/channels/email/${mToken}`).set('Authorization', basicAuth(mSecret)).send(reply.body);
      expect(res.body).toMatchObject({ status: 'comment' });
      const comments = await owner.get(`/api/comments?resourceType=task&resourceId=${task.body.id}`);
      expect(comments.body.map((c: { body: string; author: { id: string } }) => [c.body, c.author.id])).toContainEqual(['First draft is in the folder.', admin2Id]);
    });
  });

  // ───────────────────────── Slack ─────────────────────────

  describe('slack', () => {
    const events = () => request(app.getHttpServer()).post('/api/slack/events');
    const send = (raw: string, ts?: number) => {
      let r = events();
      for (const [k, v] of Object.entries(slackHeaders(SIGNING_SECRET, raw, ts))) r = r.set(k, v);
      return r.send(raw);
    };

    it('shows a "not configured" state, then stores the tokens encrypted and never returns them', async () => {
      const empty = await owner.get('/api/slack/installation');
      expect(empty.body).toMatchObject({ configured: false });
      expect((await owner.put('/api/slack/installation').send({ actingUserId: null })).status).toBe(400);
      const bad = await owner.put('/api/slack/installation').send({ botToken: 'xoxb-wrong-token-123', signingSecret: SIGNING_SECRET, actingUserId: ownerId });
      expect(bad.status).toBe(400);
      expect(bad.body.message).toContain('invalid_auth');
      const project = await owner.post('/api/projects').send({ name: `Private ${run}` });
      const denied = await owner.put('/api/slack/installation').send({ botToken: BOT_TOKEN, signingSecret: SIGNING_SECRET, actingUserId: memberId, defaultProjectIds: [project.body.id] });
      expect(denied.status).toBe(400); // the acting user cannot read that project
      const res = await owner.put('/api/slack/installation').send({ botToken: BOT_TOKEN, signingSecret: SIGNING_SECRET, actingUserId: ownerId, defaultProjectIds: [] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ configured: true, teamId: TEAM_ID, actingUser: { id: ownerId }, enabled: true });
      expect(JSON.stringify(res.body)).not.toContain(BOT_TOKEN);
      expect(JSON.stringify(res.body)).not.toContain(SIGNING_SECRET);
      const [row] = await db.getDb().select().from(db.slackInstallations).where(db.eq(db.slackInstallations.workspaceId, workspaceId));
      expect(row!.botTokenEnc).not.toContain(BOT_TOKEN);
      expect(await aiMod.decryptChannelSecret(workspaceId, row!.botTokenEnc)).toBe(BOT_TOKEN);
      expect((await member.get('/api/slack/installation')).status).toBe(403);
    });

    it('verifies signatures (bad, stale) and answers url_verification', async () => {
      const raw = JSON.stringify({ token: 'x', challenge: `chal-${run}`, type: 'url_verification' });
      expect((await events().set('Content-Type', 'application/json').send(raw)).status).toBe(401);
      const forged = await events().set({ ...slackHeaders('not-the-secret-0000', raw) }).send(raw);
      expect(forged.status).toBe(401);
      expect((await send(raw, Math.floor(Date.now() / 1000) - 600)).status).toBe(401);
      const okRes = await send(raw);
      expect(okRes.status).toBe(200);
      expect(okRes.body).toEqual({ challenge: `chal-${run}` });
    });

    it('answers an app_mention in the thread as the acting user, once per event id', async () => {
      const eventId = `Ev${run}Q`;
      const raw = appMentionEvent({ teamId: TEAM_ID, eventId, text: 'What is a force majeure clause?', ts: '1700000001.000100' });
      expect((await send(raw)).status).toBe(200);
      expect((await send(raw)).status).toBe(200); // Slack retry: ignored
      expect(await channelsWorker.handleSlackEvent(eventId)).toBe('done');
      expect(await channelsWorker.handleSlackEvent(eventId)).toBe('missing');
      const posts = slack.posts.filter((p) => p.thread_ts === '1700000001.000100');
      expect(posts).toHaveLength(1);
      expect(posts[0]!.text).toContain('(mock)');
      expect(posts[0]!.text).toMatch(/<http:\/\/localhost:3000\/t\/[0-9a-f-]{36}\|Open in Edura>/);
      const threadId = /\/t\/([0-9a-f-]{36})\|/.exec(posts[0]!.text)![1]!;
      const [t] = await db.getDb().select().from(db.threads).where(db.eq(db.threads.id, threadId));
      expect(t).toMatchObject({ workspaceId, ownerId });
      expect(t!.title).toBeTruthy();
      const sent = (await outbound()).filter((o) => o.channel === 'slack');
      expect(sent.at(-1)).toMatchObject({ status: 'sent', to: 'C0LEGAL', threadKey: '1700000001.000100' });
    });

    it('creates an intake request from "request: …", acknowledges it, and posts team replies in the thread', async () => {
      const eventId = `Ev${run}R`;
      const raw = appMentionEvent({ teamId: TEAM_ID, eventId, text: 'request: Please review the reseller agreement with Initech', ts: '1700000002.000100' });
      expect((await send(raw)).status).toBe(200);
      const [req] = await db.getDb().select().from(db.intakeRequests)
        .where(db.and(db.eq(db.intakeRequests.workspaceId, workspaceId), db.sql`${db.intakeRequests.metadata}->'slack'->>'threadTs' = '1700000002.000100'`));
      expect(req).toMatchObject({ channel: 'api', title: 'Please review the reseller agreement with Initech' });
      await channelsWorker.handleSlackEvent(eventId);
      const [after] = await db.getDb().select().from(db.intakeRequests).where(db.eq(db.intakeRequests.id, req!.id));
      expect(after).toMatchObject({ requesterName: 'Alice Slack', requesterEmail: 'alice@client.example.com' });
      expect(slack.posts.at(-1)!.text).toContain(`logged as *${req!.reference}*`);

      // A follow-up mention in the same Slack thread is a requester reply on the request.
      const follow = appMentionEvent({ teamId: TEAM_ID, eventId: `Ev${run}F`, text: 'It renews on 1 March.', ts: '1700000002.000900', threadTs: '1700000002.000100' });
      expect((await send(follow)).status).toBe(200);
      const msgs = await db.getDb().select().from(db.intakeMessages).where(db.eq(db.intakeMessages.requestId, req!.id));
      expect(msgs.find((m) => m.fromRequester)!.body).toBe('It renews on 1 March.');

      await owner.post(`/api/intake/requests/${req!.id}/messages`).send({ body: 'Looking at it today.', internal: false });
      await channelsWorker.sendRequesterUpdates(new Date());
      expect(slack.posts.at(-1)).toMatchObject({ thread_ts: '1700000002.000100', channel: 'C0LEGAL' });
      expect(slack.posts.at(-1)!.text).toContain('Looking at it today.');
    });
  });

  // ───────────────────────── DMS ─────────────────────────

  const connect = async (agent: ReturnType<typeof request.agent>, provider: 'google_drive' | 'sharepoint') => {
    const start = await agent.post(`/api/dms/oauth/${provider}/start`);
    expect(start.status).toBe(200);
    const auth = await fetch(start.body.url, { redirect: 'manual' });
    expect(auth.status).toBe(302);
    const cb = new URL(auth.headers.get('location')!);
    expect(cb.pathname).toBe(`/api/dms/oauth/${provider}/callback`);
    const res = await agent.get(`${cb.pathname}${cb.search}`);
    expect(res.status).toBe(302);
    return { res, callback: `${cb.pathname}${cb.search}` };
  };

  describe('dms: google drive', () => {
    let connectionId: string;
    let projectId: string;
    let syncId: string;
    let clientsId: string;
    let aId: string;
    let bId: string;

    it('lists providers with their configuration state', async () => {
      const res = await owner.get('/api/dms/providers');
      expect(res.body).toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'google_drive', configured: true, scopes: ['https://www.googleapis.com/auth/drive.readonly'] })]));
    });

    it('connects with OAuth (signed state + PKCE), stores tokens encrypted, and rejects a replayed callback', async () => {
      const { res, callback } = await connect(owner, 'google_drive');
      expect(res.headers.location).toBe('http://localhost:3000/settings?tab=integrations&dms=connected');
      const list = await owner.get('/api/dms/connections');
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).toMatchObject({ provider: 'google_drive', accountEmail: 'drive.user@example.com', status: 'active', mine: true });
      expect(JSON.stringify(list.body)).not.toMatch(/ya29\.|tokens/);
      connectionId = list.body[0].id;
      const [row] = await db.getDb().select().from(db.dmsConnections).where(db.eq(db.dmsConnections.id, connectionId));
      expect(row!.tokensEnc).not.toContain('ya29.');
      const replay = await owner.get(callback);
      expect(replay.headers.location).toContain('dms_error=');
      // Another user cannot complete a flow started by the owner.
      const start = await owner.post('/api/dms/oauth/google_drive/start');
      const auth = await fetch(start.body.url, { redirect: 'manual' });
      const cb = new URL(auth.headers.get('location')!);
      expect((await member.get(`${cb.pathname}${cb.search}`)).headers.location).toContain('dms_error=');
      expect((await member.get('/api/dms/connections')).body).toEqual([]);
    });

    it('browses folders with the connecting user\'s token only', async () => {
      clientsId = google.addFolder('Clients', 'root');
      const sub = google.addFolder('Sub', clientsId);
      aId = google.addFile('a.txt', clientsId, 'Alpha v1');
      bId = google.addFile('b.txt', sub, 'Bravo v1');
      google.addFile('Memo', clientsId, 'fake docx bytes', 'application/vnd.google-apps.document');
      google.addFile('setup.exe', clientsId, 'MZ', 'application/octet-stream');
      const res = await owner.get(`/api/dms/connections/${connectionId}/folders`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([expect.objectContaining({ id: clientsId, name: 'Clients', path: '/Clients' })]);
      expect((await member.get(`/api/dms/connections/${connectionId}/folders`)).status).toBe(404);
      expect((await admin2.get(`/api/dms/connections/${connectionId}/folders`)).status).toBe(403);
    });

    it('syncs a folder into a Vault project: download, Docs export, skip unsupported, keep source link and path', async () => {
      projectId = (await owner.post('/api/projects').send({ name: `DMS ${run}` })).body.id;
      const created = await owner.post('/api/dms/syncs').send({ connectionId, projectId, remoteFolderId: clientsId, remotePath: '/Clients', schedule: 'manual' });
      expect(created.status).toBe(201);
      syncId = created.body.id;
      const r = await dmsWorker.runDmsSync(syncId);
      expect(r).toMatchObject({ added: 3, skipped: 1, removed: 0, full: true });
      const fs = await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId));
      expect(fs.map((f) => f.name).sort()).toEqual(['Memo.docx', 'a.txt', 'b.txt']);
      const b = fs.find((f) => f.name === 'b.txt')!;
      expect(b.metadata).toMatchObject({ dms: { provider: 'google_drive', remoteId: bId, remotePath: '/Clients/Sub/b.txt', webUrl: `https://drive.example.com/${bId}` } });
      const list = await owner.get('/api/dms/syncs');
      expect(list.body[0]).toMatchObject({ id: syncId, itemCount: 3, status: 'idle', lastRun: { added: 3, skipped: 1 } });
    });

    it('replaces changed files, removes deleted ones and adds new ones from the change feed', async () => {
      const before = await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId));
      const oldA = before.find((f) => f.name === 'a.txt')!.id;
      google.updateFile(aId, 'Alpha v2');
      google.trash(bId);
      google.addFile('c.txt', clientsId, 'Charlie');
      const r = await dmsWorker.runDmsSync(syncId);
      expect(r).toMatchObject({ added: 1, updated: 1, removed: 1, full: false });
      const after = await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId));
      expect(after.map((f) => f.name).sort()).toEqual(['Memo.docx', 'a.txt', 'c.txt']);
      expect(after.find((f) => f.name === 'a.txt')!.id).not.toBe(oldA);
      const items = await owner.get(`/api/dms/syncs/${syncId}/items`);
      expect(items.body.find((i: { remoteId: string }) => i.remoteId === bId).removedAt).toBeTruthy();
      expect(await dmsWorker.runDmsSync(syncId)).toMatchObject({ added: 0, updated: 0, removed: 0 }); // nothing changed
    });

    it('refreshes an expired access token and saves the new one', async () => {
      google.accessTokens.clear();
      google.addFile('d.txt', clientsId, 'Delta');
      const r = await dmsWorker.runDmsSync(syncId);
      expect(r).toMatchObject({ added: 1 });
      expect(google.refreshCount).toBe(1);
    });

    it('queues "Sync now", and deletes a sync with its files on request', async () => {
      expect((await owner.post(`/api/dms/syncs/${syncId}/run`)).status).toBe(202);
      expect((await member.post(`/api/dms/syncs/${syncId}/run`)).status).toBe(404);
      expect((await owner.patch(`/api/dms/syncs/${syncId}`).send({ schedule: 'hourly' })).body.schedule).toBe('hourly');
      expect((await owner.delete(`/api/dms/syncs/${syncId}?removeFiles=true`)).status).toBe(204);
      expect(await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId))).toHaveLength(0);
    });
  });

  describe('dms: microsoft graph', () => {
    let connectionId: string;
    let projectId: string;
    let syncId: string;
    let mattersId: string;
    let x1: string;
    let x2: string;

    it('connects, lists the OneDrive root and its folders', async () => {
      await connect(admin2, 'sharepoint');
      const list = await admin2.get('/api/dms/connections');
      const conn = list.body.find((c: { provider: string; mine: boolean }) => c.provider === 'sharepoint' && c.mine);
      expect(conn).toMatchObject({ accountEmail: 'graph.user@contoso.example', status: 'active' });
      connectionId = conn.id;
      mattersId = graph.addFolder('Matters', graph.rootId);
      const deals = graph.addFolder('Deals', mattersId);
      x1 = graph.addFile('one.txt', mattersId, 'One');
      x2 = graph.addFile('two.txt', deals, 'Two');
      graph.addFile('three.txt', deals, 'Three');
      const root = await admin2.get(`/api/dms/connections/${connectionId}/folders`);
      expect(root.body).toEqual([expect.objectContaining({ id: `${graph.driveId}|${graph.rootId}`, name: 'My OneDrive' })]);
      const kids = await admin2.get(`/api/dms/connections/${connectionId}/folders`).query({ parentId: `${graph.driveId}|${graph.rootId}`, parentPath: '/OneDrive' });
      expect(kids.body).toEqual([expect.objectContaining({ id: `${graph.driveId}|${mattersId}`, path: '/OneDrive/Matters' })]);
    });

    it('syncs with delta (paged), follows the /content redirect, applies changes and resyncs after 410', async () => {
      projectId = (await admin2.post('/api/projects').send({ name: `Graph ${run}` })).body.id;
      const created = await admin2.post('/api/dms/syncs').send({ connectionId, projectId, remoteFolderId: `${graph.driveId}|${mattersId}`, remotePath: '/OneDrive/Matters', schedule: 'daily' });
      expect(created.status).toBe(201);
      syncId = created.body.id;
      expect(await dmsWorker.runDmsSync(syncId)).toMatchObject({ added: 3, full: true });
      const fs = await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId));
      expect(fs.find((f) => f.name === 'two.txt')!.metadata).toMatchObject({ dms: { provider: 'sharepoint', remotePath: '/OneDrive/Matters/Deals/two.txt' } });
      graph.updateFile(x1, 'One v2');
      graph.remove(x2);
      expect(await dmsWorker.runDmsSync(syncId)).toMatchObject({ updated: 1, removed: 1, added: 0, full: false });
      graph.expireDeltaTokens();
      graph.addFile('four.txt', mattersId, 'Four');
      expect(await dmsWorker.runDmsSync(syncId)).toMatchObject({ added: 1, full: true, removed: 0 });
      const names = (await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId))).map((f) => f.name).sort();
      expect(names).toEqual(['four.txt', 'one.txt', 'three.txt']);
    });

    it('lets admins see and disconnect any connection; files stay in Vault', async () => {
      const all = await owner.get('/api/dms/connections');
      expect(all.body.map((c: { provider: string }) => c.provider).sort()).toEqual(['google_drive', 'sharepoint']);
      const syncs = await owner.get('/api/dms/syncs');
      expect(syncs.body.find((s: { id: string; mine: boolean }) => s.id === syncId)).toMatchObject({ mine: false, schedule: 'daily' });
      expect((await owner.delete(`/api/dms/connections/${connectionId}`)).status).toBe(204);
      expect(await db.getDb().select().from(db.files).where(db.eq(db.files.projectId, projectId))).toHaveLength(3);
      expect(await db.getDb().select().from(db.dmsSyncs).where(db.eq(db.dmsSyncs.id, syncId))).toHaveLength(0);
    });
  });
});
