// Phase 5 — Microsoft Teams bot (agent L, docs/06-phase5-contracts.md). Mirrors the Slack flow (apps/api/src/slack):
//  • Installation: an admin pastes the Azure Bot's tenant id, app id and client secret (checked with a
//    client-credentials token request, encrypted with the workspace data key, never returned), the acting user and
//    default projects, in Settings → Integrations; a Teams app package (manifest zip) is generated there.
//  • Messaging endpoint `POST /api/teams/messages`: the Bot Framework JWT is verified (OpenID metadata keys, RS256,
//    issuer, audience = the bot app id, expiry with 5 minutes of skew, serviceUrl claim). A mention gets an Assist
//    answer in the conversation as the acting user (worker); "request: …" creates an Intake request. The endpoint
//    answers at once; the work runs on the channels queue (eventId `teams:<id>`) with a tick fallback.
import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Logger, Post, Put, Req, Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { and, eq, getDb, inArray, intakeRequests, messages, ne, projects, sql, teamsInstallations, threads, users } from '@edura/db';
import { redisConnection } from '@edura/queue';
import {
  TEAMS_ACTIVITY_LIMIT_PER_MINUTE, TeamsInstallationSchema, TeamsManifestQuerySchema,
  type TeamsInstallationDTO, type TeamsInstallationInput,
} from '@edura/shared';
import type { TeamsJobPayload } from '@edura/ai';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, clientIp, Public, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { apiPublicBase, auditSystem, authContextFor } from '../channels/channels.service.js';
import {
  CLOSED_STATUSES, insertRequest, notifyUsers, postMessage, publishIntake, queueIntake, rateLimit,
} from '../intake/intake.service.js';

const logger = new Logger('Teams');
type InstallRow = typeof teamsInstallations.$inferSelect;
interface InstallMeta { lastActivityAt?: string }

const MAX_QUESTION_CHARS = 4000;
const THREAD_TTL_SECONDS = 30 * 24 * 3600;
const SEEN_TTL_SECONDS = 3600;

interface Activity {
  type?: string; id?: string; serviceUrl?: string; channelId?: string; text?: string; replyToId?: string;
  from?: { id?: string; name?: string; aadObjectId?: string };
  recipient?: { id?: string; name?: string };
  conversation?: { id?: string; conversationType?: string; tenantId?: string };
  channelData?: { tenant?: { id?: string } };
  entities?: Array<{ type?: string; mentioned?: { id?: string } }>;
}

const threadKey = (tenant: string, conv: string) => `edura:teams:thread:${tenant}:${conv}`;
const requestKey = (tenant: string, conv: string) => `edura:teams:request:${tenant}:${conv}`;

export function teamsMessagingEndpoint(): string {
  return `${apiPublicBase()}/api/teams/messages`;
}

