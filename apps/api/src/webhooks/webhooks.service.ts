// Phase 6 — webhook endpoints (agent P): secrets, DTOs and the signed sender used by "Send test".
// Scheduled deliveries, retries and fan-out run in the worker (apps/worker/src/handlers/webhooks.ts), which signs
// and sends the same way.
import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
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

/** DNS lookup that re-applies the SSRF address rules at connect time (no rebinding between check and connect). */
function guardedLookup(hostname: string, options: { all?: boolean }, cb: (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void): void {
  const host = hostname.replace(/^\[|\]$/g, '');
  const resolved = isIP(host) ? Promise.resolve([host]) : lookup(host, { all: true, verbatim: true }).then((a) => a.map((x) => x.address));
  resolved.then((addresses) => {
    const allowLocal = ai().connectorLocalhostAllowed();
    for (const a of addresses) {
      const c = ai().classifyAddress(a);
      if (c === 'public' || (c === 'loopback' && allowLocal)) continue;
      throw new Error(`Webhooks cannot target ${c} network addresses`);
    }
    if (!addresses.length) throw new Error(`Could not resolve ${host}`);
    const list = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
    if (options.all) cb(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  }).catch((err: Error) => cb(err, '', 4));
}

/** POST without redirects, a 15 s timeout, and at most 2 KB of the response kept. */
export function postGuarded(url: URL, body: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      lookup: guardedLookup as never, timeout: TIMEOUT_MS,
    }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        if (size < WEBHOOK_RESPONSE_MAX_BYTES) chunks.push(c.subarray(0, WEBHOOK_RESPONSE_MAX_BYTES - size));
        size += c.length;
        if (size > 64 * 1024) res.destroy(); // enough read; don't let a receiver stream forever
      });
      const done = () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8').slice(0, WEBHOOK_RESPONSE_MAX_BYTES) });
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
    });
    req.on('timeout', () => req.destroy(new Error(`timed out after ${TIMEOUT_MS / 1000} s`)));
    req.on('error', (err) => reject(new Error(`cannot reach ${url.host}: ${(err as NodeJS.ErrnoException).code ?? err.message}`)));
    req.end(body);
  });
}
