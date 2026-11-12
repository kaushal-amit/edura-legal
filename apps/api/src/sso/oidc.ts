// Phase 8 — S (G21): OpenID Connect sign-in alongside SAML. Authorisation-code flow with PKCE (S256), discovery,
// ID-token verification with node:crypto (RS/PS/ES 256-512; never "none" or HMAC), JIT provisioning and the
// same email-domain rules as SAML.
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify, constants as cryptoConstants, type JsonWebKey } from 'node:crypto';
import { and, eq, getDb, inArray, memberships, oidcConfigs, sql, users } from '@edura/db';
import { redisConnection } from '@edura/queue';
import type { SsoDiscoverDTO, WorkspaceRole } from '@edura/shared';
import { ai } from '../common/lazy.js';
import { apiPublicUrl, recomputeUserActive, webOrigin } from './identity.js';

export type OidcConfigRow = typeof oidcConfigs.$inferSelect;

export const OIDC_STATE_TTL_MS = 10 * 60 * 1000;
const STATE_PREFIX = 'edura:oidc:state:';

export function oidcUrls(workspaceId: string) {
  const base = apiPublicUrl() + '/api/sso/oidc';
  return {
    redirectUri: `${base}/callback`,
    loginUrl: `${base}/login/${workspaceId}`,
    testUrl: `${base}/login/${workspaceId}?test=1`,
  };
}

export async function loadOidcConfig(workspaceId: string): Promise<OidcConfigRow | null> {
  const [row] = await getDb().select().from(oidcConfigs).where(eq(oidcConfigs.workspaceId, workspaceId)).limit(1);
  return row ?? null;
}

/** Workspaces (of those given) whose enabled, enforced OIDC config claims domains: workspaceId → domains. */
export async function oidcEnforcedDomains(workspaceIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!workspaceIds.length) return out;
  const rows = await getDb().select({ ws: oidcConfigs.workspaceId, domains: oidcConfigs.emailDomains }).from(oidcConfigs)
    .where(and(inArray(oidcConfigs.workspaceId, workspaceIds), eq(oidcConfigs.enabled, true), eq(oidcConfigs.enforced, true)));
  for (const r of rows) out.set(r.ws, r.domains ?? []);
  return out;
}

/** Home-realm discovery for OIDC (used when no SAML config claims the domain). Same ambiguity rule as SAML. */
export async function oidcDiscoverUrl(email: string, domain: string): Promise<SsoDiscoverDTO> {
  const db = getDb();
  const configs = await db.select({ workspaceId: oidcConfigs.workspaceId }).from(oidcConfigs)
    .where(and(eq(oidcConfigs.enabled, true), sql`${oidcConfigs.emailDomains} @> ${JSON.stringify([domain])}::jsonb`));
  let candidates = configs.map((c) => c.workspaceId);
  if (candidates.length > 1) {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
    const mine = user
      ? await db.select({ workspaceId: memberships.workspaceId }).from(memberships)
        .where(and(eq(memberships.userId, user.id), inArray(memberships.workspaceId, candidates)))
      : [];
    candidates = mine.map((m) => m.workspaceId);
  }
  if (candidates.length !== 1) return { ssoUrl: null };
  return { ssoUrl: oidcUrls(candidates[0]!).loginUrl };
}

// ───────────────────────── Discovery and keys ─────────────────────────

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
  code_challenge_methods_supported?: string[];
  /** RP-initiated logout (OpenID Connect RP-Initiated Logout 1.0), when the provider supports it. */
  end_session_endpoint?: string;
}

export class OidcError extends Error {
  constructor(readonly code: 'not_configured' | 'invalid_response' | 'no_email' | 'server_error', message: string) {
    super(message);
    this.name = 'OidcError';
  }
}

const discoveryCache = new Map<string, { at: number; doc: OidcDiscovery }>();
const jwksCache = new Map<string, { at: number; keys: JsonWebKey[] }>();
const CACHE_MS = 10 * 60 * 1000;

/**
 * fetch for IdP endpoints (the issuer and discovery URL are typed by a workspace admin). Phase 11 — S1 (F4): the
 * shared safeFetch: https only (http://localhost in development), DNS checked and pinned at connect time, no
 * redirects, 10 s including the body, 1 MB cap.
 */
async function idpFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  let r;
  try {
    r = await ai().safeFetch(url, { ...init, maxRedirects: 0, timeoutMs: 10_000, maxBytes: 1024 * 1024, label: 'Identity providers' });
  } catch (err) {
    if (err instanceof ai().UnsafeUrlError) throw new OidcError('not_configured', `Identity provider URL refused: ${(err as Error).message}`);
    throw err;
  }
  const noBody = r.status === 204 || r.status === 205 || r.status === 304;
  return new Response(noBody ? null : Buffer.from(r.body), { status: r.status, statusText: r.statusText, headers: r.headers });
}

