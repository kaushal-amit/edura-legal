// Phase 5 — customer-managed keys: the data-key resolver registered with @edura/retrieval, and the
// configure / test / rotate / check / disable operations behind Settings → Security.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { eq, getDb, unwrapDataKey, workspaceKeys, workspaces } from '@edura/db';
import { invalidateWorkspaceDataKey, workspaceDataKey } from '@edura/retrieval';
import type { KeyConfigInput, KeyTestResultDTO, SecurityKeyDTO } from '@edura/shared';
import { openSecret, sealSecret, securityAudit, wrapWithMaster } from '../common.js';
import { KeyProviderError, keyProviderFor, type ExternalKeySettings, type KeyProvider } from './providers.js';

/**
 * Written over workspaces.wrapped_data_key once a customer key is enabled: the master-wrapped copy is
 * destroyed, so the platform cannot read the files without the customer's key (no silent fallback). It is not
 * a valid AES-GCM blob, so any code path that bypasses the resolver fails closed.
 */
// At least 28 bytes so a stray unwrap fails GCM authentication cleanly.
export const CMK_ONLY_SENTINEL = Buffer.from('edura:customer-managed-key-only:v1', 'utf8');
export const isCmkSentinel = (b: Buffer | null | undefined): boolean =>
  !!b && b.length === CMK_ONLY_SENTINEL.length && timingSafeEqual(b, CMK_ONLY_SENTINEL);

/** Reads fail with this when the customer key is revoked or unreachable. Maps to HTTP 423. */
export class KeyUnavailableError extends Error {
  readonly status = 423;
  constructor(message: string, readonly revoked: boolean) { super(message); this.name = 'KeyUnavailableError'; }
}

/** While a key is marked revoked, the provider is asked again at most this often (so restoring access recovers). */
const REVOKED_RECHECK_MS = 60_000;

type KeyRow = typeof workspaceKeys.$inferSelect;

function settingsOf(row: KeyRow): ExternalKeySettings {
  if (!row.configEnc) throw new KeyUnavailableError('The customer-managed key is configured without connection settings.', false);
  return openSecret<ExternalKeySettings>(row.configEnc);
}

async function markStatus(row: KeyRow, status: 'active' | 'revoked' | 'error', error: string | null): Promise<void> {
  await getDb().update(workspaceKeys).set({ status, error, lastCheckedAt: new Date(), updatedAt: new Date() })
    .where(eq(workspaceKeys.workspaceId, row.workspaceId));
  if (status === 'revoked' && row.status !== 'revoked') {
    await securityAudit(row.workspaceId, null, 'security.key_revoke', { type: 'workspace_key', id: row.workspaceId }, {
      detected: true, provider: row.provider, keyRef: row.keyRef, reason: (error ?? '').slice(0, 300),
    });
  }
}

const revokedMessage = (provider: string) =>
  `This workspace's files are encrypted with a customer-managed key (${provider === 'aws_kms' ? 'AWS KMS' : 'Vault Transit'}) that has been revoked or disabled. Files cannot be read until your key administrator restores access.`;
const unreachableMessage = (provider: string, why: string) =>
  `The customer-managed key (${provider === 'aws_kms' ? 'AWS KMS' : 'Vault Transit'}) could not be reached, so files cannot be decrypted right now: ${why}`;

/**
 * The resolver for `setDataKeyResolver`. Local workspaces: unwraps the master-wrapped key here (so the key is
 * cached for 5 minutes, not forever, and a customer key enabled in another process takes effect everywhere within
 * minutes). Customer-key workspaces: unwraps at the provider, or throws KeyUnavailableError. Never falls back.
 */
export async function resolveWorkspaceDataKey(workspaceId: string, wrappedFromColumn: Buffer): Promise<Buffer | null> {
  const [row] = await getDb().select().from(workspaceKeys).where(eq(workspaceKeys.workspaceId, workspaceId)).limit(1);
  if (!row || row.provider === 'local') {
    if (isCmkSentinel(wrappedFromColumn)) throw new KeyUnavailableError('This workspace requires a customer-managed key, but none is configured.', true);
    return unwrapDataKey(wrappedFromColumn);
  }
  if (!row.wrappedByCustomerKey) throw new KeyUnavailableError('The customer-managed key has no wrapped data key.', false);
  if (row.status === 'revoked' && row.lastCheckedAt && Date.now() - row.lastCheckedAt.getTime() < REVOKED_RECHECK_MS) {
    throw new KeyUnavailableError(revokedMessage(row.provider), true);
  }
  try {
    const key = await keyProviderFor(settingsOf(row)).unwrap(row.wrappedByCustomerKey, workspaceId);
    if (key.length !== 32) throw new KeyProviderError('the provider returned a key of the wrong length', false);
    if (row.status !== 'active') await markStatus(row, 'active', null);
    return key;
  } catch (err) {
    if (err instanceof KeyUnavailableError) throw err;
    const e = err as Error & { revoked?: boolean };
    const revoked = err instanceof KeyProviderError ? err.revoked : false;
    await markStatus(row, revoked ? 'revoked' : 'error', e.message.slice(0, 500));
    throw new KeyUnavailableError(revoked ? revokedMessage(row.provider) : unreachableMessage(row.provider, e.message), revoked);
  }
}

