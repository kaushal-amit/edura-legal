/**
 * SAML SSO end to end: a self-signed test IdP (./saml-idp.ts) signs responses that are posted to
 * the ACS of an app booted from dist/ against the docker Postgres + Redis.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authnRequestId, makeSelfSignedCert, signedResponse, type TestKeyPair } from './saml-idp.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from sso_configs limit 1`),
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
if (!ok) console.warn('[sso e2e] Postgres (with the Phase 2 migration) or Redis not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `sso-${run}.edura.test`;
const OTHER_DOMAIN = `other-${run}.edura.test`;
const at = (who: string) => `${who}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const IDP = `https://idp.${DOMAIN}/saml`;

const cookieOf = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('edura_session='));

describe.skipIf(!ok)('SAML SSO e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let idp: TestKeyPair;
  let attacker: TestKeyPair;
  let sp: { entityId: string; acsUrl: string; loginUrl: string };
  const webOrigin = () => (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0]!.trim().replace(/\/+$/, '');

  const config = (over: Record<string, unknown> = {}) => ({
    enabled: true, enforced: false, idpEntityId: IDP, idpSsoUrl: `https://idp.${DOMAIN}/sso`,
    idpCertPem: idp.certPem, emailDomains: [DOMAIN], jitProvisioning: true, defaultRole: 'member', ...over,
  });
  const response = (email: string, over: Partial<Parameters<typeof signedResponse>[1]> = {}, signer = idp) =>
    signedResponse(signer, { idpEntityId: IDP, audience: sp.entityId, acsUrl: sp.acsUrl, email, ...over });
  const postAcs = (agent: ReturnType<typeof request.agent> | ReturnType<typeof request>, base64: string, relay?: string) =>
    (agent as ReturnType<typeof request.agent>).post(`/api/sso/acs/${workspaceId}`).type('form')
      .send(relay ? { SAMLResponse: base64, RelayState: relay } : { SAMLResponse: base64 });

  beforeAll(async () => {
    idp = makeSelfSignedCert('Test IdP');
    attacker = makeSelfSignedCert('Attacker');
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    const res = await signupVerified(owner, { email: at('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `SSO ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
  });

  afterAll(async () => {
    const d = db.getDb();
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%@${DOMAIN}`));
    await d.delete(db.users).where(db.ilike(db.users.email, `%@${OTHER_DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('admin config: validates input, rejects private keys, returns SP details', async () => {
    const bad = await owner.put('/api/sso/config').send(config({ idpCertPem: idp.privateKeyPem }));
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/private key/i);
    const incomplete = await owner.put('/api/sso/config').send(config({ idpEntityId: '' }));
    expect(incomplete.status).toBe(400);
    const insecure = await owner.put('/api/sso/config').send(config({ idpSsoUrl: 'http://idp.example.com/sso' }));
    expect(insecure.status).toBe(400);

    const res = await owner.put('/api/sso/config').send(config());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, emailDomains: [DOMAIN], jitProvisioning: true, defaultRole: 'member' });
    expect(res.body.certificate.subject).toContain('Test IdP');
    expect(res.body.sp.entityId).toMatch(new RegExp(`/api/sso/metadata/${workspaceId}$`));
    expect(res.body.sp.acsUrl).toMatch(new RegExp(`/api/sso/acs/${workspaceId}$`));
    sp = res.body.sp;

    const md = await request(http).get(`/api/sso/metadata/${workspaceId}`);
    expect(md.status).toBe(200);
    expect(md.text).toContain(`entityID="${sp.entityId}"`);
    expect(md.text).toContain(sp.acsUrl);
  });

  it('discover returns the login URL for a configured domain only', async () => {
    const yes = await request(http).post('/api/auth/sso/discover').send({ email: `Someone@${DOMAIN.toUpperCase()}` });
    expect(yes.status).toBe(200);
    expect(yes.body.ssoUrl).toBe(sp.loginUrl);
    const no = await request(http).post('/api/auth/sso/discover').send({ email: `x@${OTHER_DOMAIN}` });
    expect(no.body).toEqual({ ssoUrl: null });
    expect(yes.body.loginMessage).toBeNull();
  });

  it('discover carries the workspace sign-in message (Phase 7), only for the domain that owns it', async () => {
    await db.getDb().insert(db.workspaceExperience).values({ workspaceId, loginMessage: 'Use your firm account.', displayName: 'Acme Legal' })
      .onConflictDoUpdate({ target: db.workspaceExperience.workspaceId, set: { loginMessage: 'Use your firm account.', displayName: 'Acme Legal' } });
    const yes = await request(http).post('/api/auth/sso/discover').send({ email: `someone@${DOMAIN}` });
    expect(yes.body).toMatchObject({ ssoUrl: sp.loginUrl, loginMessage: 'Use your firm account.', workspaceName: 'Acme Legal' });
    const no = await request(http).post('/api/auth/sso/discover').send({ email: `x@${OTHER_DOMAIN}` });
    expect(no.body).toEqual({ ssoUrl: null });
    await db.getDb().delete(db.workspaceExperience).where(db.eq(db.workspaceExperience.workspaceId, workspaceId));
  });

  it('SP-initiated login: AuthnRequest → signed response with InResponseTo → session cookie (JIT user)', async () => {
    const browser = request.agent(http);
    const start = await browser.get(`/api/sso/login/${workspaceId}?next=/matters`);
    expect(start.status).toBe(302);
    expect(start.headers.location).toMatch(new RegExp(`^https://idp\\.${DOMAIN.replace(/\./g, '\\.')}/sso\\?`));
    const req = authnRequestId(start.headers.location);
    expect(req.id).toBeTruthy();
    expect(req.relayState).toBeTruthy();
    expect(req.xml).toContain(sp.acsUrl);

    const { base64 } = response(at('jit.alice'), { inResponseTo: req.id, name: 'Alice Jit' });
    const res = await postAcs(browser, base64, req.relayState!);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${webOrigin()}/matters`);
    const cookie = cookieOf(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const me = await browser.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: at('jit.alice'), name: 'Alice Jit' });
    expect(me.body.workspace.id).toBe(workspaceId);
    expect(me.body.role).toBe('member');

    const [audit] = await db.getDb().select().from(db.auditEvents)
      .where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'sso.login'))).limit(1);
    expect(audit?.metadata).toMatchObject({ jit: true });

    // The same response (and its request ID) cannot be used again.
    const again = await postAcs(request.agent(http), base64);
    expect(again.status).toBe(401);
  });

  it('valid unsolicited (IdP-initiated) response for an existing member → session', async () => {
    const browser = request.agent(http);
    const res = await postAcs(browser, response(at('owner')).base64);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${webOrigin()}/`);
    expect(cookieOf(res)).toBeTruthy();
    const me = await browser.get('/api/auth/me');
    expect(me.body.role).toBe('owner');
  });

  it('bad signature → 401 (wrong key, and tampered content)', async () => {
    const wrongKey = await postAcs(request(http), response(at('owner'), {}, attacker).base64);
    expect(wrongKey.status).toBe(401);
    expect(cookieOf(wrongKey)).toBeUndefined();

    const { xml } = response(at('bob'));
    const tampered = xml.split(at('bob')).join(at('owner'));
    const res = await postAcs(request(http), Buffer.from(tampered).toString('base64'));
    expect(res.status).toBe(401);
    expect(cookieOf(res)).toBeUndefined();

    const garbage = await postAcs(request(http), Buffer.from('<nope/>').toString('base64'));
    expect(garbage.status).toBe(401);
  });

  it('wrong audience → 401', async () => {
    const res = await postAcs(request(http), response(at('owner'), { audience: 'https://evil.example/sp' }).base64);
    expect(res.status).toBe(401);
    expect(cookieOf(res)).toBeUndefined();
  });

  it('replayed assertion → 401', async () => {
    const { base64 } = response(at('owner'));
    expect((await postAcs(request(http), base64)).status).toBe(302);
    const replay = await postAcs(request(http), base64);
    expect(replay.status).toBe(401);
    expect(cookieOf(replay)).toBeUndefined();
  });

  it('unknown InResponseTo → 401', async () => {
    const res = await postAcs(request(http), response(at('owner'), { inResponseTo: '_never-issued' }).base64);
    expect(res.status).toBe(401);
  });

  it('timestamps: 2-minute clock skew is accepted, older assertions are rejected', async () => {
    const withinSkew = await postAcs(request(http), response(at('owner'), { notOnOrAfterMs: -60_000, notBeforeMs: -5 * 60_000 }).base64);
    expect(withinSkew.status).toBe(302);
    const expired = await postAcs(request(http), response(at('owner'), { notOnOrAfterMs: -3 * 60_000, notBeforeMs: -10 * 60_000 }).base64);
    expect(expired.status).toBe(401);
    const future = await postAcs(request(http), response(at('owner'), { notBeforeMs: 5 * 60_000, notOnOrAfterMs: 10 * 60_000 }).base64);
    expect(future.status).toBe(401);
  });

  it('email outside the configured domains → 403', async () => {
    const res = await postAcs(request(http), response(`mallory@${OTHER_DOMAIN}`).base64);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('domain_not_allowed');
  });

  it('JIT off + unknown user → 403; browsers are forwarded to /sso/callback', async () => {
    expect((await owner.put('/api/sso/config').send(config({ jitProvisioning: false }))).status).toBe(200);
    const res = await postAcs(request(http), response(at('stranger')).base64);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_provisioned');
    expect(cookieOf(res)).toBeUndefined();
    const [u] = await db.getDb().select().from(db.users).where(db.eq(db.users.email, at('stranger')));
    expect(u).toBeUndefined();

    const html = await request(http).post(`/api/sso/acs/${workspaceId}`).set('Accept', 'text/html')
      .type('form').send({ SAMLResponse: response(at('stranger2')).base64 });
    expect(html.status).toBe(403);
    expect(html.text).toContain('/sso/callback?error=not_provisioned');
    expect((await owner.put('/api/sso/config').send(config())).status).toBe(200);
  });

  it('test login (test=1) validates without creating a session', async () => {
    const browser = request.agent(http);
    const start = await browser.get(`/api/sso/login/${workspaceId}?test=1`);
    expect(start.status).toBe(302);
    const r = authnRequestId(start.headers.location);
    const res = await postAcs(browser, response(at('tester'), { inResponseTo: r.id }).base64, r.relayState!);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${webOrigin()}/sso/callback?test=ok&outcome=jit_user`);
    expect(cookieOf(res)).toBeUndefined();
  });

  it('disabled SSO refuses logins', async () => {
    expect((await owner.put('/api/sso/config').send(config({ enabled: false }))).status).toBe(200);
    const res = await postAcs(request(http), response(at('owner')).base64);
    expect(res.status).toBe(403);
    expect((await request(http).get(`/api/sso/login/${workspaceId}`)).status).toBe(403);
    expect((await request(http).post('/api/auth/sso/discover').send({ email: at('owner') })).body.ssoUrl).toBeNull();
    expect((await owner.put('/api/sso/config').send(config())).status).toBe(200);
  });

  it('enforced SSO refuses password login for members of that domain, except owners (break-glass)', async () => {
    // A member with a password, invited before enforcement.
    expect((await owner.post('/api/admin/invitations').send({ email: at('pat'), role: 'member' })).status).toBe(201);
    // Phase 11 — S1: the invitation is accepted once Pat verifies the email (signupVerified opens the link).
    const signup = await signupVerified(request.agent(http), { email: at('pat'), password: PASSWORD, name: 'Pat Member', workspaceName: 'ignored' });
    expect(signup.status).toBe(201);
    expect(signup.body.workspace.id).toBe(workspaceId);
    expect((await request(http).post('/api/auth/login').send({ email: at('pat'), password: PASSWORD })).status).toBe(200);

    // Someone on another domain with their own workspace is not affected by this workspace's policy.
    expect((await request(http).post('/api/auth/signup').send({ email: `zed@${OTHER_DOMAIN}`, password: PASSWORD, name: 'Zed', workspaceName: `Other ${run}` })).status).toBe(201);

    expect((await owner.put('/api/sso/config').send(config({ enforced: true }))).status).toBe(200);
    const refused = await request(http).post('/api/auth/login').send({ email: at('pat'), password: PASSWORD });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/single sign-on/i);
    expect(cookieOf(refused)).toBeUndefined();

    const breakGlass = await request(http).post('/api/auth/login').send({ email: at('owner'), password: PASSWORD });
    expect(breakGlass.status).toBe(200);
    expect(breakGlass.body.role).toBe('owner');

    expect((await request(http).post('/api/auth/login').send({ email: `zed@${OTHER_DOMAIN}`, password: PASSWORD })).status).toBe(200);
    // Wrong password still says "invalid", not "use SSO".
    expect((await request(http).post('/api/auth/login').send({ email: at('pat'), password: 'wrong-password' })).status).toBe(401);

    // Pat can still sign in through SSO.
    const viaSso = await postAcs(request(http), response(at('pat')).base64);
    expect(viaSso.status).toBe(302);

    expect((await owner.put('/api/sso/config').send(config({ enforced: false }))).status).toBe(200);
    expect((await request(http).post('/api/auth/login').send({ email: at('pat'), password: PASSWORD })).status).toBe(200);
    const otherWs = await db.getDb().select({ id: db.workspaces.id }).from(db.workspaces).where(db.eq(db.workspaces.name, `Other ${run}`));
    for (const w of otherWs) await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, w.id));
  });

  it('config routes are admin-only', async () => {
    const member = request.agent(http);
    expect((await member.post('/api/auth/login').send({ email: at('pat'), password: PASSWORD })).status).toBe(200);
    expect((await member.get('/api/sso/config')).status).toBe(403);
    expect((await member.put('/api/sso/config').send(config())).status).toBe(403);
    expect((await request(http).get('/api/sso/config')).status).toBe(401);
  });
});