export function discoveryUrlOf(cfg: Pick<OidcConfigRow, 'issuer' | 'discoveryUrl'>): string {
  if (cfg.discoveryUrl) return cfg.discoveryUrl;
  return `${cfg.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
}

export async function oidcDiscovery(cfg: Pick<OidcConfigRow, 'issuer' | 'discoveryUrl'>, fresh = false): Promise<OidcDiscovery> {
  const url = discoveryUrlOf(cfg);
  const hit = discoveryCache.get(url);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.doc;
  const res = await idpFetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new OidcError('not_configured', `Discovery document returned HTTP ${res.status}`);
  const doc = await res.json() as OidcDiscovery;
  for (const k of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof doc[k] !== 'string' || !doc[k]) throw new OidcError('not_configured', `Discovery document has no ${k}`);
  }
  if (cfg.issuer && doc.issuer.replace(/\/+$/, '') !== cfg.issuer.replace(/\/+$/, '')) {
    throw new OidcError('not_configured', 'The discovery document’s issuer does not match the configured issuer');
  }
  discoveryCache.set(url, { at: Date.now(), doc });
  return doc;
}

async function jwks(uri: string, fresh = false): Promise<JsonWebKey[]> {
  const hit = jwksCache.get(uri);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.keys;
  const res = await idpFetch(uri, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new OidcError('server_error', `JWKS returned HTTP ${res.status}`);
  const body = await res.json() as { keys?: JsonWebKey[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(uri, { at: Date.now(), keys });
  return keys;
}

export function clearOidcCachesForTesting(): void {
  discoveryCache.clear();
  jwksCache.clear();
}

// ───────────────────────── PKCE and state ─────────────────────────

export interface OidcState { ws: string; next: string; test: boolean; nonce: string; verifier: string }

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function saveState(s: OidcState): Promise<string> {
  const key = randomBytes(24).toString('base64url');
  await redisConnection().set(STATE_PREFIX + key, JSON.stringify(s), 'PX', OIDC_STATE_TTL_MS);
  return key;
}

/** One-time: consumed whether or not the callback succeeds. */
export async function takeState(key: string): Promise<OidcState | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return null;
  const raw = await redisConnection().getdel(STATE_PREFIX + key);
  if (!raw) return null;
  try { return JSON.parse(raw) as OidcState; } catch { return null; }
}

// ───────────────────────── ID token ─────────────────────────

const ALGS: Record<string, { hash: string; kind: 'rsa' | 'pss' | 'ec' }> = {
  RS256: { hash: 'sha256', kind: 'rsa' }, RS384: { hash: 'sha384', kind: 'rsa' }, RS512: { hash: 'sha512', kind: 'rsa' },
  PS256: { hash: 'sha256', kind: 'pss' }, PS384: { hash: 'sha384', kind: 'pss' }, PS512: { hash: 'sha512', kind: 'pss' },
  ES256: { hash: 'sha256', kind: 'ec' }, ES384: { hash: 'sha384', kind: 'ec' }, ES512: { hash: 'sha512', kind: 'ec' },
};

export interface IdTokenClaims {
  iss: string; sub: string; aud: string | string[]; exp: number; iat?: number; nonce?: string; azp?: string;
  email?: string; email_verified?: boolean | string; name?: string; given_name?: string; family_name?: string; preferred_username?: string;
}

const CLOCK_SKEW_S = 120;

/** Verifies an ID token's signature (JWKS), issuer, audience, expiry and nonce. Throws OidcError('invalid_response'). */
export async function verifyIdToken(idToken: string, opts: { jwksUri: string; issuer: string; clientId: string; nonce: string; now?: number }): Promise<IdTokenClaims> {
  const bad = (why: string) => new OidcError('invalid_response', `ID token rejected: ${why}`);
  const parts = idToken.split('.');
  if (parts.length !== 3) throw bad('malformed');
  let header: { alg?: string; kid?: string };
  let claims: IdTokenClaims;
  try {
    header = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch { throw bad('malformed'); }
  const alg = ALGS[header.alg ?? ''];
  if (!alg) throw bad(`unsupported algorithm ${String(header.alg)}`);
  const pick = (keys: JsonWebKey[]) => keys.filter((k) => (!header.kid || (k as { kid?: string }).kid === header.kid)
    && (!(k as { use?: string }).use || (k as { use?: string }).use === 'sig')
    && (alg.kind === 'ec' ? k.kty === 'EC' : k.kty === 'RSA'));
  let candidates = pick(await jwks(opts.jwksUri));
  if (!candidates.length) candidates = pick(await jwks(opts.jwksUri, true)); // key rotation
  if (!candidates.length) throw bad('no matching signing key');
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = Buffer.from(parts[2]!, 'base64url');
  const ok = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      if (alg.kind === 'ec') return cryptoVerify(alg.hash, data, { key, dsaEncoding: 'ieee-p1363' }, sig);
      if (alg.kind === 'pss') return cryptoVerify(alg.hash, data, { key, padding: cryptoConstants.RSA_PKCS1_PSS_PADDING, saltLength: cryptoConstants.RSA_PSS_SALTLEN_DIGEST }, sig);
      return cryptoVerify(alg.hash, data, key, sig);
    } catch { return false; }
  });
  if (!ok) throw bad('signature does not verify');
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (claims.iss !== opts.issuer) throw bad('issuer mismatch');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.clientId)) throw bad('audience mismatch');
  if (aud.length > 1 && claims.azp && claims.azp !== opts.clientId) throw bad('authorised party mismatch');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S < now) throw bad('expired');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_S > now) throw bad('issued in the future');
  if (!claims.nonce || claims.nonce !== opts.nonce) throw bad('nonce mismatch');
  if (!claims.sub) throw bad('no subject');
  return claims;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The verified email of the ID token; an explicit email_verified=false is refused. */
export function claimsEmail(c: IdTokenClaims): string | null {
  const v = c.email_verified;
  if (v === false || v === 'false') return null;
  const e = (c.email ?? '').trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
}

export function claimsName(c: IdTokenClaims, email: string): string {
  const full = (c.name ?? '').trim();
  if (full && !EMAIL_RE.test(full)) return full.slice(0, 120);
  const joined = [c.given_name, c.family_name].filter(Boolean).join(' ').trim();
  return (joined || email.split('@')[0] || email).slice(0, 120);
}

/** Exchanges the code at the token endpoint (client_secret_basic when a secret is stored, else a public PKCE client). */
export async function exchangeCode(doc: OidcDiscovery, a: { code: string; verifier: string; clientId: string; clientSecret: string | null; redirectUri: string }): Promise<{ id_token: string }> {
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri, code_verifier: a.verifier });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  const methods = doc.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
  if (a.clientSecret && methods.includes('client_secret_basic')) {
    headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(a.clientId)}:${encodeURIComponent(a.clientSecret)}`).toString('base64')}`;
  } else {
    form.set('client_id', a.clientId);
    if (a.clientSecret) form.set('client_secret', a.clientSecret);
  }
  const res = await idpFetch(doc.token_endpoint, { method: 'POST', headers, body: form.toString() });
  const body = await res.json().catch(() => ({})) as { id_token?: string; error?: string };
  if (!res.ok || !body.id_token) throw new OidcError('invalid_response', `Token endpoint refused the code (${res.status}${body.error ? `: ${String(body.error).slice(0, 80)}` : ''})`);
  return { id_token: body.id_token };
}

// ───────────────────────── Provisioning (same rules as SAML) ─────────────────────────

type UserRow = typeof users.$inferSelect;

export async function provisionSsoUser(a: { workspaceId: string; email: string; name: string; defaultRole: WorkspaceRole; existing: UserRow | undefined; hasMembership: boolean }): Promise<{ user: UserRow; jit: boolean }> {
  const db = getDb();
  let user = a.existing;
  let jit = false;
  try {
    if (!user) {
      user = await db.transaction(async (tx) => {
        const [u] = await tx.insert(users).values({ email: a.email, name: a.name, passwordHash: null }).returning();
        await tx.insert(memberships).values({ workspaceId: a.workspaceId, userId: u!.id, role: a.defaultRole });
        return u!;
      });
      jit = true;
    } else if (!a.hasMembership) {
      await db.transaction(async (tx) => {
        await tx.insert(memberships).values({ workspaceId: a.workspaceId, userId: user!.id, role: a.defaultRole }).onConflictDoNothing();
        await recomputeUserActive(tx, user!.id);
      });
      jit = true;
    }
  } catch (err) {
    if ((err as { code?: string }).code !== '23505') throw err;
    [user] = await db.select().from(users).where(eq(sql`lower(${users.email})`, a.email)).limit(1);
    if (user) await db.insert(memberships).values({ workspaceId: a.workspaceId, userId: user.id, role: a.defaultRole }).onConflictDoNothing();
  }
  if (!user) throw new OidcError('server_error', 'Provisioning failed');
  return { user, jit };
}

/**
 * The identity provider's sign-out URL for a session that came through OIDC (RP-initiated logout),
 * or null when the provider has no end_session_endpoint or cannot be reached. Never throws: signing out
 * of Edura must not depend on the identity provider. Register `<web origin>/login` as a
 * post-logout redirect URI at the provider.
 */
export async function oidcLogoutUrl(workspaceId: string, idToken: string): Promise<string | null> {
  try {
    const cfg = await loadOidcConfig(workspaceId);
    if (!cfg || !cfg.clientId || !(cfg.issuer || cfg.discoveryUrl)) return null;
    const doc = await oidcDiscovery(cfg);
    if (!doc.end_session_endpoint) return null;
    const url = new URL(doc.end_session_endpoint);
    if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return null;
    url.searchParams.set('id_token_hint', idToken);
    url.searchParams.set('client_id', cfg.clientId);
    url.searchParams.set('post_logout_redirect_uri', `${webOrigin()}/login`);
    return url.toString();
  } catch {
    return null;
  }
}