function toSettings(input: KeyConfigInput): ExternalKeySettings {
  return input.provider === 'vault_transit'
    ? { provider: 'vault_transit', address: input.address, token: input.token, keyName: input.keyName, mount: input.mount || undefined, namespace: input.namespace || undefined }
    : { provider: 'aws_kms', region: input.region, keyId: input.keyId, accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey, sessionToken: input.sessionToken || undefined, endpoint: input.endpoint || undefined };
}

async function roundTrip(p: KeyProvider, context: string, plain: Buffer): Promise<string> {
  const wrapped = await p.wrap(plain, context);
  const back = await p.unwrap(wrapped, context);
  if (back.length !== plain.length || !timingSafeEqual(back, plain)) throw new KeyProviderError('round trip returned different bytes', false);
  return wrapped;
}

/** Wrap + unwrap random bytes at the provider without saving anything. */
export async function testKeyConfig(workspaceId: string, input: KeyConfigInput): Promise<KeyTestResultDTO> {
  const t0 = Date.now();
  const provider = keyProviderFor(toSettings(input)); // throws SecurityConfigError (400) for bad endpoints
  try {
    await roundTrip(provider, workspaceId, randomBytes(32));
    return { ok: true, latencyMs: Date.now() - t0, error: null };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - t0, error: (err as Error).message };
  }
}

/**
 * Enables (or replaces) the customer key: round-trips the current data key through the provider, stores the
 * customer-wrapped copy and destroys the master-wrapped one. Files are not re-encrypted.
 */
export async function enableCustomerKey(workspaceId: string, input: KeyConfigInput): Promise<void> {
  const settings = toSettings(input);
  const provider = keyProviderFor(settings);
  invalidateWorkspaceDataKey(workspaceId);
  const dek = await workspaceDataKey(workspaceId); // throws if the current key is unavailable
  const wrapped = await roundTrip(provider, workspaceId, dek);
  const now = new Date();
  await getDb().transaction(async (tx) => {
    await tx.insert(workspaceKeys).values({
      workspaceId, provider: settings.provider, keyRef: provider.keyRef, configEnc: sealSecret(settings), wrappedByCustomerKey: wrapped,
      status: 'active', error: null, lastCheckedAt: now, rotatedAt: null, metadata: { configuredAt: now.toISOString() },
    }).onConflictDoUpdate({
      target: workspaceKeys.workspaceId,
      set: { provider: settings.provider, keyRef: provider.keyRef, configEnc: sealSecret(settings), wrappedByCustomerKey: wrapped, status: 'active', error: null, lastCheckedAt: now, rotatedAt: null, metadata: { configuredAt: now.toISOString() }, updatedAt: now },
    });
    await tx.update(workspaces).set({ wrappedDataKey: CMK_ONLY_SENTINEL }).where(eq(workspaces.id, workspaceId));
  });
  invalidateWorkspaceDataKey(workspaceId);
}

async function activeRow(workspaceId: string): Promise<KeyRow> {
  const [row] = await getDb().select().from(workspaceKeys).where(eq(workspaceKeys.workspaceId, workspaceId)).limit(1);
  if (!row || row.provider === 'local') throw new KeyUnavailableError('No customer-managed key is configured.', false);
  return row;
}

/**
 * Rotation re-wraps the data key (no file re-encryption): with the provider's newest key version (Vault rewrap,
 * KMS ReEncrypt), or under a different key at the same provider when `newKeyRef` is given.
 */
export async function rotateCustomerKey(workspaceId: string, newKeyRef?: string): Promise<void> {
  const row = await activeRow(workspaceId);
  const settings = settingsOf(row);
  const current = keyProviderFor(settings);
  let wrapped: string;
  let next = settings;
  try {
    if (newKeyRef && newKeyRef !== current.keyRef) {
      next = settings.provider === 'vault_transit' ? { ...settings, keyName: newKeyRef } : { ...settings, keyId: newKeyRef };
      const dek = await current.unwrap(row.wrappedByCustomerKey ?? '', workspaceId);
      wrapped = await keyProviderFor(next).wrap(dek, workspaceId);
    } else {
      wrapped = await current.rewrap(row.wrappedByCustomerKey ?? '', workspaceId);
    }
    const check = await keyProviderFor(next).unwrap(wrapped, workspaceId);
    if (check.length !== 32) throw new KeyProviderError('re-wrapped key failed verification', false);
  } catch (err) {
    if (err instanceof KeyProviderError) await markStatus(row, err.revoked ? 'revoked' : 'error', err.message.slice(0, 500));
    throw err;
  }
  const now = new Date();
  await getDb().update(workspaceKeys).set({
    keyRef: keyProviderFor(next).keyRef, configEnc: sealSecret(next), wrappedByCustomerKey: wrapped, status: 'active', error: null,
    rotatedAt: now, lastCheckedAt: now, updatedAt: now,
  }).where(eq(workspaceKeys.workspaceId, workspaceId));
  invalidateWorkspaceDataKey(workspaceId);
}

