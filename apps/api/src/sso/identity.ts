import { createHash, X509Certificate } from 'node:crypto';
import { SAML, ValidateInResponseTo, type CacheItem, type CacheProvider } from '@node-saml/node-saml';
import { and, eq, getDb, inArray, memberships, sessions, ssoConfigs, users } from '@edura/db';
import { redisConnection } from '@edura/queue';
import type { SsoCertificateInfoDTO } from '@edura/shared';

export type SsoConfigRow = typeof ssoConfigs.$inferSelect;

/** Accepted clock skew between the IdP and us when checking NotBefore / NotOnOrAfter. */
export const SAML_CLOCK_SKEW_MS = 2 * 60 * 1000;
/** How long an AuthnRequest ID (for InResponseTo) and a RelayState stay valid. */
export const SAML_REQUEST_TTL_MS = 10 * 60 * 1000;

export function apiPublicUrl(): string {
  return (process.env.API_PUBLIC_URL || 'http://localhost:4000').replace(/\/+$/, '');
}
export function webOrigin(): string {
  const first = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()).find(Boolean);
  return (first ?? 'http://localhost:3000').replace(/\/+$/, '');
}

export function spUrls(workspaceId: string) {
  const base = apiPublicUrl() + '/api';
  return {
    entityId: `${base}/sso/metadata/${workspaceId}`,
    acsUrl: `${base}/sso/acs/${workspaceId}`,
    metadataUrl: `${base}/sso/metadata/${workspaceId}`,
    loginUrl: `${base}/sso/login/${workspaceId}`,
    testUrl: `${base}/sso/login/${workspaceId}?test=1`,
  };
}
export const scimBaseUrl = (): string => apiPublicUrl() + '/api/scim/v2';

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1).trim().toLowerCase() : '';
}

/** Only same-origin relative paths are allowed as post-login destinations. */
export function safeNextPath(next: unknown): string {
  if (typeof next !== 'string') return '/';
  const n = next.trim();
  if (!n.startsWith('/') || n.startsWith('//') || n.startsWith('/\\') || /[\r\n]/.test(n) || n.length > 512) return '/';
  return n;
}

export async function loadSsoConfig(workspaceId: string): Promise<SsoConfigRow | null> {
  const [row] = await getDb().select().from(ssoConfigs).where(eq(ssoConfigs.workspaceId, workspaceId)).limit(1);
  return row ?? null;
}

// ───────────────────────── IdP certificate ─────────────────────────

