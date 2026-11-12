// Phase 6 — API key format, hashing and lookup (agent P).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_KEY_PREFIX, API_KEY_RE, type ApiKeyDTO, type ApiScope } from '@edura/shared';
import type { apiKeys } from '@edura/db';

export type ApiKeyRow = typeof apiKeys.$inferSelect;

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

/** A new key: `edk_live_<8 hex>_<43 chars base64url>`. Only the sha256 is stored. */
export function generateApiKey(): { key: string; prefix: string; secretHash: string } {
  const prefix = API_KEY_PREFIX + randomBytes(4).toString('hex');
  const key = `${prefix}_${randomBytes(32).toString('base64url')}`;
  return { key, prefix, secretHash: sha256Hex(key) };
}

/** Splits `Authorization: Bearer edk_live_…` into the lookup prefix and the full key; null when it is not an API key. */
export function parseApiKey(header: unknown): { prefix: string; key: string } | null {
  if (typeof header !== 'string') return null;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return null;
  const key = m[1]!;
  const k = API_KEY_RE.exec(key);
  if (!k) return null;
  return { prefix: API_KEY_PREFIX + k[1]!, key };
}

export function hashMatches(key: string, storedHex: string): boolean {
  const a = Buffer.from(sha256Hex(key), 'hex');
  const b = Buffer.from(storedHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function keyStatus(row: Pick<ApiKeyRow, 'revokedAt' | 'expiresAt'>, now = Date.now()): ApiKeyDTO['status'] {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt && row.expiresAt.getTime() <= now) return 'expired';
  return 'active';
}

export function toApiKeyDTO(row: ApiKeyRow, creator: { id: string; name: string; email: string } | null): ApiKeyDTO {
  return {
    id: row.id, name: row.name, prefix: row.prefix, scopes: row.scopes as ApiScope[], rateLimitPerMinute: row.rateLimitPerMinute,
    createdBy: creator, createdAt: row.createdAt.toISOString(), lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null, revokedAt: row.revokedAt?.toISOString() ?? null, status: keyStatus(row),
    sensitiveExports: keySensitiveExports(row), // Phase 11 — B3
  };
}

/** Phase 11 — B3: the per-key sensitive-exports capability (granted by an admin; stored in the key's metadata). */
export function keySensitiveExports(row: Pick<ApiKeyRow, 'metadata'>): boolean {
  return (row.metadata as { sensitiveExports?: unknown } | null)?.sensitiveExports === true;
}
