// Phase 5 — security helpers shared by keys, SIEM, DLP and usage limits.
import { auditEvents, decryptBytes, encryptBytes, getDb, loadEnv } from '@edura/db';
import type { AuditAction } from '@edura/shared';

/**
 * Secrets that must stay readable when the workspace data key is not (KMS connection settings, SIEM tokens)
 * are encrypted with the platform master key (MASTER_KEY_HEX), AES-256-GCM, base64.
 */
function masterKey(): Buffer {
  loadEnv();
  const hex = process.env.MASTER_KEY_HEX ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('MASTER_KEY_HEX must be 64 hex chars');
  return Buffer.from(hex, 'hex');
}
/** The same format as `newWrappedDataKey()` in @edura/db: the data key wrapped by the master key. */
export function wrapWithMaster(dek: Buffer): Buffer {
  return encryptBytes(masterKey(), dek);
}
export function sealSecret(value: unknown): string {
  return encryptBytes(masterKey(), Buffer.from(JSON.stringify(value), 'utf8')).toString('base64');
}
export function openSecret<T = unknown>(sealed: string): T {
  return JSON.parse(decryptBytes(masterKey(), Buffer.from(sealed, 'base64')).toString('utf8')) as T;
}

/** Writes an audit row from library code (workers, hooks). Never throws. */
export async function securityAudit(
  workspaceId: string, userId: string | null, action: AuditAction, resource: { type: string; id: string } | null, metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await getDb().insert(auditEvents).values({
      workspaceId, userId: userId ?? null, action, resourceType: resource?.type ?? null, resourceId: resource?.id ?? null, metadata, ip: null,
    });
  } catch (err) {
    console.warn(`[security] failed to write audit ${action}:`, err instanceof Error ? err.message : err);
  }
}

/** Thrown for configuration problems the admin can fix (bad endpoint, http in production…). Maps to 400. */
export class SecurityConfigError extends Error {
  readonly status = 400;
  constructor(message: string) { super(message); this.name = 'SecurityConfigError'; }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
/**
 * Outbound endpoints (Vault, KMS, SIEM) must be https, except loopback (development, tests) or when
 * SECURITY_ALLOW_HTTP=true. Credentials are never put in URLs.
 */
export function assertEndpoint(raw: string, what: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new SecurityConfigError(`${what}: not a valid URL`); }
  if (u.username || u.password) throw new SecurityConfigError(`${what}: put credentials in the secret field, not the URL`);
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && (LOCAL_HOSTS.has(u.hostname) || process.env.SECURITY_ALLOW_HTTP === 'true')) return u;
  throw new SecurityConfigError(`${what}: must use https`);
}

export interface HttpResult { status: number; text: string; json: unknown }
/** fetch with a timeout; never throws for HTTP status, only for network errors (message without secrets). */
export async function httpRequest(url: string, init: RequestInit & { timeoutMs?: number }): Promise<HttpResult> {
  const { timeoutMs = 15_000, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, { ...rest, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    const why = e.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : (e.cause?.code ?? e.message);
    throw new Error(`cannot reach ${new URL(url).host}: ${why}`);
  }
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, text, json };
}

/** A short, secret-free description of an error body for status displays. */
export function describeHttpError(r: HttpResult): string {
  const j = r.json as Record<string, unknown> | null;
  const msg = j && (Array.isArray(j.errors) ? (j.errors as unknown[]).map(String).join('; ')
    : (j.message ?? j.Message ?? j.error_description ?? j.text ?? (typeof j.error === 'string' ? j.error : (j.error as Record<string, unknown> | undefined)?.message)));
  return `HTTP ${r.status}${msg ? `: ${String(msg).slice(0, 300)}` : ''}`;
}