@Controller('teams')
export class TeamsController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  private async current(workspaceId: string): Promise<InstallRow | undefined> {
    const [row] = await getDb().select().from(teamsInstallations).where(eq(teamsInstallations.workspaceId, workspaceId)).limit(1);
    return row;
  }

  private async dto(auth: AuthContext, row: InstallRow | undefined): Promise<TeamsInstallationDTO> {
    const messagingEndpoint = teamsMessagingEndpoint();
    const endpointIsHttps = messagingEndpoint.startsWith('https://');
    if (!row) {
      return { configured: false, tenantId: null, botAppId: null, actingUser: null, defaultProjects: [], enabled: false, messagingEndpoint, endpointIsHttps, lastActivityAt: null, updatedAt: null };
    }
    const db = getDb();
    const [acting] = row.actingUserId
      ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, row.actingUserId)).limit(1)
      : [];
    const ids = row.defaultProjectIds ?? [];
    const projs = ids.length
      ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(and(eq(projects.workspaceId, auth.workspace.id), inArray(projects.id, ids)))
      : [];
    return {
      configured: true, tenantId: row.tenantId, botAppId: row.botAppId, actingUser: acting ?? null, defaultProjects: projs, enabled: row.enabled,
      messagingEndpoint, endpointIsHttps, lastActivityAt: ((row.metadata ?? {}) as InstallMeta).lastActivityAt ?? null, updatedAt: row.updatedAt.toISOString(),
    };
  }

  @Get('installation')
  @Roles('owner', 'admin')
  async get(@Auth() auth: AuthContext): Promise<TeamsInstallationDTO> {
    return this.dto(auth, await this.current(auth.workspace.id));
  }

  /** Create or update. The credentials are checked by requesting a Bot Framework token, then encrypted. */
  @Put('installation')
  @Roles('owner', 'admin')
  async put(@Auth() auth: AuthContext, @ZBody(TeamsInstallationSchema) body: TeamsInstallationInput): Promise<TeamsInstallationDTO> {
    const existing = await this.current(auth.workspace.id);
    if (!existing && !body.botSecret) throw new BadRequestException('Paste the bot\'s client secret to connect Teams');
    const credsChanged = !existing || !!body.botSecret || existing.botAppId !== body.botAppId.toLowerCase() || existing.tenantId !== body.tenantId.toLowerCase();
    const botAppId = body.botAppId.toLowerCase();
    const tenantId = body.tenantId.toLowerCase();
    const db = getDb();
    const [clash] = await db.select({ ws: teamsInstallations.workspaceId }).from(teamsInstallations)
      .where(and(eq(teamsInstallations.botAppId, botAppId), eq(teamsInstallations.tenantId, tenantId), ne(teamsInstallations.workspaceId, auth.workspace.id))).limit(1);
    if (clash) throw new ConflictException('This bot is already connected to another Edura workspace');
    if (credsChanged) {
      const secret = body.botSecret ?? await ai().decryptChannelSecret(auth.workspace.id, existing!.botSecretEnc);
      try {
        await new (ai().TeamsConnectorClient)({ appId: botAppId, secret, tenantId }).token(true);
      } catch (e) {
        throw new BadRequestException((e as Error).message.slice(0, 300));
      }
    }
    if (body.defaultProjectIds.length && !body.actingUserId) throw new BadRequestException('Choose the user Teams acts as before choosing default projects');
    if (body.actingUserId) {
      const acting = await authContextFor(auth.workspace.id, body.actingUserId);
      if (!acting) throw new BadRequestException('The acting user must be an active member of this workspace');
      for (const id of body.defaultProjectIds) {
        await this.access.project(acting, id, 'view').catch(() => { throw new BadRequestException('The acting user cannot read one of the default projects'); });
      }
    }
    const values = {
      tenantId, botAppId, actingUserId: body.actingUserId, defaultProjectIds: [...new Set(body.defaultProjectIds)], enabled: body.enabled, updatedAt: new Date(),
      ...(body.botSecret ? { botSecretEnc: await ai().encryptChannelSecret(auth.workspace.id, body.botSecret) } : {}),
    };
    if (existing) await db.update(teamsInstallations).set(values).where(eq(teamsInstallations.workspaceId, auth.workspace.id));
    else await db.insert(teamsInstallations).values({ workspaceId: auth.workspace.id, ...values, botSecretEnc: values.botSecretEnc!, metadata: {} });
    await this.audit.log(auth, 'teams.configure', { type: 'teams_installation', id: auth.workspace.id }, {
      op: existing ? 'update' : 'create', botAppId, tenantId, secretChanged: !!body.botSecret,
      actingUserId: body.actingUserId, projects: body.defaultProjectIds.length, enabled: body.enabled,
    });
    return this.dto(auth, await this.current(auth.workspace.id));
  }

  @Delete('installation')
  @Roles('owner', 'admin')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext): Promise<void> {
    await getDb().delete(teamsInstallations).where(eq(teamsInstallations.workspaceId, auth.workspace.id));
    await this.audit.log(auth, 'teams.configure', { type: 'teams_installation', id: auth.workspace.id }, { op: 'delete' });
  }

  /** The Teams app package (manifest.json + icons) to upload in Teams admin center or "Upload a custom app". */
  @Get('manifest')
  @Roles('owner', 'admin')
  async manifest(@Auth() auth: AuthContext, @ZQuery(TeamsManifestQuerySchema) q: { name: string }, @Res() res: Response): Promise<void> {
    const row = await this.current(auth.workspace.id);
    if (!row) throw new BadRequestException('Connect the Teams bot first');
    const zip = await ai().buildTeamsManifestZip({ botAppId: row.botAppId, name: q.name, webOrigin: ai().channelsWebOrigin(), apiOrigin: apiPublicBase() });
    await this.audit.log(auth, 'teams.configure', { type: 'teams_installation', id: auth.workspace.id }, { op: 'manifest' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="edura-teams-app.zip"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(zip);
  }

  // ───────────── messaging endpoint ─────────────

  @Post('messages')
  @Public()
  @HttpCode(200)
  async messages(@Req() req: Request): Promise<Record<string, never>> {
    await rateLimit('teams-messages', clientIp(req), Number(process.env.TEAMS_ACTIVITY_LIMIT ?? TEAMS_ACTIVITY_LIMIT_PER_MINUTE), 60);
    const act = (req.body ?? {}) as Activity;
    const authorization = req.header('authorization');
    const aud = ai().teamsTokenAudience(authorization);
    if (!aud) throw new UnauthorizedException('Missing Bot Framework token');
    const db = getDb();
    const candidates = await db.select().from(teamsInstallations).where(eq(teamsInstallations.botAppId, aud.toLowerCase())).limit(50);
    if (!candidates.length) throw new UnauthorizedException('Unknown bot');
    const v = await ai().verifyTeamsJwt({ authorization, serviceUrl: act.serviceUrl, channelId: act.channelId ?? null, audiences: [aud] });
    if (!v.ok) {
      logger.warn(`teams token rejected: ${v.reason}`);
      throw new UnauthorizedException('Invalid Bot Framework token');
    }
    const tenant = (act.channelData?.tenant?.id ?? act.conversation?.tenantId ?? '').toLowerCase();
    const inst = candidates.find((c) => c.tenantId === tenant);
    if (!inst) throw new ForbiddenException('This tenant is not connected');
    await db.update(teamsInstallations).set({ metadata: sql`${teamsInstallations.metadata} || ${JSON.stringify({ lastActivityAt: new Date().toISOString() })}::jsonb` })
      .where(eq(teamsInstallations.workspaceId, inst.workspaceId));
    if (!inst.enabled || act.type !== 'message' || !act.id || !act.conversation?.id || !act.serviceUrl) return {};

    // Bot Framework retries unacknowledged activities: handle each activity id once.
    const redis = redisConnection();
    if ((await redis.set(`edura:teams:seen:${inst.botAppId}:${act.id.slice(0, 200)}`, '1', 'EX', SEEN_TTL_SECONDS, 'NX')) !== 'OK') return {};
    // In channels and group chats only answer when the bot is @mentioned.
    const convType = act.conversation.conversationType ?? 'personal';
    const mentioned = (act.entities ?? []).some((e) => e.type === 'mention' && e.mentioned?.id && e.mentioned.id === act.recipient?.id);
    if (convType !== 'personal' && !mentioned) return {};

    const eventId = randomUUID();
    try {
      const target = { workspaceId: inst.workspaceId, serviceUrl: ai().assertTeamsServiceUrl(act.serviceUrl), conversationId: act.conversation.id.slice(0, 500), replyToId: act.id.slice(0, 200) };
      const payload = await this.handleMessage(inst, tenant, convType, act, target);
      await ai().storeTeamsEvent(eventId, payload);
      await auditSystem(inst.workspaceId, 'teams.message', null, { direction: 'in', kind: payload.kind, eventId, conversationType: convType }, clientIp(req));
    } catch (e) {
      logger.error(`teams activity failed: ${(e as Error).message}`);
    }
    return {};
  }

  private async handleMessage(
    inst: InstallRow, tenant: string, convType: string, act: Activity,
    base: { workspaceId: string; serviceUrl: string; conversationId: string; replyToId: string },
  ): Promise<TeamsJobPayload> {
    const text = ai().teamsMentionText(act.text ?? '').slice(0, MAX_QUESTION_CHARS);
    const acting = inst.actingUserId ? await authContextFor(inst.workspaceId, inst.actingUserId) : null;
    if (!acting) return { ...base, kind: 'notice', text: 'Edura is not fully set up for Teams yet: an admin needs to choose the user the bot acts as in Settings → Integrations.' };
    if (!text) return { ...base, kind: 'notice', text: 'Ask me a question, or start with "request:" to send a request to the legal team.' };
    const who = (act.from?.name ?? 'Teams user').slice(0, 120);
    const conv = base.conversationId;

    const requestText = ai().slackIntakeRequestText(text);
    if (requestText) {
      const firstLine = requestText.split('\n')[0]!.trim();
      const row = await insertRequest({
        workspaceId: inst.workspaceId, typeId: null, title: firstLine.slice(0, 200) || 'Teams request', description: requestText,
        answers: {}, status: 'new', priority: 'normal', channel: 'api', requesterUserId: null,
        requesterName: who, requesterEmail: '',
        metadata: { source: 'teams', teams: { tenantId: tenant, conversationId: conv, activityId: base.replyToId, user: act.from?.aadObjectId ?? act.from?.id ?? null } },
      });
      try { await queueIntake(row.id, 'triage'); } catch { logger.warn(`triage could not be queued for ${row.reference}`); }
      await auditSystem(inst.workspaceId, 'intake.submit', { type: 'intake_request', id: row.id }, { reference: row.reference, channel: 'teams' });
      await publishIntake(inst.workspaceId, row.id, 'new');
      if (convType === 'channel') await redisConnection().set(requestKey(tenant, conv), row.id, 'EX', THREAD_TTL_SECONDS);
      return { ...base, kind: 'request_ack', requestId: row.id, reference: row.reference };
    }

    // A mention in the channel thread of a Teams-created request is a requester reply on that request.
    const reqId = convType === 'channel' ? await redisConnection().get(requestKey(tenant, conv)) : null;
    if (reqId) {
      const [req] = await getDb().select().from(intakeRequests)
        .where(and(eq(intakeRequests.id, reqId), eq(intakeRequests.workspaceId, inst.workspaceId))).limit(1);
      if (req && !CLOSED_STATUSES.includes(req.status)) {
        await postMessage({ requestId: req.id, authorUserId: null, authorName: req.requesterName, fromRequester: true, fromAgent: false, internal: false, body: text });
        const reopen = req.status === 'waiting_on_requester';
        await getDb().update(intakeRequests).set({ updatedAt: new Date(), ...(reopen ? { status: 'triage' as const } : {}) }).where(eq(intakeRequests.id, req.id));
        if (reopen) { try { await queueIntake(req.id, 'triage'); } catch { logger.warn(`triage could not be queued for ${req.reference}`); } }
        await notifyUsers({ workspaceId: req.workspaceId, userIds: [req.assigneeId, req.reviewerId], kind: 'intake.message', title: `${req.requesterName} replied in Teams on ${req.reference}`, body: text.slice(0, 200), link: `/intake/${req.id}` });
        await auditSystem(inst.workspaceId, 'intake.message', { type: 'intake_request', id: req.id }, { fromRequester: true, channel: 'teams', reopened: reopen });
        await publishIntake(inst.workspaceId, req.id, reopen ? 'triage' : req.status);
        return { ...base, kind: 'notice', text: `Added to **${req.reference}**.` };
      }
    }

    // A question: answered in an Edura thread owned by the acting user (one thread per Teams conversation / channel thread).
    const projectIds: string[] = [];
    for (const id of inst.defaultProjectIds ?? []) {
      if (await this.access.project(acting, id, 'view').then(() => true, () => false)) projectIds.push(id);
    }
    const context = { sources: [], projectIds, fileIds: [] };
    const db = getDb();
    const redis = redisConnection();
    const key = threadKey(tenant, conv);
    let threadId = await redis.get(key);
    if (threadId) {
      const [t] = await db.select({ id: threads.id }).from(threads)
        .where(and(eq(threads.id, threadId), eq(threads.workspaceId, inst.workspaceId), eq(threads.ownerId, acting.user.id))).limit(1);
      if (!t) threadId = null;
    }
    if (!threadId) {
      const [t] = await db.insert(threads).values({ workspaceId: inst.workspaceId, ownerId: acting.user.id, title: `Teams: ${text.slice(0, 120)}`, context }).returning({ id: threads.id });
      threadId = t!.id;
    }
    await redis.set(key, threadId, 'EX', THREAD_TTL_SECONDS);
    const [m] = await db.insert(messages).values({ threadId, role: 'user', content: text, context }).returning({ id: messages.id });
    return { ...base, kind: 'question', threadId, userMessageId: m!.id, content: text, projectIds };
  }
}
