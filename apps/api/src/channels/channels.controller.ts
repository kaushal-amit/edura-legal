// Phase 4 — Channels admin: email inboxes (create, rotate the webhook secret, update, delete), the outbound log, status.
import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { and, channelInboxes, desc, eq, getDb, intakeRequests, inArray, outboundMessages, slackInstallations, tasks } from '@edura/db';
import {
  ChannelOutboundQuerySchema, CreateChannelInboxSchema, UpdateChannelInboxSchema,
  type ChannelInboxDTO, type ChannelInboxSecretDTO, type ChannelOutboundDTO, type ChannelStatusDTO,
  type CreateChannelInboxInput, type UpdateChannelInboxInput,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { inboxDTO, inboxMeta, inboxWebhookUrl, type InboxRow } from './channels.service.js';

function withAuth(url: string, secret: string): string {
  const u = new URL(url);
  u.username = 'edura';
  u.password = secret;
  return u.toString();
}

@Controller('channels')
@Roles('owner', 'admin')
export class ChannelsController {
  constructor(private readonly audit: AuditService) {}

  @Get('status')
  async status(@Auth() auth: AuthContext): Promise<ChannelStatusDTO> {
    const { configured } = ai().channelsEmailTransport();
    const [slack] = await getDb().select({ id: slackInstallations.workspaceId }).from(slackInstallations)
      .where(eq(slackInstallations.workspaceId, auth.workspace.id)).limit(1);
    return {
      emailTransport: ai().channelsEmailTransportName(),
      emailTransportConfigured: configured,
      emailFrom: ai().channelsEmailFrom(),
      inboundDomain: (process.env.INBOUND_EMAIL_DOMAIN ?? '').trim() || null,
      slackConfigured: !!slack,
    };
  }

  // ───────────── inboxes ─────────────

  @Get('inboxes')
  async list(@Auth() auth: AuthContext): Promise<ChannelInboxDTO[]> {
    const rows = await getDb().select().from(channelInboxes).where(eq(channelInboxes.workspaceId, auth.workspace.id)).orderBy(channelInboxes.createdAt);
    return rows.map(inboxDTO);
  }

  /** The secret is returned once; only its sha256 is stored. */
  @Post('inboxes')
  @HttpCode(201)
  async create(@Auth() auth: AuthContext, @ZBody(CreateChannelInboxSchema) body: CreateChannelInboxInput): Promise<ChannelInboxSecretDTO> {
    const secret = ai().newChannelSecret();
    const [row] = await getDb().insert(channelInboxes).values({
      workspaceId: auth.workspace.id, kind: 'email', token: ai().newChannelToken(), secretHash: ai().channelsSha256(secret),
      target: body.target, enabled: true, metadata: { address: body.address ?? null, notify: body.notify ?? true },
    }).returning();
    await this.audit.log(auth, 'channel.configure', { type: 'channel_inbox', id: row!.id }, { op: 'create', target: body.target });
    return { inbox: inboxDTO(row!), secret, webhookUrlWithAuth: withAuth(inboxWebhookUrl(row!.token), secret) };
  }

  private async inbox(auth: AuthContext, id: string): Promise<InboxRow> {
    assertUuid(id, 'Inbox');
    const [row] = await getDb().select().from(channelInboxes)
      .where(and(eq(channelInboxes.id, id), eq(channelInboxes.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Inbox not found');
    return row;
  }

  @Patch('inboxes/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateChannelInboxSchema) body: UpdateChannelInboxInput): Promise<ChannelInboxDTO> {
    const row = await this.inbox(auth, id);
    const meta = { ...inboxMeta(row) };
    if (body.address !== undefined) meta.address = body.address;
    if (body.notify !== undefined) meta.notify = body.notify;
    const [updated] = await getDb().update(channelInboxes).set({
      ...(body.target ? { target: body.target } : {}), ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      metadata: meta as Record<string, unknown>, updatedAt: new Date(),
    }).where(eq(channelInboxes.id, row.id)).returning();
    await this.audit.log(auth, 'channel.configure', { type: 'channel_inbox', id }, { op: 'update', fields: Object.keys(body) });
    return inboxDTO(updated!);
  }

  /** New webhook secret (the old one stops working at once). */
  @Post('inboxes/:id/rotate')
  @HttpCode(200)
  async rotate(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ChannelInboxSecretDTO> {
    const row = await this.inbox(auth, id);
    const secret = ai().newChannelSecret();
    const [updated] = await getDb().update(channelInboxes).set({ secretHash: ai().channelsSha256(secret), updatedAt: new Date() })
      .where(eq(channelInboxes.id, row.id)).returning();
    await this.audit.log(auth, 'channel.configure', { type: 'channel_inbox', id }, { op: 'rotate_secret' });
    return { inbox: inboxDTO(updated!), secret, webhookUrlWithAuth: withAuth(inboxWebhookUrl(updated!.token), secret) };
  }

  @Delete('inboxes/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.inbox(auth, id);
    await getDb().delete(channelInboxes).where(eq(channelInboxes.id, row.id));
    await this.audit.log(auth, 'channel.configure', { type: 'channel_inbox', id }, { op: 'delete' });
  }

  // ───────────── outbound log ─────────────

  @Get('outbound')
  async outbound(@Auth() auth: AuthContext, @ZQuery(ChannelOutboundQuerySchema) q: ReturnType<typeof ChannelOutboundQuerySchema.parse>): Promise<ChannelOutboundDTO[]> {
    const conds = [eq(outboundMessages.workspaceId, auth.workspace.id)];
    if (q.channel) conds.push(eq(outboundMessages.channel, q.channel));
    if (q.status) conds.push(eq(outboundMessages.status, q.status));
    const db = getDb();
    const rows = await db.select().from(outboundMessages).where(and(...conds)).orderBy(desc(outboundMessages.createdAt)).limit(q.limit);
    const reqIds = new Set<string>();
    const taskIds = new Set<string>();
    for (const r of rows) {
      const m = (r.metadata ?? {}) as { intakeRequestId?: string; taskId?: string };
      if (m.intakeRequestId) reqIds.add(m.intakeRequestId);
      if (m.taskId) taskIds.add(m.taskId);
    }
    const refs = new Map<string, string>();
    if (reqIds.size) {
      for (const r of await db.select({ id: intakeRequests.id, reference: intakeRequests.reference }).from(intakeRequests)
        .where(and(eq(intakeRequests.workspaceId, auth.workspace.id), inArray(intakeRequests.id, [...reqIds])))) refs.set(r.id, r.reference);
    }
    if (taskIds.size) {
      for (const t of await db.select({ id: tasks.id, title: tasks.title }).from(tasks)
        .where(and(eq(tasks.workspaceId, auth.workspace.id), inArray(tasks.id, [...taskIds])))) refs.set(t.id, `Task: ${t.title}`);
    }
    return rows.map((r) => {
      const m = (r.metadata ?? {}) as { intakeRequestId?: string; taskId?: string };
      return {
        id: r.id, channel: r.channel, to: r.to, subject: r.subject, body: r.body.slice(0, 4000), threadKey: r.threadKey, status: r.status,
        providerId: r.providerId, error: r.error,
        about: (m.intakeRequestId && refs.get(m.intakeRequestId)) || (m.taskId && refs.get(m.taskId)) || null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }
}
