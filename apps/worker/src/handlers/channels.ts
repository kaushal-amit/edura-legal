// Phase 4 — Channels worker (agent X, docs/05-phase4-contracts.md).
// process(): `deliver` sends one queued outbound email; `inbound` answers a verified Slack event (stored by the API in Redis).
// tick(): retries queued email, sends requester updates (email / Slack thread) for intake requests that came in through a
// channel, emails matter task notifications when a matters inbox is configured, and posts resolutions.
import type { Job } from 'bullmq';
import pino from 'pino';
import {
  and, channelInboxes, eq, getDb, gt, inArray, intakeMessages, intakeRequests, isNotNull, isNull, lt, messages,
  notifications, outboundMessages, slackInstallations, sql, threads, users,
} from '@edura/db';
import { redisConnection, type ChannelsJob } from '@edura/queue';
import {
  assistAnswerToSlack, channelsInboxAddress, channelsWebOrigin, decryptChannelSecret, deliverChannelsMessage,
  queueChannelsEmail, runAssistTurn, SlackWebClient,
} from '@edura/ai';
import { emailTypeForKind, type Citation } from '@edura/shared';
import { emailTick, loadPrefs, prefKey, typeEnabled } from './email-p8.js'; // Phase 8 — M

const log = pino({ name: 'edura-channels', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const TICK_BATCH = 200;
const UPDATE_WINDOW_MS = 7 * 24 * 3600_000;
const TASK_KINDS = ['task.assigned', 'task.review_requested', 'task.reviewed'];

type SlackJobPayload =
  | { kind: 'question'; workspaceId: string; threadId: string; userMessageId: string; content: string; projectIds: string[]; channel: string; threadTs: string }
  | { kind: 'request_ack'; workspaceId: string; requestId: string; reference: string; slackUser: string; channel: string; threadTs: string }
  | { kind: 'notice'; workspaceId: string; text: string; channel: string; threadTs: string };

const eventKey = (id: string) => `edura:channels:event:${id}`;

async function slackFor(workspaceId: string): Promise<{ client: SlackWebClient; row: typeof slackInstallations.$inferSelect } | null> {
  const [row] = await getDb().select().from(slackInstallations).where(eq(slackInstallations.workspaceId, workspaceId)).limit(1);
  if (!row || !row.enabled) return null;
  return { client: new SlackWebClient(await decryptChannelSecret(workspaceId, row.botTokenEnc)), row };
}

/** Posts to Slack and records the message in outbound_messages (status sent / failed). */
export async function postSlack(a: {
  workspaceId: string; client: SlackWebClient; channel: string; threadTs: string; text: string; metadata: Record<string, unknown>;
}): Promise<boolean> {
  const db = getDb();
  try {
    const r = await a.client.postMessage({ channel: a.channel, text: a.text, threadTs: a.threadTs });
    await db.insert(outboundMessages).values({
      workspaceId: a.workspaceId, channel: 'slack', to: a.channel, subject: '', body: a.text, threadKey: a.threadTs, status: 'sent', providerId: r.ts, metadata: a.metadata,
    });
    return true;
  } catch (e) {
    await db.insert(outboundMessages).values({
      workspaceId: a.workspaceId, channel: 'slack', to: a.channel, subject: '', body: a.text, threadKey: a.threadTs, status: 'failed', error: errMsg(e).slice(0, 500), metadata: a.metadata,
    });
    log.warn({ err: errMsg(e) }, 'slack post failed');
    return false;
  }
}

// ───────────── Slack events ─────────────

/** Answers one stored Slack event. Exported for the e2e tests. */
export async function handleSlackEvent(eventId: string): Promise<'done' | 'missing' | 'no_install'> {
  const redis = redisConnection();
  const raw = await redis.get(eventKey(eventId));
  if (!raw) return 'missing';
  const p = JSON.parse(raw) as SlackJobPayload;
  const slack = await slackFor(p.workspaceId);
  if (!slack) { await redis.del(eventKey(eventId)); return 'no_install'; }
  const { client, row } = slack;
  const db = getDb();

  if (p.kind === 'notice') {
    await postSlack({ workspaceId: p.workspaceId, client, channel: p.channel, threadTs: p.threadTs, text: p.text, metadata: { kind: 'slack.notice' } });
  } else if (p.kind === 'request_ack') {
    // Best effort: the requester's name and email (users:read, users:read.email scopes).
    const who = await client.userInfo(p.slackUser);
    if (who) {
      await db.update(intakeRequests).set({ requesterName: who.name.slice(0, 120), requesterEmail: (who.email ?? '').slice(0, 320) })
        .where(and(eq(intakeRequests.id, p.requestId), eq(intakeRequests.workspaceId, p.workspaceId)));
    }
    await postSlack({
      workspaceId: p.workspaceId, client, channel: p.channel, threadTs: p.threadTs,
      text: `Thanks, your request is logged as *${p.reference}*. The legal team will reply in this thread.`,
      metadata: { kind: 'slack.request_ack', intakeRequestId: p.requestId },
    });
  } else {
    // The acting user must still own the thread (the installation's acting user can change).
    const [thread] = await db.select({ ownerId: threads.ownerId }).from(threads).where(eq(threads.id, p.threadId)).limit(1);
    if (!thread || !row.actingUserId || thread.ownerId !== row.actingUserId) {
      await postSlack({ workspaceId: p.workspaceId, client, channel: p.channel, threadTs: p.threadTs, text: 'The Slack setup changed while this question was waiting. Ask again.', metadata: { kind: 'slack.notice' } });
    } else {
      const { messageId } = await runAssistTurn({
        workspaceId: p.workspaceId, userId: thread.ownerId, threadId: p.threadId, userMessageId: p.userMessageId,
        input: { content: p.content, mode: 'answer', context: { sources: [], projectIds: p.projectIds, fileIds: [] } } as Parameters<typeof runAssistTurn>[0]['input'],
        emit: () => undefined,
      });
      const [msg] = await db.select({ content: messages.content, citations: messages.citations }).from(messages).where(eq(messages.id, messageId)).limit(1);
      const threadUrl = `${channelsWebOrigin()}/t/${p.threadId}`;
      const text = assistAnswerToSlack(msg?.content || '_(No answer was produced.)_', (msg?.citations ?? []) as Citation[], threadUrl);
      await postSlack({ workspaceId: p.workspaceId, client, channel: p.channel, threadTs: p.threadTs, text, metadata: { kind: 'slack.answer', threadId: p.threadId, messageId } });
    }
  }
  await redis.del(eventKey(eventId));
  return 'done';
}

export async function process(job: Job<ChannelsJob>): Promise<void> {
  if (job.data.action === 'deliver') {
    if (job.data.messageId) await deliverChannelsMessage(job.data.messageId);
    return;
  }
  if (job.data.action === 'inbound' && job.data.eventId) {
    await handleSlackEvent(job.data.eventId);
    return;
  }
  throw new Error(`channels job not supported: ${job.name}`);
}

// ───────────── tick ─────────────

/** Queued emails whose job never ran (Redis down, worker restart) or whose last attempt failed. */
export async function retryQueued(now: Date): Promise<number> {
  const rows = await getDb().select({ id: outboundMessages.id }).from(outboundMessages)
    .where(and(eq(outboundMessages.status, 'queued'), eq(outboundMessages.channel, 'email'), lt(outboundMessages.createdAt, new Date(now.getTime() - 30_000))))
    .orderBy(outboundMessages.createdAt).limit(TICK_BATCH);
  let n = 0;
  for (const r of rows) if ((await deliverChannelsMessage(r.id)) !== 'skipped') n++;
  return n;
}

interface IntakeInbox { inbox: typeof channelInboxes.$inferSelect; since: Date }

async function intakeInboxes(): Promise<Map<string, IntakeInbox>> {
  const rows = await getDb().select().from(channelInboxes).where(and(eq(channelInboxes.enabled, true), eq(channelInboxes.target, 'intake')));
  const out = new Map<string, IntakeInbox>();
  for (const r of rows) {
    if ((r.metadata as { notify?: boolean } | null)?.notify === false) continue;
    const cur = out.get(r.workspaceId);
    if (!cur || r.createdAt < cur.since) out.set(r.workspaceId, { inbox: r, since: r.createdAt });
  }
  return out;
}

type RequestRow = typeof intakeRequests.$inferSelect;

/** Message-IDs to thread an update under: the requester's latest email, else Edura's latest email for the request. */
async function threadingFor(req: RequestRow): Promise<{ inReplyTo: string | null; references: string[] }> {
  const ids = ((req.metadata?.emailMessageIds as string[] | undefined) ?? []).slice(-10);
  const [last] = await getDb().select({ threadKey: outboundMessages.threadKey }).from(outboundMessages)
    .where(and(eq(outboundMessages.workspaceId, req.workspaceId), eq(outboundMessages.channel, 'email'), sql`${outboundMessages.metadata}->>'intakeRequestId' = ${req.id}`))
    .orderBy(sql`${outboundMessages.createdAt} desc`).limit(1);
  const refs = [...ids, ...(last?.threadKey ? [last.threadKey] : [])];
  return { inReplyTo: ids[ids.length - 1] ?? last?.threadKey ?? null, references: refs };
}

function wantsEmail(req: RequestRow): boolean {
  return (req.channel === 'email' || req.channel === 'portal') && /@/.test(req.requesterEmail);
}

function slackRef(req: RequestRow): { channel: string; threadTs: string } | null {
  const s = (req.metadata?.slack ?? null) as { channel?: string; threadTs?: string } | null;
  return s?.channel && s.threadTs ? { channel: s.channel, threadTs: s.threadTs } : null;
}

/** Requester-visible messages from the team or the intake assistant go out by email or into the Slack thread. */
export async function sendRequesterUpdates(now: Date): Promise<number> {
  const db = getDb();
  const inboxes = await intakeInboxes();
  const slackWs = new Set((await db.select({ ws: slackInstallations.workspaceId }).from(slackInstallations).where(eq(slackInstallations.enabled, true))).map((r) => r.ws));
  const workspaces = [...new Set([...inboxes.keys(), ...slackWs])];
  if (!workspaces.length) return 0;
  const since = new Date(now.getTime() - UPDATE_WINDOW_MS);
  const rows = await db.select({ m: intakeMessages, r: intakeRequests }).from(intakeMessages)
    .innerJoin(intakeRequests, eq(intakeRequests.id, intakeMessages.requestId))
    .where(and(
      inArray(intakeRequests.workspaceId, workspaces), eq(intakeMessages.internal, false), eq(intakeMessages.fromRequester, false),
      gt(intakeMessages.createdAt, since), sql`${intakeMessages.metadata}->>'channelOutbound' is null`,
      inArray(intakeRequests.channel, ['email', 'portal', 'api']),
    ))
    .orderBy(intakeMessages.createdAt).limit(TICK_BATCH);
  const slackClients = new Map<string, SlackWebClient | null>();
  let sent = 0;
  for (const { m, r } of rows) {
    let outcome = 'skip';
    const ib = inboxes.get(r.workspaceId);
    const sref = slackRef(r);
    if (sref && slackWs.has(r.workspaceId)) {
      if (!slackClients.has(r.workspaceId)) slackClients.set(r.workspaceId, (await slackFor(r.workspaceId))?.client ?? null);
      const client = slackClients.get(r.workspaceId);
      if (client) {
        const who = m.fromAgent ? 'Intake assistant' : 'Legal team';
        await postSlack({ workspaceId: r.workspaceId, client, channel: sref.channel, threadTs: sref.threadTs, text: `*${r.reference}* · ${who}:\n${m.body.slice(0, 3500)}`, metadata: { kind: 'intake.update', intakeRequestId: r.id, intakeMessageId: m.id } });
        outcome = 'slack';
      }
    } else if (ib && wantsEmail(r) && m.createdAt >= ib.since) {
      const t = await threadingFor(r);
      const q = await queueChannelsEmail({
        workspaceId: r.workspaceId, to: r.requesterEmail, replyTo: channelsInboxAddress(ib.inbox),
        subject: `Re: [${r.reference}] ${r.title}`.slice(0, 300),
        body: `${m.fromAgent ? 'The intake assistant' : 'The legal team'} wrote:\n\n${m.body}\n\n—\nReply to this email to respond on ${r.reference}.`,
        inReplyTo: t.inReplyTo, references: t.references, metadata: { intakeRequestId: r.id, intakeMessageId: m.id, kind: 'intake.update' },
      });
      outcome = q.id;
    }
    await db.update(intakeMessages).set({ metadata: sql`${intakeMessages.metadata} || ${JSON.stringify({ channelOutbound: outcome })}::jsonb` }).where(eq(intakeMessages.id, m.id));
    if (outcome !== 'skip') sent++;
  }

  // Resolutions.
  const resolved = await db.select().from(intakeRequests).where(and(
    inArray(intakeRequests.workspaceId, workspaces), eq(intakeRequests.status, 'resolved'), isNotNull(intakeRequests.resolution),
    gt(intakeRequests.resolvedAt, since), sql`${intakeRequests.metadata}->>'channelResolution' is null`,
    inArray(intakeRequests.channel, ['email', 'portal', 'api']),
  )).limit(TICK_BATCH);
  for (const r of resolved) {
    let outcome = 'skip';
    const ib = inboxes.get(r.workspaceId);
    const sref = slackRef(r);
    if (sref && slackWs.has(r.workspaceId)) {
      if (!slackClients.has(r.workspaceId)) slackClients.set(r.workspaceId, (await slackFor(r.workspaceId))?.client ?? null);
      const client = slackClients.get(r.workspaceId);
      if (client) {
        await postSlack({ workspaceId: r.workspaceId, client, channel: sref.channel, threadTs: sref.threadTs, text: `*${r.reference}* is resolved:\n${(r.resolution ?? '').slice(0, 3500)}`, metadata: { kind: 'intake.resolved', intakeRequestId: r.id } });
        outcome = 'slack';
      }
    } else if (ib && wantsEmail(r) && r.resolvedAt && r.resolvedAt >= ib.since) {
      const t = await threadingFor(r);
      const q = await queueChannelsEmail({
        workspaceId: r.workspaceId, to: r.requesterEmail, replyTo: channelsInboxAddress(ib.inbox),
        subject: `Resolved: [${r.reference}] ${r.title}`.slice(0, 300),
        body: `Your request ${r.reference} has been resolved.\n\n${r.resolution}\n\n—\nReply to this email if you need anything else.`,
        inReplyTo: t.inReplyTo, references: t.references, metadata: { intakeRequestId: r.id, kind: 'intake.resolved' },
      });
      outcome = q.id;
    }
    await db.update(intakeRequests).set({ metadata: sql`${intakeRequests.metadata} || ${JSON.stringify({ channelResolution: outcome })}::jsonb` }).where(eq(intakeRequests.id, r.id));
    if (outcome !== 'skip') sent++;
  }
  return sent;
}

const TASK_LINK_RE = /^\/matters\/([0-9a-f-]{36})\?task=([0-9a-f-]{36})$/i;

/** Emails task notifications (assigned, review requested, reviewed) when the workspace has a matters inbox. Replies become task comments. */
export async function sendTaskEmails(now: Date): Promise<number> {
  const db = getDb();
  const inboxRows = await db.select().from(channelInboxes).where(and(eq(channelInboxes.enabled, true), eq(channelInboxes.target, 'matters')));
  const byWs = new Map<string, typeof channelInboxes.$inferSelect>();
  for (const r of inboxRows) {
    if ((r.metadata as { notify?: boolean } | null)?.notify === false) continue;
    const cur = byWs.get(r.workspaceId);
    if (!cur || r.createdAt < cur.createdAt) byWs.set(r.workspaceId, r);
  }
  if (!byWs.size) return 0;
  const since = new Date(now.getTime() - 24 * 3600_000);
  const rows = await db.select({ n: notifications, email: users.email, active: users.active }).from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .where(and(
      inArray(notifications.workspaceId, [...byWs.keys()]), inArray(notifications.kind, TASK_KINDS), gt(notifications.createdAt, since), isNull(notifications.readAt),
      sql`not exists (select 1 from ${outboundMessages} o where o.workspace_id = ${notifications.workspaceId} and o.metadata->>'notificationId' = ${notifications.id}::text)`,
    ))
    .orderBy(notifications.createdAt).limit(TICK_BATCH);
  let n = 0;
  const prefs = await loadPrefs([...new Set(rows.map((r) => r.n.userId))]); // Phase 8 — M: per-user email preferences
  for (const { n: row, email, active } of rows) {
    const inbox = byWs.get(row.workspaceId)!;
    const m = TASK_LINK_RE.exec(row.link ?? '');
    if (!m || !active || row.createdAt < inbox.createdAt || !email) continue;
    const p = prefs.get(prefKey(row.workspaceId, row.userId));
    if (p?.digest || !typeEnabled(p, emailTypeForKind(row.kind) ?? 'task_assigned')) continue;
    await queueChannelsEmail({
      workspaceId: row.workspaceId, to: email, replyTo: channelsInboxAddress(inbox),
      subject: row.title.slice(0, 300),
      body: `${row.body}\n\nOpen the task: ${channelsWebOrigin()}${row.link}\n\n—\nReply to this email to add a comment to the task.`,
      metadata: { notificationId: row.id, taskId: m[2], matterId: m[1], userId: row.userId, kind: row.kind },
    });
    n++;
  }
  return n;
}

export async function tick(now: Date): Promise<void> {
  for (const [name, fn] of [['retry', retryQueued], ['requester-updates', sendRequesterUpdates], ['task-emails', sendTaskEmails], ['notification-emails', emailTick]] as const) {
    try {
      const n = await fn(now);
      if (n) log.info({ step: name, n }, 'channels tick');
    } catch (e) {
      log.error({ step: name, err: errMsg(e) }, 'channels tick step failed');
    }
  }
}

