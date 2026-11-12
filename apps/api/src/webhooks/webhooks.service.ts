// Phase 6 — webhook endpoints (agent P): secrets, DTOs and the signed sender used by "Send test".
// Scheduled deliveries, retries and fan-out run in the worker (apps/worker/src/handlers/webhooks.ts), which signs
// and sends the same way.
import { createHmac, randomBytes } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { decryptBytes, encryptBytes, type webhookDeliveries, type webhookEndpoints } from '@edura/db';
import { WEBHOOK_RESPONSE_MAX_BYTES, type WebhookDeliveryDTO, type WebhookEndpointDTO } from '@edura/shared';
import { ai, retrieval } from '../common/lazy.js';

export type EndpointRow = typeof webhookEndpoints.$inferSelect;
export type DeliveryRow = typeof webhookDeliveries.$inferSelect;
interface EndpointMeta { previousSecretEnc?: string; previousSecretUntil?: string }

/** Previous secret stays valid (signatures carry both) this long after a rotation. */
export const ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;

export const newWebhookSecret = (): string => `whsec_${randomBytes(32).toString('base64')}`;

/** Standard Webhooks signature: `v1,<base64 HMAC-SHA256(base64-decoded secret, "id.timestamp.body")>`. */
export function signStandardWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

const endpointMeta = (row: Pick<EndpointRow, 'metadata'>): EndpointMeta => (row.metadata ?? {}) as EndpointMeta;
export const isRotating = (row: Pick<EndpointRow, 'metadata'>, now = Date.now()): boolean => {
  const until = endpointMeta(row).previousSecretUntil;
  return !!until && Date.parse(until) > now && !!endpointMeta(row).previousSecretEnc;
};

export function toEndpointDTO(row: EndpointRow): WebhookEndpointDTO {
  return {
    id: row.id, url: row.url, description: row.description, events: row.events, enabled: row.enabled, status: row.status,
    failureCount: row.failureCount, lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null, rotating: isRotating(row),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDeliveryDTO(row: DeliveryRow, detail = false): WebhookDeliveryDTO {
  return {
    id: row.id, endpointId: row.endpointId, eventId: row.eventId, type: row.type, attempt: row.attempt, status: row.status,
    responseStatus: row.responseStatus, error: row.error, nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    ...(detail ? { payload: row.payload, responseBody: row.responseBody } : {}),
  };
}

export interface SendResult { ok: boolean; status: number | null; body: string; error: string | null; durationMs: number }

/** The SSRF guard for webhook URLs (scheme, credentials, private / reserved targets). 400 on failure. */
export async function assertWebhookUrl(url: string): Promise<URL> {
  try {
    return await ai().assertSafeConnectorUrl(url);
  } catch (err) {
    throw new BadRequestException(`Webhook URL not allowed: ${(err as Error).message}`);
  }
}

@Injectable()
export class WebhooksService {
  async sealSecret(workspaceId: string, secret: string): Promise<Buffer> {
    return encryptBytes(await retrieval().workspaceDataKey(workspaceId), Buffer.from(secret, 'utf8'));
  }

  async openSecret(workspaceId: string, sealed: Buffer): Promise<string> {
    return decryptBytes(await retrieval().workspaceDataKey(workspaceId), sealed).toString('utf8');
  }

  /** The signing secrets in effect: the current one, plus the previous one during a rotation overlap. */
  async secrets(row: EndpointRow): Promise<string[]> {
    const out = [await this.openSecret(row.workspaceId, row.secretEnc)];
    const m = endpointMeta(row);
    if (isRotating(row) && m.previousSecretEnc) {
      try { out.push(await this.openSecret(row.workspaceId, Buffer.from(m.previousSecretEnc, 'base64'))); } catch { /* unreadable: skip */ }
    }
    return out;
  }

  /** POSTs one signed body. Never throws: network and guard failures come back as `error`. */
  async send(row: EndpointRow, msgId: string, body: string): Promise<SendResult> {
    const started = Date.now();
    try {
      const url = await ai().assertSafeConnectorUrl(row.url);
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = (await this.secrets(row)).map((s) => signStandardWebhook(s, msgId, timestamp, body)).join(' ');
      const r = await postGuarded(url, body, {
        'content-type': 'application/json', 'user-agent': 'Edura-Webhooks/1',
        'webhook-id': msgId, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature,
      });
      const ok = r.status >= 200 && r.status < 300;
      return { ok, status: r.status, body: r.body, error: ok ? null : `HTTP ${r.status}`, durationMs: Date.now() - started };
    } catch (err) {
      return { ok: false, status: null, body: '', error: (err as Error).message.replace(/\s+/g, ' ').slice(0, 500), durationMs: Date.now() - started };
    }
  }
}

/**
 * POST without redirects, a 15 s timeout (connect and body), and at most WEBHOOK_RESPONSE_MAX_BYTES of the response
 * kept. Phase 11 — S1 (F4): the shared safeFetch (DNS checked and pinned at connect time, so no rebinding between
 * the URL check and the connect).
 */
export async function postGuarded(url: URL, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  const r = await ai().safeFetch(url.href, {
    method: 'POST', headers, body, maxRedirects: 0, timeoutMs: TIMEOUT_MS,
    maxBytes: WEBHOOK_RESPONSE_MAX_BYTES, overflow: 'truncate', label: 'Webhooks',
  });
  return { status: r.status, body: r.text().slice(0, WEBHOOK_RESPONSE_MAX_BYTES) };
}