/** Asks the provider now (unwrap) and records the status. */
export async function checkCustomerKey(workspaceId: string): Promise<SecurityKeyDTO> {
  const [row] = await getDb().select().from(workspaceKeys).where(eq(workspaceKeys.workspaceId, workspaceId)).limit(1);
  if (row && row.provider !== 'local' && row.wrappedByCustomerKey) {
    try {
      await keyProviderFor(settingsOf(row)).unwrap(row.wrappedByCustomerKey, workspaceId);
      await markStatus(row, 'active', null);
    } catch (err) {
      const revoked = err instanceof KeyProviderError && err.revoked;
      await markStatus(row, revoked ? 'revoked' : 'error', (err as Error).message.slice(0, 500));
    }
    invalidateWorkspaceDataKey(workspaceId);
  }
  return getKeyStatus(workspaceId);
}

/** Back to the platform master key: needs the customer key to still work (the data key is unwrapped once). */
export async function disableCustomerKey(workspaceId: string): Promise<void> {
  const row = await activeRow(workspaceId);
  let dek: Buffer;
  try {
    dek = await keyProviderFor(settingsOf(row)).unwrap(row.wrappedByCustomerKey ?? '', workspaceId);
  } catch (err) {
    if (err instanceof KeyProviderError) await markStatus(row, err.revoked ? 'revoked' : 'error', err.message.slice(0, 500));
    throw new KeyUnavailableError(`The customer key must be reachable to switch back to the platform key: ${(err as Error).message}`, err instanceof KeyProviderError && err.revoked);
  }
  await getDb().transaction(async (tx) => {
    await tx.update(workspaces).set({ wrappedDataKey: wrapWithMaster(dek) }).where(eq(workspaces.id, workspaceId));
    await tx.delete(workspaceKeys).where(eq(workspaceKeys.workspaceId, workspaceId));
  });
  invalidateWorkspaceDataKey(workspaceId);
}

export async function getKeyStatus(workspaceId: string): Promise<SecurityKeyDTO> {
  const [row] = await getDb().select().from(workspaceKeys).where(eq(workspaceKeys.workspaceId, workspaceId)).limit(1);
  if (!row || row.provider === 'local') {
    return {
      provider: 'local', keyRef: null, status: 'active', error: null, lastCheckedAt: null, rotatedAt: null, configuredAt: null, details: {},
      custody: 'Edura holds the key: your data key is wrapped by the platform master key.',
    };
  }
  let details: Record<string, string> = {};
  try { details = keyProviderFor(settingsOf(row)).describe(); } catch { /* unreadable settings */ }
  return {
    provider: row.provider === 'azure_kv' ? 'local' : row.provider,
    keyRef: row.keyRef,
    status: row.status,
    error: row.error,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
    configuredAt: typeof row.metadata?.configuredAt === 'string' ? row.metadata.configuredAt : row.createdAt.toISOString(),
    details,
    custody: `You hold the key: your data key is wrapped by your ${row.provider === 'aws_kms' ? 'AWS KMS' : 'Vault Transit'} key and Edura keeps no other copy. Revoking it makes the workspace's files unreadable.`,
  };
}

/** Periodic health check of every customer key (worker tick). Returns how many were checked. */
export async function checkAllCustomerKeys(olderThanMs = 10 * 60_000): Promise<number> {
  const rows = await getDb().select().from(workspaceKeys);
  let n = 0;
  for (const row of rows) {
    if (row.provider === 'local' || !row.wrappedByCustomerKey) continue;
    if (row.lastCheckedAt && Date.now() - row.lastCheckedAt.getTime() < olderThanMs) continue;
    n++;
    try {
      await keyProviderFor(settingsOf(row)).unwrap(row.wrappedByCustomerKey, row.workspaceId);
      if (row.status !== 'active') { await markStatus(row, 'active', null); invalidateWorkspaceDataKey(row.workspaceId); }
      else await getDb().update(workspaceKeys).set({ lastCheckedAt: new Date() }).where(eq(workspaceKeys.workspaceId, row.workspaceId));
    } catch (err) {
      const revoked = err instanceof KeyProviderError && err.revoked;
      await markStatus(row, revoked ? 'revoked' : 'error', (err as Error).message.slice(0, 500));
      invalidateWorkspaceDataKey(row.workspaceId);
    }
  }
  return n;
}
