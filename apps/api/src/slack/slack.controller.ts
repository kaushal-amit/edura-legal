// Phase 4 — Slack: installation (admin pastes the bot token and signing secret) and the Events API endpoint.
// Events are verified (v0 signature, 5-minute window, constant-time) and acknowledged at once; answers are written
// by the worker (channels queue, action 'inbound') as the installation's acting user, so their access limits them.
import {
  BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, Logger, Post, Put, Req, UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { and, eq, getDb, inArray, intakeRequests, messages, ne, projects, slackInstallations, sql, threads, users } from '@edura/db';
import { enqueueChannels, redisConnection } from '@edura/queue';
import { SlackInstallationSchema, type SlackInstallationDTO, type SlackInstallationInput } from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, clientIp, Public, Roles, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { apiPublicBase, auditSystem, authContextFor } from '../channels/channels.service.js';
import {
  CLOSED_STATUSES, insertRequest, notifyUsers, postMessage, publishIntake, queueIntake, rateLimit,
} from '../intake/intake.service.js';

const logger = new Logger('Slack');
type InstallRow = typeof slackInstallations.$inferSelect;
interface InstallMeta { teamName?: string; botUserId?: string; lastEventAt?: string }

const EVENT_LIMIT_PER_MINUTE = Number(process.env.SLACK_EVENT_LIMIT ?? 600);
const EVENT_TTL_SECONDS = 24 * 3600;
const THREAD_TTL_SECONDS = 30 * 24 * 3600;
const MAX_QUESTION_CHARS = 4000;

/** Payload the worker reads back for an `inbound` job (stored in Redis under edura:channels:event:<id>). */
export type SlackJobPayload =
  | { kind: 'question'; workspaceId: string; threadId: string; userMessageId: string; content: string; projectIds: string[]; channel: string; threadTs: string }
  | { kind: 'request_ack'; workspaceId: string; requestId: string; reference: string; slackUser: string; channel: string; threadTs: string }
  | { kind: 'notice'; workspaceId: string; text: string; channel: string; threadTs: string };

export const slackEventKey = (id: string) => `edura:channels:event:${id}`;
const slackThreadKey = (team: string, channel: string, ts: string) => `edura:slack:thread:${team}:${channel}:${ts}`;
const slackRequestKey = (team: string, channel: string, ts: string) => `edura:slack:request:${team}:${channel}:${ts}`;

@Controller('slack')
export class SlackController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async dto(auth: AuthContext, row: InstallRow | undefined): Promise<SlackInstallationDTO> {
    const eventsUrl = `${apiPublicBase()}/api/slack/events`;
    if (!row) {
      return { configured: false, teamId: null, teamName: null, botUserId: null, actingUser: null, defaultProjects: [], enabled: false, eventsUrl, lastEventAt: null, updatedAt: null };
    }
    const db = getDb();
    const m = (row.metadata ?? {}) as InstallMeta;
    const [acting] = row.actingUserId
      ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, row.actingUserId)).limit(1)
      : [];
    const ids = row.defaultProjectIds ?? [];
    const projs = ids.length
      ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(and(eq(projects.workspaceId, auth.workspace.id), inArray(projects.id, ids)))
      : [];
    return {
      configured: true, teamId: row.teamId, teamName: m.teamName ?? null, botUserId: m.botUserId ?? null,
      actingUser: acting ?? null, defaultProjects: projs, enabled: row.enabled, eventsUrl,
      lastEventAt: m.lastEventAt ?? null, updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async current(workspaceId: string): Promise<InstallRow | undefined> {
    const [row] = await getDb().select().from(slackInstallations).where(eq(slackInstallations.workspaceId, workspaceId)).limit(1);
    return row;
  }

  @Get('installation')
  @Roles('owner', 'admin')
  async get(@Auth() auth: AuthContext): Promise<SlackInstallationDTO> {
    return this.dto(auth, await this.current(auth.workspace.id));
  }

  /** Create or update. Tokens are checked with auth.test, encrypted with the workspace data key, and never returned. */
  @Put('installation')
  @Roles('owner', 'admin')
  async put(@Auth() auth: AuthContext, @ZBody(SlackInstallationSchema) body: SlackInstallationInput): Promise<SlackInstallationDTO> {
    const existing = await this.current(auth.workspace.id);
    if (!existing && (!body.botToken || !body.signingSecret)) throw new BadRequestException('Paste the bot token and the signing secret to connect Slack');
    const db = getDb();
    const meta: InstallMeta = { ...((existing?.metadata ?? {}) as InstallMeta) };
    let teamId = existing?.teamId ?? '';
    if (body.botToken) {
      try {
        const t = await new (ai().SlackWebClient)(body.botToken).authTest();
        teamId = t.team_id;
        meta.teamName = t.team;
        meta.botUserId = t.user_id;
      } catch (e) {
        const code = e instanceof Error && 'code' in e ? String((e as { code: string }).code) : 'unreachable';
        throw new BadRequestException(`Slack rejected the bot token (${code})`);
      }
      const [clash] = await db.select({ ws: slackInstallations.workspaceId }).from(slackInstallations)
        .where(and(eq(slackInstallations.teamId, teamId), ne(slackInstallations.workspaceId, auth.workspace.id))).limit(1);
      if (clash) throw new ConflictException('This Slack workspace is already connected to another Edura workspace');
    }
    if (body.defaultProjectIds.length && !body.actingUserId) throw new BadRequestException('Choose the user Slack acts as before choosing default projects');
    if (body.actingUserId) {
      const acting = await authContextFor(auth.workspace.id, body.actingUserId);
      if (!acting) throw new BadRequestException('The acting user must be an active member of this workspace');
      for (const id of body.defaultProjectIds) {
        await this.access.project(acting, id, 'view').catch(() => { throw new BadRequestException('The acting user cannot read one of the default projects'); });
      }
    }
    const values = {
      teamId,
      actingUserId: body.actingUserId,
      defaultProjectIds: [...new Set(body.defaultProjectIds)],
      enabled: body.enabled,
      metadata: meta as Record<string, unknown>,
      updatedAt: new Date(),
      ...(body.botToken ? { botTokenEnc: await ai().encryptChannelSecret(auth.workspace.id, body.botToken) } : {}),
      ...(body.signingSecret ? { signingSecretEnc: await ai().encryptChannelSecret(auth.workspace.id, body.signingSecret) } : {}),
    };
    if (existing) {
      await db.update(slackInstallations).set(values).where(eq(slackInstallations.workspaceId, auth.workspace.id));
    } else {
      await db.insert(slackInstallations).values({ workspaceId: auth.workspace.id, ...values, botTokenEnc: values.botTokenEnc!, signingSecretEnc: values.signingSecretEnc! });
    }
    await this.audit.log(auth, 'channel.configure', { type: 'slack_installation', id: auth.workspace.id }, {
      op: existing ? 'update' : 'create', teamId, tokenChanged: !!body.botToken, secretChanged: !!body.signingSecret,
      actingUserId: body.actingUserId, projects: body.defaultProjectIds.length, enabled: body.enabled,
    });
    return this.dto(auth, await this.current(auth.workspace.id));
  }

  @Delete('installation')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext): Promise<void> {
    await getDb().delete(slackInstallations).where(eq(slackInstallations.workspaceId, auth.workspace.id));
    await this.audit.log(auth, 'channel.configure', { type: 'slack_installation', id: auth.workspace.id }, { op: 'delete' });
  }

  // ───────────── Events API ─────────────

  /** Finds the installation whose signing secret verifies this request (by team id; url_verification has none). */
  private async verify(req: RawBodyRequest<Request>, body: Record<string, unknown>): Promise<InstallRow> {
    const ts = req.header('x-slack-request-timestamp');
    const sig = req.header('x-slack-signature');
    const raw = req.rawBody;
    if (!ts || !sig || !raw) throw new UnauthorizedException('Missing Slack signature');
    const auths = Array.isArray(body.authorizations) ? body.authorizations as Array<{ team_id?: string }> : [];
    const team = typeof body.team_id === 'string' ? body.team_id
      : typeof auths[0]?.team_id === 'string' ? auths[0].team_id : null;
    const db = getDb();
    const candidates = team
      ? await db.select().from(slackInstallations).where(eq(slackInstallations.teamId, team)).limit(1)
      : await db.select().from(slackInstallations).limit(500);
    for (const row of candidates) {
      let secret: string;
      try { secret = await ai().decryptChannelSecret(row.workspaceId, row.signingSecretEnc); } catch { continue; }
      const r = ai().verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: sig, rawBody: raw });
      if (r.ok) return row;
      if (r.reason === 'stale') throw new UnauthorizedException('Stale Slack request');
    }
    throw new UnauthorizedException('Invalid Slack signature');
  }

  @Post('events')
  @Public()
  @HttpCode(200)
  async events(@Req() req: RawBodyRequest<Request>): Promise<Record<string, unknown>> {
    await rateLimit('slack-events', clientIp(req), EVENT_LIMIT_PER_MINUTE, 60);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const inst = await this.verify(req, body);
    if (body.type === 'url_verification') return { challenge: typeof body.challenge === 'string' ? body.challenge.slice(0, 200) : '' };
    if (body.type !== 'event_callback' || !inst.enabled) return { ok: true };

    const eventId = typeof body.event_id === 'string' ? body.event_id.slice(0, 100) : randomUUID();
    const redis = redisConnection();
    // Slack retries unacknowledged events (X-Slack-Retry-Num): handle each event id once.
    if ((await redis.set(`edura:slack:seen:${inst.teamId}:${eventId}`, '1', 'EX', 3600, 'NX')) !== 'OK') return { ok: true };

    const ev = (body.event ?? {}) as { type?: string; text?: string; user?: string; channel?: string; ts?: string; thread_ts?: string; bot_id?: string; subtype?: string };
    await getDb().update(slackInstallations).set({ metadata: sql`${slackInstallations.metadata} || ${JSON.stringify({ lastEventAt: new Date().toISOString() })}::jsonb` })
      .where(eq(slackInstallations.workspaceId, inst.workspaceId));
    if (ev.type !== 'app_mention' || ev.bot_id || ev.subtype || !ev.channel || !ev.ts) return { ok: true };

    try {
      const payload = await this.handleMention(inst, { text: ev.text ?? '', user: ev.user ?? '', channel: ev.channel, threadTs: ev.thread_ts ?? ev.ts });
      await redis.set(slackEventKey(eventId), JSON.stringify(payload), 'EX', EVENT_TTL_SECONDS);
      await enqueueChannels({ action: 'inbound', eventId });
      await auditSystem(inst.workspaceId, 'channel.inbound', null, { channel: 'slack', kind: payload.kind, teamId: inst.teamId, eventId }, clientIp(req));
    } catch (e) {
      logger.error(`slack event ${eventId} failed: ${(e as Error).message}`);
    }
    return { ok: true };
  }

  private async handleMention(inst: InstallRow, ev: { text: string; user: string; channel: string; threadTs: string }): Promise<SlackJobPayload> {
    const base = { workspaceId: inst.workspaceId, channel: ev.channel, threadTs: ev.threadTs };
    const text = ai().slackMentionText(ev.text).slice(0, MAX_QUESTION_CHARS);
    const acting = inst.actingUserId ? await authContextFor(inst.workspaceId, inst.actingUserId) : null;
    if (!acting) return { ...base, kind: 'notice', text: 'Edura is not fully set up for Slack yet: an admin needs to choose the user the bot acts as in Settings → Integrations.' };
    if (!text) return { ...base, kind: 'notice', text: 'Ask me a question, or start with "request:" to send a request to the legal team.' };

    const requestText = ai().slackIntakeRequestText(text);
    if (requestText) {
      const firstLine = requestText.split('\n')[0]!.trim();
      const row = await insertRequest({
        workspaceId: inst.workspaceId, typeId: null, title: firstLine.slice(0, 200) || 'Slack request', description: requestText,
        answers: {}, status: 'new', priority: 'normal', channel: 'api', requesterUserId: null,
        requesterName: `Slack user ${ev.user}`.slice(0, 120), requesterEmail: '',
        metadata: { source: 'slack', slack: { teamId: inst.teamId, channel: ev.channel, threadTs: ev.threadTs, user: ev.user } },
      });
      try { await queueIntake(row.id, 'triage'); } catch { logger.warn(`triage could not be queued for ${row.reference}`); }
      await auditSystem(inst.workspaceId, 'intake.submit', { type: 'intake_request', id: row.id }, { reference: row.reference, channel: 'slack' });
      await publishIntake(inst.workspaceId, row.id, 'new');
      await redisConnection().set(slackRequestKey(inst.teamId, ev.channel, ev.threadTs), row.id, 'EX', THREAD_TTL_SECONDS);
      return { ...base, kind: 'request_ack', requestId: row.id, reference: row.reference, slackUser: ev.user };
    }

    // A mention in the thread of a Slack-created request is a requester reply on that request.
    const reqId = await redisConnection().get(slackRequestKey(inst.teamId, ev.channel, ev.threadTs));
    if (reqId) {
      const [req] = await getDb().select().from(intakeRequests)
        .where(and(eq(intakeRequests.id, reqId), eq(intakeRequests.workspaceId, inst.workspaceId))).limit(1);
      if (req && !CLOSED_STATUSES.includes(req.status)) {
        await postMessage({ requestId: req.id, authorUserId: null, authorName: req.requesterName, fromRequester: true, fromAgent: false, internal: false, body: text });
        const reopen = req.status === 'waiting_on_requester';
        await getDb().update(intakeRequests).set({ updatedAt: new Date(), ...(reopen ? { status: 'triage' as const } : {}) }).where(eq(intakeRequests.id, req.id));
        if (reopen) { try { await queueIntake(req.id, 'triage'); } catch { logger.warn(`triage could not be queued for ${req.reference}`); } }
        await notifyUsers({ workspaceId: req.workspaceId, userIds: [req.assigneeId, req.reviewerId], kind: 'intake.message', title: `${req.requesterName} replied in Slack on ${req.reference}`, body: text.slice(0, 200), link: `/intake/${req.id}` });
        await auditSystem(inst.workspaceId, 'intake.message', { type: 'intake_request', id: req.id }, { fromRequester: true, channel: 'slack', reopened: reopen });
        await publishIntake(inst.workspaceId, req.id, reopen ? 'triage' : req.status);
        return { ...base, kind: 'notice', text: `Added to *${req.reference}*.` };
      }
    }

    // A question: answered in an Edura thread owned by the acting user (one thread per Slack thread).
    const projectIds: string[] = [];
    for (const id of inst.defaultProjectIds ?? []) {
      if (await this.access.project(acting, id, 'view').then(() => true, () => false)) projectIds.push(id);
    }
    const context = { sources: [], projectIds, fileIds: [] };
    const db = getDb();
    const redis = redisConnection();
    const key = slackThreadKey(inst.teamId, ev.channel, ev.threadTs);
    let threadId = await redis.get(key);
    if (threadId) {
      const [t] = await db.select({ id: threads.id }).from(threads)
        .where(and(eq(threads.id, threadId), eq(threads.workspaceId, inst.workspaceId), eq(threads.ownerId, acting.user.id))).limit(1);
      if (!t) threadId = null;
    }
    if (!threadId) {
      const [t] = await db.insert(threads).values({ workspaceId: inst.workspaceId, ownerId: acting.user.id, title: `Slack: ${text.slice(0, 120)}`, context }).returning({ id: threads.id });
      threadId = t!.id;
    }
    await redis.set(key, threadId, 'EX', THREAD_TTL_SECONDS);
    const [m] = await db.insert(messages).values({ threadId, role: 'user', content: text, context }).returning({ id: messages.id });
    return { ...base, kind: 'question', threadId, userMessageId: m!.id, content: text, projectIds };
  }
}
