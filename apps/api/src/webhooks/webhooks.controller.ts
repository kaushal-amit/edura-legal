// Phase 6 — Settings → Webhooks (owners and admins): endpoints, test send, delivery log, replay, secret rotation.
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, count, desc, eq, getDb, sql, webhookDeliveries, webhookEndpoints } from '@edura/db';
import { enqueueWebhooks } from '@edura/queue';
import {
  CreateWebhookEndpointSchema, UpdateWebhookEndpointSchema, WEBHOOK_TEST_EVENT, WebhookDeliveryQuerySchema,
  type V1EventDTO, type WebhookDeliveryDTO, type WebhookDeliveryPageDTO, type WebhookEndpointDTO, type WebhookSecretDTO, type WebhookTestResultDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  assertWebhookUrl, newWebhookSecret, ROTATION_OVERLAP_MS, toDeliveryDTO, toEndpointDTO, WebhooksService, type EndpointRow,
} from './webhooks.service.js';
import { Feature } from '../common/features.js';

const MAX_ENDPOINTS = 20;
const RES = (id: string) => ({ type: 'webhook_endpoint', id });
const host = (url: string) => { try { return new URL(url).host; } catch { return ''; } };

const encodeCursor = (ts: string, id: string) => Buffer.from(`${ts}|${id}`, 'utf8').toString('base64url');
function decodeCursor(raw: string): { ts: string; id: string } {
  const [ts, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  if (!ts || !id || !/^\d{4}-\d{2}-\d{2}[ T][\d:.]+(Z|[+-]\d{2}(:?\d{2})?)?$/.test(ts) || !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Invalid cursor');
  return { ts, id };
}

@Feature('public_api')
@Controller('webhooks')
@Roles('owner', 'admin')
export class WebhooksController {
  constructor(private readonly svc: WebhooksService, private readonly audit: AuditService) {}

  private async endpoint(auth: AuthContext, id: string): Promise<EndpointRow> {
    assertUuid(id, 'Webhook endpoint');
    const [row] = await getDb().select().from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Webhook endpoint not found');
    return row;
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<WebhookEndpointDTO[]> {
    const rows = await getDb().select().from(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, auth.workspace.id)).orderBy(desc(webhookEndpoints.createdAt));
    return rows.map(toEndpointDTO);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateWebhookEndpointSchema) body: z.infer<typeof CreateWebhookEndpointSchema>): Promise<WebhookSecretDTO> {
    await assertWebhookUrl(body.url);
    const [n] = await getDb().select({ n: count() }).from(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, auth.workspace.id));
    if ((n?.n ?? 0) >= MAX_ENDPOINTS) throw new BadRequestException(`A workspace can have at most ${MAX_ENDPOINTS} webhook endpoints`);
    const secret = newWebhookSecret();
    const events = body.events.includes('*') ? ['*'] : [...new Set(body.events)];
    const [row] = await getDb().insert(webhookEndpoints).values({
      workspaceId: auth.workspace.id, createdBy: auth.user.id, url: body.url, description: body.description,
      secretEnc: await this.svc.sealSecret(auth.workspace.id, secret), events, enabled: body.enabled, status: body.enabled ? 'active' : 'disabled',
    }).returning();
    await this.audit.log(auth, 'webhook.create', RES(row!.id), { host: host(body.url), events });
    return { endpoint: toEndpointDTO(row!), secret };
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WebhookEndpointDTO> {
    return toEndpointDTO(await this.endpoint(auth, id));
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateWebhookEndpointSchema) body: z.infer<typeof UpdateWebhookEndpointSchema>): Promise<WebhookEndpointDTO> {
    const row = await this.endpoint(auth, id);
    if (body.url !== undefined && body.url !== row.url) await assertWebhookUrl(body.url);
    const patch: Partial<EndpointRow> = { updatedAt: new Date() };
    if (body.url !== undefined) patch.url = body.url;
    if (body.description !== undefined) patch.description = body.description;
    if (body.events !== undefined) patch.events = body.events.includes('*') ? ['*'] : [...new Set(body.events)];
    if (body.enabled !== undefined) {
      patch.enabled = body.enabled;
      // Re-enabling starts clean; disabling stops new deliveries (pending ones are marked dead by the worker).
      patch.status = body.enabled ? 'active' : 'disabled';
      if (body.enabled) patch.failureCount = 0;
    }
    const [updated] = await getDb().update(webhookEndpoints).set(patch).where(eq(webhookEndpoints.id, id)).returning();
    await this.audit.log(auth, 'webhook.update', RES(id), { fields: Object.keys(body), ...(patch.url ? { host: host(patch.url) } : {}) });
    return toEndpointDTO(updated!);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.endpoint(auth, id);
    await getDb().delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    await this.audit.log(auth, 'webhook.delete', RES(id), { host: host(row.url) });
  }

  /** New signing secret; the previous one stays valid for 24 hours (deliveries carry both signatures). */
  @Post(':id/rotate-secret')
  @HttpCode(200)
  async rotate(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WebhookSecretDTO> {
    const row = await this.endpoint(auth, id);
    const secret = newWebhookSecret();
    const metadata = {
      ...(row.metadata ?? {}),
      previousSecretEnc: row.secretEnc.toString('base64'),
      previousSecretUntil: new Date(Date.now() + ROTATION_OVERLAP_MS).toISOString(),
    };
    const [updated] = await getDb().update(webhookEndpoints)
      .set({ secretEnc: await this.svc.sealSecret(auth.workspace.id, secret), metadata, updatedAt: new Date() })
      .where(eq(webhookEndpoints.id, id)).returning();
    await this.audit.log(auth, 'webhook.rotate_secret', RES(id), { overlapHours: ROTATION_OVERLAP_MS / 3_600_000 });
    return { endpoint: toEndpointDTO(updated!), secret };
  }

  /** Sends a signed `webhook.test` event right now and reports the result (recorded in the delivery log). */
  @Post(':id/test')
  @HttpCode(200)
  async test(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WebhookTestResultDTO> {
    const row = await this.endpoint(auth, id);
    const deliveryId = randomUUID();
    const payload: V1EventDTO = {
      id: deliveryId, type: WEBHOOK_TEST_EVENT, timestamp: new Date().toISOString(), workspaceId: auth.workspace.id,
      resource: { type: 'webhook_endpoint', id: row.id }, data: { message: 'Test event from Edura Legal', sentBy: auth.user.email },
    };
    const db = getDb();
    await db.insert(webhookDeliveries).values({
      id: deliveryId, workspaceId: auth.workspace.id, endpointId: row.id, eventId: null, type: WEBHOOK_TEST_EVENT,
      payload: payload as unknown as Record<string, unknown>, status: 'pending', attempt: 0, metadata: { test: true },
    });
    const r = await this.svc.send(row, deliveryId, JSON.stringify(payload));
    const now = new Date();
    const [delivery] = await db.update(webhookDeliveries).set({
      attempt: 1, status: r.ok ? 'delivered' : 'failed', responseStatus: r.status, responseBody: r.body || null, error: r.error,
      deliveredAt: r.ok ? now : null, nextAttemptAt: null, updatedAt: now,
    }).where(eq(webhookDeliveries.id, deliveryId)).returning();
    if (r.ok) {
      await db.update(webhookEndpoints).set({
        lastDeliveryAt: now, failureCount: 0, ...(row.enabled ? { status: 'active' as const } : {}),
      }).where(eq(webhookEndpoints.id, row.id));
    }
    await this.audit.log(auth, 'webhook.test', RES(id), { ok: r.ok, status: r.status });
    return { ok: r.ok, status: r.status, durationMs: r.durationMs, error: r.error, delivery: toDeliveryDTO(delivery!) };
  }

  @Get(':id/deliveries')
  async deliveries(@Auth() auth: AuthContext, @Param('id') id: string, @ZQuery(WebhookDeliveryQuerySchema) q: z.infer<typeof WebhookDeliveryQuerySchema>): Promise<WebhookDeliveryPageDTO> {
    await this.endpoint(auth, id);
    const conds = [eq(webhookDeliveries.endpointId, id)];
    if (q.status) conds.push(eq(webhookDeliveries.status, q.status));
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      conds.push(sql`(${webhookDeliveries.createdAt} < ${c.ts}::timestamptz or (${webhookDeliveries.createdAt} = ${c.ts}::timestamptz and ${webhookDeliveries.id}::text < ${c.id}))`);
    }
    const rows = await getDb().select({ d: webhookDeliveries, ts: sql<string>`${webhookDeliveries.createdAt}::text` }).from(webhookDeliveries)
      .where(and(...conds)).orderBy(desc(webhookDeliveries.createdAt), desc(sql`${webhookDeliveries.id}::text`)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map((r) => toDeliveryDTO(r.d)), nextCursor: rows.length > q.limit && last ? encodeCursor(last.ts, last.d.id) : null };
  }

  @Get('deliveries/:deliveryId')
  async delivery(@Auth() auth: AuthContext, @Param('deliveryId') deliveryId: string): Promise<WebhookDeliveryDTO> {
    assertUuid(deliveryId, 'Delivery');
    const [row] = await getDb().select().from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.id, deliveryId), eq(webhookDeliveries.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Delivery not found');
    return toDeliveryDTO(row, true);
  }

  /** Queues a fresh delivery of the same payload (same webhook-id, so receivers can de-duplicate). */
  @Post('deliveries/:deliveryId/replay')
  @HttpCode(202)
  async replay(@Auth() auth: AuthContext, @Param('deliveryId') deliveryId: string): Promise<WebhookDeliveryDTO> {
    assertUuid(deliveryId, 'Delivery');
    const db = getDb();
    const [row] = await db.select().from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.id, deliveryId), eq(webhookDeliveries.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Delivery not found');
    const endpoint = await this.endpoint(auth, row.endpointId);
    if (!endpoint.enabled) throw new ConflictException('Enable the endpoint before replaying deliveries');
    if (row.status === 'pending') throw new ConflictException('This delivery is still pending');
    const [copy] = await db.insert(webhookDeliveries).values({
      workspaceId: auth.workspace.id, endpointId: row.endpointId, eventId: row.eventId, type: row.type, payload: row.payload,
      status: 'pending', attempt: 0, nextAttemptAt: new Date(),
      metadata: { replayOf: row.id, msgId: (row.metadata as { msgId?: string } | null)?.msgId ?? row.eventId ?? row.id },
    }).returning();
    await enqueueWebhooks({ action: 'deliver', deliveryId: copy!.id });
    await this.audit.log(auth, 'webhook.replay', RES(row.endpointId), { deliveryId: row.id, newDeliveryId: copy!.id, type: row.type });
    return toDeliveryDTO(copy!);
  }
}
