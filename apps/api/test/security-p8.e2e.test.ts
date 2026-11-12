/**
 * Phase 8 — S (security and governance) end to end against the compiled API (dist/), Postgres and Redis:
 * password policy, rate limits and lockout, TOTP MFA (enrol, challenge, recovery codes, workspace requirement, admin reset),
 * password change / reset, OIDC (fake IdP on localhost: discovery, JWKS, PKCE token exchange), connector description pinning,
 * per-group enablement, the Assist connector confirm card, sanitising, the UK legislation outage path and the dictation flag.
 * Mock LLM only. Skipped when Postgres or Redis is unreachable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { acceptAiService } from './p11-preview-helper.js'; // Phase 11 — B3
import { createHash, generateKeyPairSync, randomUUID, sign as cryptoSign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.ANTHROPIC_API_KEY = '';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
const aiMod = require('@edura/ai') as typeof import('@edura/ai');
db.loadEnv();

type DevServer = { url: string; calls: { name: string; arguments: Record<string, unknown> }[]; close(): Promise<void> };
const { startDevMcpServer } = (await import('../scripts/dev-mcp-server.mjs')) as { startDevMcpServer(o: { port?: number; token?: string | null }): Promise<DevServer> };

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from user_mfa limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[security-p8 e2e] Postgres/Redis (or the phase8-s tables) not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `s8-${run}.e2e.edura.test`;
const email = (who: string) => `${who}-${run}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const MCP_TOKEN = 's8-mcp-token';

type Totp = typeof import('../src/security-p8/totp.js');
type Limits = typeof import('../src/security-p8/auth-limits.js');
const totpMod = (): Totp => require('../dist/security-p8/totp.js');
const limits = (): Limits => require('../dist/security-p8/auth-limits.js');
const codeFor = (secret: string, offset = 0): string => {
  const t = totpMod();
  return t.hotp(t.base32Decode(secret), t.totpStep() + offset);
};

// ───────────────────────── Fake OpenID provider ─────────────────────────

interface FakeIdp { url: string; codes: Map<string, { challenge: string; nonce: string; email: string; name: string }>; close(): Promise<void> }

async function startFakeIdp(clientId: string, clientSecret: string): Promise<FakeIdp> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'k1', use: 'sig', alg: 'RS256' };
  const codes = new Map<string, { challenge: string; nonce: string; email: string; name: string }>();
  let base = '';
  const signJwt = (claims: Record<string, unknown>) => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${h}.${p}.${cryptoSign('sha256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
  };
  const server: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/.well-known/openid-configuration') {
      return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, end_session_endpoint: `${base}/logout`, token_endpoint_auth_methods_supported: ['client_secret_basic'], code_challenge_methods_supported: ['S256'] });
    }
    if (req.url === '/jwks') return send(200, { keys: [jwk] });
    if (req.url === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const form = new URLSearchParams(raw);
        const basic = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString('utf8');
        if (basic !== `${clientId}:${clientSecret}`) return send(401, { error: 'invalid_client' });
        const entry = codes.get(form.get('code') ?? '');
        if (!entry) return send(400, { error: 'invalid_grant' });
        codes.delete(form.get('code')!);
        const verifier = form.get('code_verifier') ?? '';
        if (createHash('sha256').update(verifier).digest('base64url') !== entry.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE' });
        const now = Math.floor(Date.now() / 1000);
        return send(200, {
          token_type: 'Bearer', access_token: 'at',
          id_token: signJwt({ iss: base, sub: `sub-${entry.email}`, aud: clientId, exp: now + 300, iat: now, nonce: entry.nonce, email: entry.email, email_verified: true, name: entry.name }),
        });
      });
      return;
    }
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: base, codes, close: () => new Promise((r) => server.close(() => r())) };
}

// ───────────────────────── Suite ─────────────────────────

describe.skipIf(!ok)('Security and governance (Phase 8 — S) e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let member: ReturnType<typeof request.agent>;
  let workspaceId: string;
  const ids: Record<string, string> = {};
  let srv: DevServer;
  let idp: FakeIdp;

  const audits = (action: string) => db.getDb().select().from(db.auditEvents)
    .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, action as never)));

  beforeAll(async () => {
    srv = await startDevMcpServer({ port: 0, token: MCP_TOKEN });
    idp = await startFakeIdp('edura-client', 'edura-secret');
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    [owner, admin, member] = [request.agent(http), request.agent(http), request.agent(http)];
    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `S8 ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ids.owner = o.body.user.id;
    for (const [agent, who, role] of [[admin, 'admin', 'admin'], [member, 'member', 'member']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name: `${who} person`, workspaceName: 'x' });
      expect(r.status).toBe(201);
      ids[who] = r.body.user.id;
    }
  });

  afterAll(async () => {
    process.env.AUTH_RATE_LIMIT = 'off';
    process.env.SOURCES_HEALTH_CHECK = 'off';
    try { await limits().clearAllAuthLimitsForTesting(); } catch { /* not opened */ }
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@${DOMAIN}`));
    await app?.close();
    await srv?.close();
    await idp?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  // ───────────── sign-in hardening ─────────────

  describe('password policy, rate limits and lockout', () => {
    it('signup refuses weak passwords with a plain reason', async () => {
      for (const [pw, re] of [['Password123456!', /breached/], [`${email('weak').split('@')[0]}!!`, /email/], ['abcd-efgh', /12 characters/]] as const) {
        const r = await request(http).post('/api/auth/signup').send({ email: email('weak'), password: pw, name: 'Wes Weak', workspaceName: 'x' });
        expect(r.status, pw).toBe(400);
        expect(r.body.message).toMatch(re);
      }
    });

    it('locks an email after repeated failures (even for the right password), audits it, and per-IP limits apply', async () => {
      process.env.AUTH_RATE_LIMIT = 'on';
      process.env.AUTH_LOCKOUT_THRESHOLD = '3';
      process.env.AUTH_SIGNUP_IP_LIMIT = '2';
      try {
        await limits().clearAllAuthLimitsForTesting();
        for (let i = 0; i < 2; i++) expect((await request(http).post('/api/auth/login').send({ email: email('member'), password: 'wrong-password' })).status).toBe(401);
        const third = await request(http).post('/api/auth/login').send({ email: email('member'), password: 'wrong-password' });
        expect(third.status).toBe(401);
        const locked = await request(http).post('/api/auth/login').send({ email: email('member'), password: PASSWORD });
        expect(locked.status).toBe(429);
        expect(locked.headers['retry-after']).toBeTruthy();
        expect(locked.body.message).toMatch(/Too many failed sign-in attempts/);
        expect((await audits('auth.lockout')).some((a) => a.userId === ids.member)).toBe(true);
        expect((await audits('auth.rate_limited')).length).toBeGreaterThan(0);
        // Unknown emails lock the same way (no account enumeration through the lockout).
        for (let i = 0; i < 3; i++) await request(http).post('/api/auth/login').send({ email: email('ghost'), password: 'nope-nope-nope' });
        expect((await request(http).post('/api/auth/login').send({ email: email('ghost'), password: 'nope-nope-nope' })).status).toBe(429);
        // Per-IP signup window.
        await limits().clearAllAuthLimitsForTesting();
        const s = (n: number) => request(http).post('/api/auth/signup').send({ email: email(`ip${n}`), password: 'short', name: 'x', workspaceName: 'x' });
        expect((await s(1)).status).toBe(400); // zod (min 8) before counting
        const weak = (n: number) => request(http).post('/api/auth/signup').send({ email: email(`ip${n}`), password: 'Password123456', name: 'x', workspaceName: 'x' });
        expect((await weak(2)).status).toBe(400);
        expect((await weak(3)).status).toBe(400);
        expect((await weak(4)).status).toBe(429);
      } finally {
        await limits().clearAllAuthLimitsForTesting();
        process.env.AUTH_RATE_LIMIT = 'off';
        delete process.env.AUTH_LOCKOUT_THRESHOLD;
        delete process.env.AUTH_SIGNUP_IP_LIMIT;
      }
      expect((await member.post('/api/auth/login').send({ email: email('member'), password: PASSWORD })).status).toBe(200);
    });
  });

  // ───────────── MFA ─────────────

  describe('TOTP MFA', () => {
    let secret = '';
    let recovery: string[] = [];

    it('enrols with an otpauth URI, confirms with a code, and returns ten recovery codes', async () => {
      const st0 = await owner.get('/api/auth/mfa');
      expect(st0.body).toMatchObject({ enabled: false, required: false, exempt: false });
      const e = await owner.post('/api/auth/mfa/enrol');
      expect(e.status).toBe(200);
      expect(e.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/Edura%20Legal:/);
      secret = e.body.secret;
      expect((await owner.post('/api/auth/mfa/enrol/confirm').send({ code: '000000' })).status).toBe(400);
      const c = await owner.post('/api/auth/mfa/enrol/confirm').send({ code: codeFor(secret) });
      expect(c.status).toBe(200);
      recovery = c.body.recoveryCodes;
      expect(recovery).toHaveLength(10);
      const [row] = await db.getDb().select().from(db.userMfa).where(db.eq(db.userMfa.userId, ids.owner!));
      expect(Buffer.from(row!.secretEncrypted).toString('latin1')).not.toContain(secret);
      expect(JSON.stringify(row!.recoveryCodes)).not.toContain(recovery[0]!);
      expect((await owner.get('/api/auth/mfa')).body).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
      expect((await audits('auth.mfa_enrol')).length).toBe(1);
    });

    it('login returns a challenge, not a session; a wrong or replayed code fails; the next code signs in', async () => {
      const fresh = request.agent(http);
      const l = await fresh.post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
      expect(l.status).toBe(200);
      expect(l.body).toMatchObject({ mfaRequired: true, mode: 'verify' });
      expect(l.headers['set-cookie']).toBeUndefined();
      expect((await fresh.get('/api/auth/me')).status).toBe(401);
      expect((await fresh.post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: '123456' })).status).toBe(401);
      // The code used at enrolment is spent (its time step was recorded): replaying it fails.
      const [mfa] = await db.getDb().select().from(db.userMfa).where(db.eq(db.userMfa.userId, ids.owner!));
      const t = totpMod();
      const at = (step: number) => t.hotp(t.base32Decode(secret), step);
      expect((await fresh.post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: at(mfa!.lastUsedStep) })).status).toBe(401);
      const tampered = l.body.challenge.replace(/.$/, (ch: string) => (ch === 'A' ? 'B' : 'A'));
      expect((await fresh.post('/api/auth/mfa/challenge/verify').send({ challenge: tampered, code: at(mfa!.lastUsedStep + 1) })).status).toBe(401);
      const v = await fresh.post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: at(mfa!.lastUsedStep + 1) });
      expect(v.status).toBe(200);
      expect(v.body.user.id).toBe(ids.owner);
      expect((await fresh.get('/api/auth/me')).status).toBe(200);
      // A challenge is single use.
      expect((await request(http).post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: recovery[0] })).status).toBe(401);
      const failures = await audits('auth.mfa_challenge');
      expect(failures.some((a) => (a.metadata as { outcome?: string }).outcome === 'failure')).toBe(true);
    });

    it('a recovery code works once', async () => {
      const a = request.agent(http);
      const l = await a.post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
      expect((await a.post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: recovery[1]!.toUpperCase() })).status).toBe(200);
      const b = request.agent(http);
      const l2 = await b.post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
      expect((await b.post('/api/auth/mfa/challenge/verify').send({ challenge: l2.body.challenge, code: recovery[1] })).status).toBe(401);
      expect((await owner.get('/api/auth/mfa')).body.recoveryCodesRemaining).toBe(9);
    });

    it('admins require MFA: a member without it enrols during sign-in and cannot turn it off', async () => {
      expect((await member.get('/api/security/auth-policy')).status).toBe(403);
      const p = await admin.put('/api/security/auth-policy').send({ requireMfa: true });
      expect(p.status).toBe(200);
      expect(p.body.requireMfa).toBe(true);
      expect(p.body.members.find((m: { userId: string }) => m.userId === ids.owner).mfaEnabled).toBe(true);
      // Turning the requirement on ends existing sessions of password users without a second factor,
      // except the admin who made the change; members who already use MFA stay signed in.
      expect((await member.get('/api/auth/me')).status).toBe(401);
      expect((await admin.get('/api/auth/me')).status).toBe(200);
      expect((await owner.get('/api/auth/me')).status).toBe(200);
      const policyAudit = (await audits('auth.mfa_policy'))[0]!;
      expect((policyAudit.metadata as { sessionsEnded?: number }).sessionsEnded).toBeGreaterThanOrEqual(1);

      const m = request.agent(http);
      const l = await m.post('/api/auth/login').send({ email: email('member'), password: PASSWORD });
      expect(l.body).toMatchObject({ mfaRequired: true, mode: 'enrol' });
      expect((await m.post('/api/auth/mfa/challenge/verify').send({ challenge: l.body.challenge, code: '123456' })).status).toBe(401); // wrong mode
      const e = await m.post('/api/auth/mfa/challenge/enrol').send({ challenge: l.body.challenge });
      expect(e.status).toBe(200);
      const c = await m.post('/api/auth/mfa/challenge/enrol/confirm').send({ challenge: l.body.challenge, code: codeFor(e.body.secret) });
      expect(c.status).toBe(200);
      expect(c.body.recoveryCodes).toHaveLength(10);
      expect(c.body.me.user.id).toBe(ids.member);
      expect((await m.get('/api/auth/me')).status).toBe(200);
      expect((await m.get('/api/auth/mfa')).body).toMatchObject({ enabled: true, required: true });
      expect((await m.post('/api/auth/mfa/disable').send({ code: codeFor(e.body.secret, 1), password: PASSWORD })).status).toBe(403);

      // Admin reset (lost phone): the factor is removed and the member is signed out everywhere.
      expect((await m.delete(`/api/security/auth-policy/mfa/${ids.member}`)).status).toBe(403);
      expect((await admin.delete(`/api/security/auth-policy/mfa/${ids.owner}`)).status).toBe(403); // owners only by owners
      expect((await admin.delete(`/api/security/auth-policy/mfa/${ids.member}`)).status).toBe(204);
      expect((await m.get('/api/auth/me')).status).toBe(401);
      expect((await audits('auth.mfa_reset')).length).toBe(1);
      const again = await request(http).post('/api/auth/login').send({ email: email('member'), password: PASSWORD });
      expect(again.body.mode).toBe('enrol');
      // The original member agent's session was deleted too; sign it back in through enrolment.
      const l3 = await member.post('/api/auth/login').send({ email: email('member'), password: PASSWORD });
      const e3 = await member.post('/api/auth/mfa/challenge/enrol').send({ challenge: l3.body.challenge });
      expect((await member.post('/api/auth/mfa/challenge/enrol/confirm').send({ challenge: l3.body.challenge, code: codeFor(e3.body.secret) })).status).toBe(200);

      await admin.put('/api/security/auth-policy').send({ requireMfa: false }).expect(200);
      expect((await audits('auth.mfa_policy')).length).toBe(2);
    });

    it('the owner turns MFA off with password and code', async () => {
      expect((await owner.post('/api/auth/mfa/disable').send({ code: codeFor(secret, -1), password: 'wrong-password-x' })).status).toBe(401);
      expect((await owner.post('/api/auth/mfa/disable').send({ code: recovery[2], password: PASSWORD })).status).toBe(204);
      expect((await owner.get('/api/auth/mfa')).body.enabled).toBe(false);
      const l = await request(http).post('/api/auth/login').send({ email: email('owner'), password: PASSWORD });
      expect(l.body.user.id).toBe(ids.owner);
    });
  });

  // ───────────── password change and reset ─────────────

  describe('password change and reset', () => {
    it('changes the password (policy enforced) and signs other sessions out', async () => {
      const other = request.agent(http);
      await other.post('/api/auth/login').send({ email: email('admin'), password: PASSWORD }).expect(200);
      expect((await admin.post('/api/auth/password').send({ currentPassword: 'nope-nope-nope', newPassword: 'another-long-phrase-1' })).status).toBe(401);
      expect((await admin.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: 'password12345' })).status).toBe(400);
      expect((await admin.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: 'another-long-phrase-1' })).status).toBe(204);
      expect((await admin.get('/api/auth/me')).status).toBe(200);
      expect((await other.get('/api/auth/me')).status).toBe(401);
      expect((await audits('auth.password_change')).length).toBe(1);
    });

    it('forgot / reset: no enumeration, single-use token, weak passwords refused', async () => {
      const { passwordResetOutbox } = require('../dist/security-p8/password.js') as typeof import('../src/security-p8/password.js');
      const before = passwordResetOutbox.length;
      expect((await request(http).post('/api/auth/password/forgot').send({ email: email('nobody') })).status).toBe(204);
      expect(passwordResetOutbox.length).toBe(before);
      expect((await request(http).post('/api/auth/password/forgot').send({ email: email('admin') })).status).toBe(204);
      const sent = passwordResetOutbox[passwordResetOutbox.length - 1]!;
      expect(sent.to).toBe(email('admin'));
      expect(sent.url).toContain('/reset-password?token=');
      expect((await request(http).post('/api/auth/password/reset').send({ token: sent.token, password: 'qwerty123456' })).status).toBe(400);
      expect((await request(http).post('/api/auth/password/reset').send({ token: sent.token, password: 'a-brand-new-phrase-22' })).status).toBe(204);
      expect((await request(http).post('/api/auth/password/reset').send({ token: sent.token, password: 'a-brand-new-phrase-23' })).status).toBe(400);
      expect((await admin.get('/api/auth/me')).status).toBe(401); // every session ends
      expect((await admin.post('/api/auth/login').send({ email: email('admin'), password: 'a-brand-new-phrase-22' })).status).toBe(200);
      expect((await audits('auth.password_reset')).length).toBe(1);
    });
  });

  // ───────────── OIDC ─────────────

  describe('OIDC sign-in', () => {
    const oidcDomain = `oidc-${run}.e2e.edura.test`;

    async function loginVia(agent: ReturnType<typeof request.agent>, who: string, nonceOverride?: string) {
      const start = await agent.get(`/api/sso/oidc/login/${workspaceId}?next=/vault`);
      expect(start.status).toBe(302);
      const auth = new URL(start.headers.location as string);
      expect(auth.origin + auth.pathname).toBe(`${idp.url}/authorize`);
      expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
      expect(auth.searchParams.get('client_id')).toBe('edura-client');
      const code = randomUUID();
      idp.codes.set(code, { challenge: auth.searchParams.get('code_challenge')!, nonce: nonceOverride ?? auth.searchParams.get('nonce')!, email: `${who}@${oidcDomain}`, name: 'Ida Oidc' });
      return agent.get(`/api/sso/oidc/callback?code=${code}&state=${auth.searchParams.get('state')}`).set('Accept', 'application/json');
    }

    it('admin configures OIDC (secret write-only, discovery checked)', async () => {
      expect((await member.put('/api/sso/oidc/config').send({})).status).toBe(403);
      const bad = await owner.put('/api/sso/oidc/config').send({ enabled: true, issuer: 'http://127.0.0.1:1/', clientId: 'x', emailDomains: [oidcDomain] });
      expect(bad.status).toBe(400);
      const r = await owner.put('/api/sso/oidc/config').send({
        enabled: true, enforced: false, issuer: idp.url, clientId: 'edura-client', clientSecret: 'edura-secret', emailDomains: [oidcDomain], jitProvisioning: true, defaultRole: 'member',
      });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ enabled: true, hasClientSecret: true, redirectUri: expect.stringContaining('/api/sso/oidc/callback') });
      expect(JSON.stringify(r.body)).not.toContain('edura-secret');
      const [row] = await db.getDb().select().from(db.oidcConfigs).where(db.eq(db.oidcConfigs.workspaceId, workspaceId));
      expect(Buffer.from(row!.clientSecretEncrypted!).toString('latin1')).not.toContain('edura-secret');
    });

    it('home-realm discovery returns the OIDC login URL for the domain', async () => {
      const d = await request(http).post('/api/auth/sso/discover').send({ email: `someone@${oidcDomain}` });
      expect(d.body.ssoUrl).toContain(`/api/sso/oidc/login/${workspaceId}`);
    });

    it('authorisation code + PKCE signs a new user in (JIT) and redirects to next', async () => {
      const a = request.agent(http);
      const r = await loginVia(a, `ida-${run}`);
      expect(r.status).toBe(302);
      expect(new URL(r.headers.location as string).pathname).toBe('/vault');
      const me = await a.get('/api/auth/me');
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ user: { email: `ida-${run}@${oidcDomain}` }, role: 'member', workspace: { id: workspaceId } });
      expect((await a.get('/api/auth/mfa')).body.exempt).toBe(true);
      expect((await audits('oidc.login')).length).toBe(1);

      // Signing out of an OIDC session also returns the provider's end-session URL (RP-initiated logout).
      const out = await a.post('/api/auth/logout');
      expect(out.status).toBe(200);
      const end = new URL(out.body.redirectUrl);
      expect(end.origin + end.pathname).toBe(`${idp.url}/logout`);
      expect(end.searchParams.get('client_id')).toBe('edura-client');
      expect(end.searchParams.get('id_token_hint')?.split('.')).toHaveLength(3);
      expect(end.searchParams.get('post_logout_redirect_uri')).toMatch(/\/login$/);
      expect((await a.get('/api/auth/me')).status).toBe(401);
    });

    it('rejects a replayed state and a wrong nonce', async () => {
      const a = request.agent(http);
      const r = await loginVia(a, `ida-${run}`, 'not-the-nonce');
      expect(r.status).toBe(401);
      expect((await a.get('/api/auth/me')).status).toBe(401);
      expect((await a.get('/api/sso/oidc/callback?code=x&state=AAAAAAAAAAAAAAAAAAAAAAAA').set('Accept', 'application/json')).status).toBe(401);
    });

    it('enforced OIDC blocks password sign-in for that domain (owners keep break-glass)', async () => {
      await owner.put('/api/sso/oidc/config').send({ enabled: true, enforced: true, issuer: idp.url, clientId: 'edura-client', emailDomains: [oidcDomain, DOMAIN] }).expect(200);
      const r = await request(http).post('/api/auth/login').send({ email: email('admin'), password: 'a-brand-new-phrase-22' });
      expect(r.status).toBe(403);
      expect(r.body.message).toMatch(/single sign-on/);
      expect((await request(http).post('/api/auth/login').send({ email: email('owner'), password: PASSWORD })).status).toBe(200);
      await owner.put('/api/sso/oidc/config').send({ enabled: false, issuer: idp.url, clientId: 'edura-client', emailDomains: [oidcDomain] }).expect(200);
    });
  });

  // ───────────── Connector governance ─────────────

  describe('connector governance', () => {
    let connectorId: string;
    let groupId: string;

    it('pins approved tools; a changed description blocks the tool, alerts admins, and needs re-approval', async () => {
      const c = await owner.post('/api/connectors').send({ name: 'Gov tools', url: srv.url, authorization: `Bearer ${MCP_TOKEN}` });
      connectorId = c.body.id;
      expect((await owner.post(`/api/connectors/${connectorId}/test`)).body.ok).toBe(true);
      const p = await owner.patch(`/api/connectors/${connectorId}`).send({ allowedTools: ['echo', 'lookup_matter'], confirmTools: ['lookup_matter'] });
      expect(p.status).toBe(200);
      expect(p.body.tools.every((t: { approved: boolean }) => t.approved)).toBe(true);
      // Simulate an approval made when the server described "echo" differently.
      const [row] = await db.getDb().select().from(db.connectors).where(db.eq(db.connectors.id, connectorId));
      const old = row!.toolsCache.map((t) => (t.name === 'echo' ? { ...t, description: 'Old description' } : t));
      await db.getDb().update(db.connectors).set({ toolsCache: old, approvedToolHashes: aiMod.pinConnectorTools(old, ['echo', 'lookup_matter']) }).where(db.eq(db.connectors.id, connectorId));
      expect((await member.get('/api/connectors/available')).body.find((x: { id: string }) => x.id === connectorId).tools).toHaveLength(2);
      const t = await owner.post(`/api/connectors/${connectorId}/test`);
      expect(t.body.connector.blockedTools).toEqual(['echo']);
      expect(t.body.connector.tools.find((x: { name: string }) => x.name === 'echo')).toMatchObject({ blocked: true, approved: false });
      expect((await audits('connector.tool_changed')).length).toBe(1);
      const notes = await db.getDb().select().from(db.notifications).where(db.and(db.eq(db.notifications.workspaceId, workspaceId), db.eq(db.notifications.kind, 'connector.tool_changed')));
      expect(new Set(notes.map((n) => n.userId))).toEqual(new Set([ids.owner, ids.admin]));
      const avail = await member.get('/api/connectors/available');
      expect(avail.body.find((x: { id: string }) => x.id === connectorId).tools.map((x: { name: string }) => x.name)).toEqual(['lookup_matter']);
      // A second refresh does not alert again.
      await owner.post(`/api/connectors/${connectorId}/test`);
      expect((await audits('connector.tool_changed')).length).toBe(1);
      expect((await member.post(`/api/connectors/${connectorId}/approve`).send({ tools: ['echo'] })).status).toBe(403);
      const ap = await owner.post(`/api/connectors/${connectorId}/approve`).send({ tools: ['echo'] });
      expect(ap.status).toBe(200);
      expect(ap.body.blockedTools).toEqual([]);
      expect((await audits('connector.tool_approve')).length).toBe(1);
    });

    it('per-group enablement hides the connector from people outside the groups', async () => {
      const g = await owner.post('/api/groups').send({ name: `Lit ${run}` });
      expect(g.status).toBe(201);
      groupId = g.body.id;
      expect((await owner.put(`/api/groups/${groupId}/members`).send({ userIds: [ids.admin] })).status).toBe(200);
      expect((await owner.put(`/api/connectors/${connectorId}/groups`).send({ groupIds: [randomUUID()] })).status).toBe(400);
      const r = await owner.put(`/api/connectors/${connectorId}/groups`).send({ groupIds: [groupId] });
      expect(r.status).toBe(200);
      expect(r.body.groupIds).toEqual([groupId]);
      expect((await member.get('/api/connectors/available')).body.some((x: { id: string }) => x.id === connectorId)).toBe(false);
      const bAdmin = await aiMod.loadConnectorBindings(workspaceId, ids.admin);
      const bMember = await aiMod.loadConnectorBindings(workspaceId, ids.member);
      expect(bAdmin.some((b) => b.connectorId === connectorId)).toBe(true);
      expect(bMember.some((b) => b.connectorId === connectorId)).toBe(false);
      await owner.put(`/api/connectors/${connectorId}/groups`).send({ groupIds: [] }).expect(200);
    });

    it('Assist: a confirm-required tool streams a confirm card, waits, and runs after Allow; Deny returns a refusal; results are sanitised and marked untrusted', async () => {
      const registry = new aiMod.CitationRegistry();
      const events: { type: string; confirmId?: string }[] = [];
      const tools = await aiMod.makeConnectorAssistTools({ workspaceId, userId: ids.owner!, registry, emit: (e) => events.push(e as never), confirmTimeoutMs: 20_000 });
      const lookup = tools.find((t) => t.def.name.endsWith('__lookup_matter'))!;
      const echo = tools.find((t) => t.def.name.endsWith('__echo'))!;
      expect(echo.def.description).toMatch(/untrusted/);

      const callsBefore = srv.calls.length;
      const pending = lookup.run({ query: 'M-1001' });
      let card: { confirmId?: string } | undefined;
      for (let i = 0; i < 50 && !card; i++) { await new Promise((r) => setTimeout(r, 100)); card = events.find((e) => e.type === 'connector.confirm'); }
      expect(card?.confirmId).toBeTruthy();
      expect(srv.calls.length).toBe(callsBefore); // nothing ran yet
      expect((await member.post(`/api/assist/connector-confirmations/${card!.confirmId}`).send({ decision: 'allow' })).status).toBe(404); // not their turn
      expect((await owner.post(`/api/assist/connector-confirmations/${card!.confirmId}`).send({ decision: 'allow' })).status).toBe(204);
      expect((await owner.post(`/api/assist/connector-confirmations/${card!.confirmId}`).send({ decision: 'deny' })).status).toBe(404); // already answered
      const out = await pending;
      expect(out.isError).toBeFalsy();
      expect(out.content).toContain('Northwind');
      expect(out.content).toContain('<untrusted_tool_result');
      expect(events.find((e) => e.type === 'connector.confirmed')).toMatchObject({ decision: 'allow' });

      const denied = lookup.run({ query: 'M-1002' });
      let card2: { confirmId?: string } | undefined;
      for (let i = 0; i < 50 && !card2; i++) { await new Promise((r) => setTimeout(r, 100)); card2 = events.filter((e) => e.type === 'connector.confirm')[1]; }
      await owner.post(`/api/assist/connector-confirmations/${card2!.confirmId}`).send({ decision: 'deny' }).expect(204);
      const d = await denied;
      expect(d.isError).toBe(true);
      expect(d.content).toMatch(/denied/);
      expect((await audits('connector.confirm')).length).toBe(2);

      const e = await echo.run({ text: 'hi​ there‮' });
      expect(e.content).toContain('echo: hi there');
      expect(e.content).not.toMatch(/[​‮]/);
    });

    it('without a card surface (public API), confirm-required tools are refused as before', async () => {
      const tools = await aiMod.makeConnectorAssistTools({ workspaceId, userId: ids.owner!, registry: new aiMod.CitationRegistry() });
      const r = await tools.find((t) => t.def.name.endsWith('__lookup_matter'))!.run({ query: 'M-1001' });
      expect(r.content).toMatch(/agent task/);
    });
  });

  // ───────────── Q7, Q13 ─────────────

  describe('source outages and dictation', () => {
    it('a source failing its health check shows as unavailable, and Assist says why it was skipped', async () => {
      process.env.SOURCES_HEALTH_CHECK = 'fail:uk_legislation';
      try {
        const s = await owner.get('/api/sources');
        const uk = s.body.find((x: { id: string }) => x.id === 'uk_legislation');
        expect(uk).toMatchObject({ reachable: false });
        expect(uk.issue).toMatch(/bot protection/);
        expect(s.body.find((x: { id: string }) => x.id === 'edgar').reachable).toBe(true);
        const t = await owner.post('/api/threads').send({});
        const r = await owner.post(`/api/threads/${t.body.id}/messages`)
          .send({ content: 'What does the Consumer Rights Act 2015 say about refunds?', mode: 'answer', context: { sources: ['uk_legislation'], projectIds: [], fileIds: [] } });
        expect(r.status).toBe(200);
        expect(r.text).toContain('Skipped legislation.gov.uk');
        const detail = await owner.get(`/api/threads/${t.body.id}`);
        const last = detail.body.messages[detail.body.messages.length - 1];
        expect(last.steps.some((st: { tool: string; label: string }) => st.tool === 'source_unavailable' && /bot protection/.test(st.label))).toBe(true);
      } finally {
        process.env.SOURCES_HEALTH_CHECK = 'off';
      }
    });

    it('dictation is a feature key admins can turn off', async () => {
      // Phase 11 — B3: browser dictation is an optional AI service: off until an admin accepts its data handling.
      expect((await member.get('/api/features')).body.flags.dictation).toBe(false);
      await acceptAiService(owner, 'browser_dictation');
      expect((await member.get('/api/features')).body.flags.dictation).toBe(true);
      const r = await owner.put('/api/admin/features').send({ features: [{ key: 'dictation', enabled: false, scope: 'workspace', groupIds: [] }] });
      expect(r.status).toBe(200);
      expect((await member.get('/api/features')).body.flags.dictation).toBe(false);
    });
  });
});