/** Accepts a PEM or a bare base64 DER certificate and returns a normalised PEM. Throws on anything else. */
export function normalizeCertPem(input: string): string {
  const raw = input.trim();
  if (!raw) return '';
  if (/PRIVATE KEY/.test(raw)) throw new Error('That looks like a private key. Paste the IdP’s public X.509 signing certificate instead.');
  const body = raw
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(body)) throw new Error('The certificate must be PEM or base64 encoded');
  const pem = `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
  try {
    new X509Certificate(pem);
  } catch {
    throw new Error('The certificate could not be parsed as an X.509 certificate');
  }
  return pem;
}

export function certInfo(pem: string): SsoCertificateInfoDTO | null {
  if (!pem) return null;
  try {
    const c = new X509Certificate(pem);
    const validTo = new Date(c.validTo);
    return {
      subject: c.subject.replace(/\n/g, ', '),
      issuer: c.issuer.replace(/\n/g, ', '),
      validFrom: new Date(c.validFrom).toISOString(),
      validTo: validTo.toISOString(),
      fingerprint256: c.fingerprint256,
      expired: validTo.getTime() < Date.now(),
    };
  } catch {
    return null;
  }
}

// ───────────────────────── node-saml ─────────────────────────

/**
 * Redis-backed node-saml cache: AuthnRequest IDs (InResponseTo) and seen assertion IDs (replay),
 * namespaced per workspace. Keys are hashed; values are only timestamps.
 */
export class RedisSamlCache implements CacheProvider {
  constructor(private readonly prefix: string, private readonly ttlMs: number) {}

  private key(k: string): string {
    return this.prefix + createHash('sha256').update(k).digest('hex');
  }

  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    await redisConnection().set(this.key(key), value, 'PX', this.ttlMs);
    return { value, createdAt: Date.now() };
  }

  async getAsync(key: string): Promise<string | null> {
    return redisConnection().get(this.key(key));
  }

  async removeAsync(key: string | null): Promise<string | null> {
    if (key == null) return null;
    return redisConnection().getdel(this.key(key));
  }

  async consumeAsync(key: string): Promise<string | null> {
    return redisConnection().getdel(this.key(key));
  }

  async saveIfAbsentAsync(key: string, value: string, expiresAtMs: number): Promise<boolean> {
    const at = Math.max(Math.ceil(expiresAtMs), Date.now() + 1000);
    const ok = await redisConnection().set(this.key(key), value, 'PXAT', at, 'NX');
    return ok === 'OK';
  }
}

/** One SAML service provider per workspace; built per request from the stored config. */
export function buildSaml(cfg: SsoConfigRow): SAML {
  const sp = spUrls(cfg.workspaceId);
  return new SAML({
    entryPoint: cfg.idpSsoUrl,
    issuer: sp.entityId,
    callbackUrl: sp.acsUrl,
    audience: sp.entityId,
    idpCert: cfg.idpCertPem,
    idpIssuer: cfg.idpEntityId,
    // Every assertion must carry a valid signature from the configured certificate. A signed
    // Response alone is not enough; many IdPs sign only the assertion, so the envelope may be unsigned.
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: SAML_CLOCK_SKEW_MS,
    rejectReplayedAssertions: true,
    validateInResponseTo: ValidateInResponseTo.ifPresent,
    requestIdExpirationPeriodMs: SAML_REQUEST_TTL_MS,
    cacheProvider: new RedisSamlCache(`edura:saml:${cfg.workspaceId}:`, SAML_REQUEST_TTL_MS),
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    disableRequestedAuthnContext: true,
    signatureAlgorithm: 'sha256',
  });
}

// ───────────────────────── Per-workspace SCIM state ─────────────────────────
//
// `users` is global (one row per email) while SCIM tokens are per workspace. A workspace's IdP must
// not be able to lock a person out of *other* workspaces, so deactivation is recorded per workspace in
// `sso_configs.metadata.scim.users[userId].inactive`. `users.active` is the global flag: it is false
// exactly when every workspace the person belongs to has deactivated them.

export interface ScimUserState { externalId?: string | null; inactive?: boolean }
export interface ScimWorkspaceState { users: Record<string, ScimUserState> }

export function scimStateOf(metadata: Record<string, unknown> | null | undefined): ScimWorkspaceState {
  const scim = (metadata?.scim ?? {}) as Partial<ScimWorkspaceState>;
  const usersMap = scim.users && typeof scim.users === 'object' ? scim.users : {};
  return { users: usersMap };
}

export function isInactiveInWorkspace(metadata: Record<string, unknown> | null | undefined, userId: string): boolean {
  return scimStateOf(metadata).users[userId]?.inactive === true;
}

/** Workspace ids (from `workspaceIds`) in which the user has been deactivated by SCIM. */
export async function inactiveWorkspaceIds(userId: string, workspaceIds: string[]): Promise<Set<string>> {
  if (workspaceIds.length === 0) return new Set();
  const rows = await getDb().select({ workspaceId: ssoConfigs.workspaceId, metadata: ssoConfigs.metadata })
    .from(ssoConfigs).where(inArray(ssoConfigs.workspaceId, workspaceIds));
  return new Set(rows.filter((r) => isInactiveInWorkspace(r.metadata, userId)).map((r) => r.workspaceId));
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/**
 * Atomically edits this workspace's SCIM state for one user (row lock on sso_configs), then
 * recomputes `users.active` and, on deactivation, deletes the user's sessions in this workspace
 * (or everywhere, when the user becomes globally inactive).
 */
export async function updateScimUserState(
  workspaceId: string,
  userId: string,
  edit: (prev: ScimUserState | undefined) => ScimUserState | null,
  txIn?: Tx,
): Promise<void> {
  const work = async (tx: Tx) => {
    await tx.insert(ssoConfigs).values({ workspaceId }).onConflictDoNothing();
    const [row] = await tx.select({ metadata: ssoConfigs.metadata }).from(ssoConfigs)
      .where(eq(ssoConfigs.workspaceId, workspaceId)).for('update');
    const metadata = { ...(row?.metadata ?? {}) };
    const state = scimStateOf(metadata);
    const next = edit(state.users[userId]);
    const usersMap = { ...state.users };
    if (next === null) delete usersMap[userId];
    else usersMap[userId] = next;
    metadata.scim = { ...(metadata.scim as object | undefined), users: usersMap };
    await tx.update(ssoConfigs).set({ metadata }).where(eq(ssoConfigs.workspaceId, workspaceId));
    if (next?.inactive) {
      await tx.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.workspaceId, workspaceId)));
    }
    await recomputeUserActive(tx, userId);
  };
  if (txIn) await work(txIn);
  else await getDb().transaction(work);
}

/** users.active = false iff the user belongs to ≥1 workspace and is SCIM-deactivated in all of them. */
export async function recomputeUserActive(tx: Tx, userId: string): Promise<boolean> {
  const ms = await tx.select({ workspaceId: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, userId));
  const [u] = await tx.select({ active: users.active }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return false;
  if (ms.length === 0) return u.active;
  const ids = ms.map((m) => m.workspaceId);
  const cfgs = await tx.select({ workspaceId: ssoConfigs.workspaceId, metadata: ssoConfigs.metadata })
    .from(ssoConfigs).where(inArray(ssoConfigs.workspaceId, ids));
  const inactive = new Set(cfgs.filter((c) => isInactiveInWorkspace(c.metadata, userId)).map((c) => c.workspaceId));
  const active = !ids.every((id) => inactive.has(id));
  if (active !== u.active) {
    await tx.update(users).set({ active }).where(eq(users.id, userId));
  }
  if (!active) await tx.delete(sessions).where(eq(sessions.userId, userId));
  return active;
}
