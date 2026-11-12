// Phase 11 — B2: the OAuth 2.1 authorization server behind the hosted MCP server.
//   - dynamic client registration (RFC 7591), public clients with PKCE or confidential clients with a secret;
//   - authorization code + PKCE (S256 only); codes live five minutes in Redis and work once;
//   - one-hour access tokens and rotating refresh tokens bound to user + workspace + client (sha256 at rest);
//     reusing a spent refresh token revokes the whole grant;
//   - revocation (RFC 7009).
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import {
  and, eq, getDb, isNull, mcpClients, mcpGrants, mcpSettings, mcpTokens, memberships, sql, ssoConfigs, users, workspaces,
} from '@edura/db';
import { redisConnection } from '@edura/queue';
import {
  MCP_ACCESS_TOKEN_TTL_SECONDS, MCP_AUTH_CODE_TTL_SECONDS, MCP_REFRESH_TOKEN_TTL_SECONDS, MCP_SCOPES, parseMcpScopes,
  redirectUriAllowed, type McpAuthorizeRequest, type McpScope,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import type { AuthContext } from '../common/types.js';
import { isOurResource, newSecret, pkceS256, resourceUrl, sha256 } from './mcp-urls.js';

/** An OAuth protocol error (`error` + `error_description`, RFC 6749 §5.2). */
export class OAuthError extends Error {
  constructor(public readonly error: string, description: string, public readonly status = 400) { super(description); }
}

export type McpClientRow = typeof mcpClients.$inferSelect;
export type McpGrantRow = typeof mcpGrants.$inferSelect;
export interface McpSettingsRow { enabled: boolean; redirectPatterns: string[]; updatedAt: Date | null }

interface CodePayload {
  clientId: string; grantId: string; userId: string; workspaceId: string; redirectUri: string;
  codeChallenge: string; scopes: McpScope[]; resource: string;
}

export interface TokenResponse {
  access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string; scope: string;
}

/** The caller of /api/mcp once its access token is verified. */
export interface McpPrincipal { auth: AuthContext; grant: McpGrantRow; client: McpClientRow; scopes: McpScope[] }

const codeKey = (code: string) => 'edura:mcp:code:' + sha256(code);
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const GRANT_TYPES = ['authorization_code', 'refresh_token'];
const LAST_USED_EVERY_MS = 60_000;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function validRedirect(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 2000) return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const httpUrl = (v: unknown): string | null => {
  const s = str(v, 2000);
  if (!s) return null;
  try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:' ? s : null; } catch { return null; }
};

@Injectable()
export class McpOAuthService {
  private readonly logger = new Logger('McpOAuth');
  constructor(private readonly audit: AuditService) {}

  // ───────────── settings ─────────────

  async settings(workspaceId: string): Promise<McpSettingsRow> {
    const [row] = await getDb().select().from(mcpSettings).where(eq(mcpSettings.workspaceId, workspaceId)).limit(1);
    return row ? { enabled: row.enabled, redirectPatterns: row.redirectPatterns ?? [], updatedAt: row.updatedAt } : { enabled: false, redirectPatterns: [], updatedAt: null };
  }

  async saveSettings(auth: AuthContext, input: { enabled: boolean; redirectPatterns: string[] }): Promise<McpSettingsRow> {
    const patterns = [...new Set(input.redirectPatterns.map((p) => p.trim()).filter(Boolean))];
    await getDb().insert(mcpSettings)
      .values({ workspaceId: auth.workspace.id, enabled: input.enabled, redirectPatterns: patterns, updatedBy: auth.user.id, updatedAt: new Date() })
      .onConflictDoUpdate({ target: mcpSettings.workspaceId, set: { enabled: input.enabled, redirectPatterns: patterns, updatedBy: auth.user.id, updatedAt: new Date() } });
    await this.audit.log(auth, 'mcp.settings_update', { type: 'workspace', id: auth.workspace.id }, { enabled: input.enabled, redirectPatterns: patterns });
    return this.settings(auth.workspace.id);
  }

  // ───────────── registration (RFC 7591) ─────────────

  async register(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs');
    if (!uris.every(validRedirect)) throw new OAuthError('invalid_redirect_uri', 'Each redirect URI must be https, or http on a loopback address, without a fragment');
    const method = (str(body.token_endpoint_auth_method, 40) ?? 'none') as McpClientRow['authMethod'];
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
      throw new OAuthError('invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic');
    }
    const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token'];
    if (!grantTypes.every((g) => typeof g === 'string' && GRANT_TYPES.includes(g)) || !grantTypes.includes('authorization_code')) {
      throw new OAuthError('invalid_client_metadata', 'grant_types must be authorization_code and optionally refresh_token');
    }
    const responseTypes = Array.isArray(body.response_types) ? body.response_types : ['code'];
    if (responseTypes.length !== 1 || responseTypes[0] !== 'code') throw new OAuthError('invalid_client_metadata', 'response_types must be ["code"]');

    const clientId = 'mcpc_' + newSecret('').slice(0, 32);
    const secret = method === 'none' ? null : newSecret('mcps_');
    const name = str(body.client_name, 100) ?? 'MCP client';
    const [row] = await getDb().insert(mcpClients).values({
      clientId, secretHash: secret ? sha256(secret) : null, authMethod: method, name, redirectUris: uris as string[],
      clientUri: httpUrl(body.client_uri), logoUri: httpUrl(body.logo_uri),
      metadata: { softwareId: str(body.software_id, 200), softwareVersion: str(body.software_version, 100), grantTypes },
    }).returning();
    this.logger.log(`registered MCP client ${clientId} (${name})`);
    return {
      client_id: row!.clientId,
      client_id_issued_at: Math.floor(row!.createdAt.getTime() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: row!.name,
      redirect_uris: row!.redirectUris,
      token_endpoint_auth_method: method,
      grant_types: grantTypes,
      response_types: ['code'],
      scope: MCP_SCOPES.join(' '),
      ...(row!.clientUri ? { client_uri: row!.clientUri } : {}),
      ...(row!.logoUri ? { logo_uri: row!.logoUri } : {}),
    };
  }

  async client(clientId: string): Promise<McpClientRow | null> {
    if (!clientId || clientId.length > 200) return null;
    const [row] = await getDb().select().from(mcpClients).where(eq(mcpClients.clientId, clientId)).limit(1);
    return row ?? null;
  }

  /** Client authentication at the token and revocation endpoints. */
  async authenticateClient(clientId: string | null, secret: string | null): Promise<McpClientRow> {
    const client = clientId ? await this.client(clientId) : null;
    if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
    if (client.authMethod !== 'none') {
      if (!secret || !client.secretHash || !safeEqual(sha256(secret), client.secretHash)) throw new OAuthError('invalid_client', 'Client authentication failed', 401);
    }
    return client;
  }

  // ───────────── authorization ─────────────

  /**
   * Validates an authorization request. Errors about the client or redirect URI are thrown as `invalid_request`
   * with `redirectable = false` (never redirect to an unverified URI); the rest can be sent back to the client.
   */
  async validateAuthorize(q: Partial<McpAuthorizeRequest>, base: string): Promise<{ client: McpClientRow; scopes: McpScope[]; resource: string }> {
    const client = await this.client(q.client_id ?? '');
    if (!client) throw Object.assign(new OAuthError('invalid_client', 'Unknown client. Register the client first.'), { redirectable: false });
    if (!q.redirect_uri || !client.redirectUris.includes(q.redirect_uri)) {
      throw Object.assign(new OAuthError('invalid_request', 'The redirect URI is not registered for this client.'), { redirectable: false });
    }
    if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'Only response_type=code is supported');
    if (!q.code_challenge || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9\-_]{43,128}$/.test(q.code_challenge)) {
      throw new OAuthError('invalid_request', 'PKCE is required: send code_challenge with code_challenge_method=S256');
    }
    const scopes = parseMcpScopes(q.scope);
    if (!scopes.length) throw new OAuthError('invalid_scope', `Unknown scope. Supported: ${MCP_SCOPES.join(' ')}`);
    let resource = resourceUrl(base);
    if (q.resource) {
      if (!isOurResource(q.resource, base)) throw new OAuthError('invalid_target', 'The resource must be this Edura MCP server');
      resource = q.resource.replace(/\/+$/, '');
    }
    return { client, scopes, resource };
  }

  /** Workspace-level checks for the consent page: MCP on, guest accounts excluded, redirect URI allowed by the admin. */
  async assertConsentAllowed(auth: AuthContext, client: McpClientRow, redirectUri: string): Promise<void> {
    if (auth.role === 'guest') throw new ForbiddenException('Guest accounts cannot connect assistants');
    const s = await this.settings(auth.workspace.id);
    if (!s.enabled) throw new ForbiddenException('Connected assistants are turned off for this workspace. Ask an admin to turn on the MCP server in Settings.');
    if (!redirectUriAllowed(redirectUri, s.redirectPatterns)) {
      throw new ForbiddenException(`Your workspace does not allow ${client.name} to connect from ${new URL(redirectUri).host}. Ask an admin to add its redirect URI in Settings.`);
    }
  }

  async activeGrant(auth: AuthContext, clientRowId: string): Promise<McpGrantRow | null> {
    const [g] = await getDb().select().from(mcpGrants)
      .where(and(eq(mcpGrants.workspaceId, auth.workspace.id), eq(mcpGrants.userId, auth.user.id), eq(mcpGrants.clientId, clientRowId), isNull(mcpGrants.revokedAt)))
      .limit(1);
    return g ?? null;
  }

  /** Approve: upsert the grant, then issue a one-time code. Returns the redirect URL with code and state. */
  async approve(auth: AuthContext, client: McpClientRow, q: McpAuthorizeRequest, scopes: McpScope[], resource: string): Promise<string> {
    const db = getDb();
    const [grant] = await db.insert(mcpGrants)
      .values({ workspaceId: auth.workspace.id, userId: auth.user.id, clientId: client.id, scopes })
      .onConflictDoUpdate({
        target: [mcpGrants.workspaceId, mcpGrants.userId, mcpGrants.clientId],
        set: { scopes, revokedAt: null, revokedBy: null },
      })
      .returning();
    const code = newSecret('mcpcode_');
    const payload: CodePayload = {
      clientId: client.id, grantId: grant!.id, userId: auth.user.id, workspaceId: auth.workspace.id,
      redirectUri: q.redirect_uri, codeChallenge: q.code_challenge, scopes, resource,
    };
    await redisConnection().set(codeKey(code), JSON.stringify(payload), 'EX', MCP_AUTH_CODE_TTL_SECONDS);
    await this.audit.log(auth, 'mcp.grant', { type: 'mcp_grant', id: grant!.id }, { client: client.name, clientId: client.clientId, scopes });
    return this.redirect(q.redirect_uri, { code, state: q.state });
  }

  async deny(auth: AuthContext, client: McpClientRow, q: McpAuthorizeRequest): Promise<string> {
    await this.audit.log(auth, 'mcp.deny', { type: 'mcp_client', id: client.id }, { client: client.name, clientId: client.clientId });
    return this.redirect(q.redirect_uri, { error: 'access_denied', error_description: 'The user denied access', state: q.state });
  }

  redirect(uri: string, params: Record<string, string | undefined>): string {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
    return u.toString();
  }

  // ───────────── tokens ─────────────

  async exchangeCode(client: McpClientRow, body: Record<string, unknown>): Promise<TokenResponse> {
    const code = str(body.code, 200);
    const verifier = typeof body.code_verifier === 'string' ? body.code_verifier : '';
    if (!code) throw new OAuthError('invalid_request', 'code is required');
    if (!VERIFIER_RE.test(verifier)) throw new OAuthError('invalid_request', 'code_verifier is required (43-128 characters)');
    const raw = await redisConnection().getdel(codeKey(code));
    if (!raw) throw new OAuthError('invalid_grant', 'The authorization code is invalid, expired or already used');
    const c = JSON.parse(raw) as CodePayload;
    if (c.clientId !== client.id) throw new OAuthError('invalid_grant', 'The code was issued to another client');
    if (body.redirect_uri !== undefined && body.redirect_uri !== c.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request');
    if (!safeEqual(pkceS256(verifier), c.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    if (typeof body.resource === 'string' && body.resource.replace(/\/+$/, '') !== c.resource) throw new OAuthError('invalid_target', 'resource does not match the authorization request');
    const [grant] = await getDb().select().from(mcpGrants).where(and(eq(mcpGrants.id, c.grantId), isNull(mcpGrants.revokedAt))).limit(1);
    if (!grant) throw new OAuthError('invalid_grant', 'The grant has been revoked');
    await getDb().update(mcpClients).set({ lastUsedAt: new Date() }).where(eq(mcpClients.id, client.id));
    return this.issue(grant.id, c.scopes, c.resource);
  }

  async refresh(client: McpClientRow, body: Record<string, unknown>, ip: string | null): Promise<TokenResponse> {
    const token = str(body.refresh_token, 300);
    if (!token) throw new OAuthError('invalid_request', 'refresh_token is required');
    const db = getDb();
    const [row] = await db.select({ token: mcpTokens, grant: mcpGrants }).from(mcpTokens)
      .innerJoin(mcpGrants, eq(mcpGrants.id, mcpTokens.grantId))
      .where(and(eq(mcpTokens.tokenHash, sha256(token)), eq(mcpTokens.kind, 'refresh'))).limit(1);
    if (!row || row.grant.clientId !== client.id) throw new OAuthError('invalid_grant', 'The refresh token is invalid');
    if (row.grant.revokedAt) throw new OAuthError('invalid_grant', 'The grant has been revoked');
    if (row.token.rotatedAt) {
      // A spent refresh token came back: assume it leaked and revoke the whole grant.
      await this.revokeGrant(row.grant.id, null);
      await this.auditGrant(row.grant, 'mcp.token_reuse', { client: client.name }, ip);
      throw new OAuthError('invalid_grant', 'The refresh token was already used; the connection has been revoked');
    }
    if (row.token.expiresAt.getTime() <= Date.now()) throw new OAuthError('invalid_grant', 'The refresh token has expired');
    let scopes = row.token.scopes as McpScope[];
    if (typeof body.scope === 'string' && body.scope.trim()) {
      const asked = parseMcpScopes(body.scope);
      if (!asked.length || asked.some((s) => !scopes.includes(s))) throw new OAuthError('invalid_scope', 'Cannot widen the scope on refresh');
      scopes = asked;
    }
    const spent = await db.update(mcpTokens).set({ rotatedAt: new Date() })
      .where(and(eq(mcpTokens.id, row.token.id), isNull(mcpTokens.rotatedAt))).returning({ id: mcpTokens.id });
    if (!spent.length) throw new OAuthError('invalid_grant', 'The refresh token was already used');
    // Spent refresh tokens are kept (for reuse detection) until they would have expired; old access tokens expire on their own.
    return this.issue(row.grant.id, scopes, row.token.resource);
  }

  private async issue(grantId: string, scopes: McpScope[], resource: string): Promise<TokenResponse> {
    const access = newSecret('edm_at_');
    const refresh = newSecret('edm_rt_');
    const now = Date.now();
    await getDb().insert(mcpTokens).values([
      { grantId, kind: 'access', tokenHash: sha256(access), resource, scopes, expiresAt: new Date(now + MCP_ACCESS_TOKEN_TTL_SECONDS * 1000) },
      { grantId, kind: 'refresh', tokenHash: sha256(refresh), resource, scopes, expiresAt: new Date(now + MCP_REFRESH_TOKEN_TTL_SECONDS * 1000) },
    ]);
    // Housekeeping: drop this grant's expired tokens.
    void getDb().delete(mcpTokens).where(and(eq(mcpTokens.grantId, grantId), sql`${mcpTokens.expiresAt} < now()`)).catch(() => undefined);
    return { access_token: access, token_type: 'Bearer', expires_in: MCP_ACCESS_TOKEN_TTL_SECONDS, refresh_token: refresh, scope: scopes.join(' ') };
  }

  /** RFC 7009: an access token is deleted; a refresh token revokes the whole grant. Unknown tokens are ignored. */
  async revokeToken(client: McpClientRow, token: string, ip: string | null): Promise<void> {
    const [row] = await getDb().select({ token: mcpTokens, grant: mcpGrants }).from(mcpTokens)
      .innerJoin(mcpGrants, eq(mcpGrants.id, mcpTokens.grantId))
      .where(eq(mcpTokens.tokenHash, sha256(token))).limit(1);
    if (!row || row.grant.clientId !== client.id) return;
    if (row.token.kind === 'access') {
      await getDb().delete(mcpTokens).where(eq(mcpTokens.id, row.token.id));
      return;
    }
    if (!row.grant.revokedAt) {
      await this.revokeGrant(row.grant.id, null);
      await this.auditGrant(row.grant, 'mcp.revoke', { client: client.name, via: 'client' }, ip);
    }
  }

  async revokeGrant(grantId: string, by: string | null): Promise<void> {
    const db = getDb();
    await db.update(mcpGrants).set({ revokedAt: new Date(), revokedBy: by }).where(eq(mcpGrants.id, grantId));
    await db.delete(mcpTokens).where(eq(mcpTokens.grantId, grantId));
  }

  private async auditGrant(grant: McpGrantRow, action: 'mcp.revoke' | 'mcp.token_reuse', meta: Record<string, unknown>, ip: string | null): Promise<void> {
    const [row] = await getDb().select({ user: users, workspace: workspaces }).from(users)
      .innerJoin(workspaces, eq(workspaces.id, grant.workspaceId)).where(eq(users.id, grant.userId)).limit(1);
    if (row) await this.audit.log({ user: row.user, workspace: row.workspace, ip }, action, { type: 'mcp_grant', id: grant.id }, meta);
  }

  // ───────────── resource server ─────────────

  /**
   * Resolves an access token to the member it acts for. Returns null for unknown, expired or revoked tokens, and
   * for members who left the workspace, were deactivated or are guests (all answered with 401).
   */
  async verifyAccessToken(token: string, ip: string | null): Promise<McpPrincipal | null> {
    if (!token.startsWith('edm_at_') || token.length > 200) return null;
    const db = getDb();
    const [row] = await db.select({
      token: mcpTokens, grant: mcpGrants, client: mcpClients, user: users, workspace: workspaces, role: memberships.role,
      scimInactive: sql<boolean>`coalesce((${ssoConfigs.metadata} #>> array['scim', 'users', ${users.id}::text, 'inactive']) = 'true', false)`,
    }).from(mcpTokens)
      .innerJoin(mcpGrants, eq(mcpGrants.id, mcpTokens.grantId))
      .innerJoin(mcpClients, eq(mcpClients.id, mcpGrants.clientId))
      .innerJoin(users, eq(users.id, mcpGrants.userId))
      .innerJoin(workspaces, eq(workspaces.id, mcpGrants.workspaceId))
      .innerJoin(memberships, and(eq(memberships.userId, mcpGrants.userId), eq(memberships.workspaceId, mcpGrants.workspaceId)))
      .leftJoin(ssoConfigs, eq(ssoConfigs.workspaceId, mcpGrants.workspaceId))
      .where(and(eq(mcpTokens.tokenHash, sha256(token)), eq(mcpTokens.kind, 'access')))
      .limit(1);
    if (!row || row.grant.revokedAt || row.token.expiresAt.getTime() <= Date.now()) return null;
    if (!row.user.active || row.scimInactive || row.role === 'guest') return null;
    if (!row.grant.lastUsedAt || Date.now() - row.grant.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      void db.update(mcpGrants).set({ lastUsedAt: new Date() }).where(eq(mcpGrants.id, row.grant.id)).catch(() => undefined);
    }
    return {
      auth: { sessionId: `mcp:${row.grant.id}`, user: row.user, workspace: row.workspace, role: row.role, ip },
      grant: row.grant, client: row.client, scopes: (row.token.scopes as McpScope[]).filter((s) => (MCP_SCOPES as readonly string[]).includes(s)),
    };
  }
}
