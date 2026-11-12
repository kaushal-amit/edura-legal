/**
 * SCIM 2.0 end to end against an app booted from dist/ and the docker Postgres.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from scim_tokens limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[scim e2e] Postgres with the Phase 2 migration not reachable: skipping');

const run = randomUUID().slice(0, 8);
const DOMAIN = `scim-${run}.edura.test`;
const at = (who: string) => `${who}@${DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
const SCIM_CT = 'application/scim+json';
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';

describe.skipIf(!ok)('SCIM 2.0 e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let token: string;
  let tokenId: string;
  let otherToken: string;
  let ownerUserId: string;

  const scim = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: unknown, tok = token) => {
    let r = request(http)[method](`/api/scim/v2${path}`).set('Authorization', `Bearer ${tok}`).set('Accept', SCIM_CT);
    if (body !== undefined) r = r.set('Content-Type', SCIM_CT).send(JSON.stringify(body));
    return r.buffer(true).parse((res, cb) => {
      let data = '';
      res.on('data', (c: Buffer) => { data += c.toString(); });
      res.on('end', () => { try { cb(null, data ? JSON.parse(data) : {}); } catch { cb(null, { raw: data }); } });
    });
  };

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    const res = await signupVerified(owner, { email: at('owner'), password: PASSWORD, name: 'Olive Owner', workspaceName: `SCIM ${run}` });
    expect(res.status).toBe(201);
    workspaceId = res.body.workspace.id;
    ownerUserId = res.body.user.id;
    const other = request.agent(http);
    const o = await signupVerified(other, { email: at('other-owner'), password: PASSWORD, name: 'Other Owner', workspaceName: `SCIM other ${run}` });
    otherWorkspaceId = o.body.workspace.id;
    otherToken = (await other.post('/api/scim/tokens').send({ name: 'Other IdP' })).body.token;
  });

  afterAll(async () => {
    const d = db.getDb();
    for (const id of [workspaceId, otherWorkspaceId].filter(Boolean)) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, id));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, id));
      await d.delete(db.scimTokens).where(db.eq(db.scimTokens.workspaceId, id));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, id));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%@${DOMAIN}`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* */ }
  });

  it('tokens: created by admins, shown once, stored as sha256', async () => {
    const res = await owner.post('/api/scim/tokens').send({ name: 'Okta' });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^edscim_[A-Za-z0-9_-]{40,}$/);
    token = res.body.token;
    tokenId = res.body.id;
    const list = await owner.get('/api/scim/tokens');
    expect(list.status).toBe(200);
    expect(list.body.find((t: { id: string }) => t.id === tokenId)).toMatchObject({ name: 'Okta', revokedAt: null });
    expect(JSON.stringify(list.body)).not.toContain(token);
    const [row] = await db.getDb().select().from(db.scimTokens).where(db.eq(db.scimTokens.id, tokenId));
    expect(row!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.tokenHash).not.toContain(token);
  });

  it('rejects missing / wrong tokens with a SCIM error', async () => {
    const none = await request(http).get('/api/scim/v2/Users');
    expect(none.status).toBe(401);
    expect(none.headers['content-type']).toContain(SCIM_CT);
    const wrong = await scim('get', '/Users', undefined, 'edscim_' + 'x'.repeat(43));
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ schemas: [ERROR], status: '401' });
  });

  it('discovery endpoints', async () => {
    const spc = await scim('get', '/ServiceProviderConfig');
    expect(spc.status).toBe(200);
    expect(spc.headers['content-type']).toContain(SCIM_CT);
    expect(spc.body.patch.supported).toBe(true);
    expect((await scim('get', '/ResourceTypes')).body.totalResults).toBe(2);
    expect((await scim('get', '/Schemas')).body.Resources.map((s: { id: string }) => s.id)).toEqual([USER, GROUP]);
  });

  let aliceId: string;
  it('creates users (201 + Location), rejects duplicates (409 uniqueness)', async () => {
    const res = await scim('post', '/Users', {
      schemas: [USER], userName: at('Alice'), externalId: 'okta-alice',
      name: { givenName: 'Alice', familyName: 'Archer' }, emails: [{ value: at('alice'), primary: true }], active: true,
    });
    expect(res.status).toBe(201);
    expect(res.headers['content-type']).toContain(SCIM_CT);
    expect(res.body).toMatchObject({ schemas: [USER], userName: at('alice'), displayName: 'Alice Archer', active: true, externalId: 'okta-alice' });
    expect(res.headers.location).toBe(res.body.meta.location);
    aliceId = res.body.id;

    const dup = await scim('post', '/Users', { schemas: [USER], userName: at('alice') });
    expect(dup.status).toBe(409);
    expect(dup.body).toMatchObject({ schemas: [ERROR], status: '409', scimType: 'uniqueness' });

    const invalid = await scim('post', '/Users', { schemas: [USER], userName: 'not-an-email' });
    expect(invalid.status).toBe(400);

    for (const n of ['bea', 'cy']) {
      expect((await scim('post', '/Users', { schemas: [USER], userName: at(n), displayName: n.toUpperCase() })).status).toBe(201);
    }
    const [m] = await db.getDb().select().from(db.memberships)
      .where(db.and(db.eq(db.memberships.workspaceId, workspaceId), db.eq(db.memberships.userId, aliceId)));
    expect(m!.role).toBe('member');
  });

  it('filters by userName / externalId and paginates', async () => {
    const f = await scim('get', `/Users?filter=${encodeURIComponent(`userName eq "${at('ALICE')}"`)}`);
    expect(f.status).toBe(200);
    expect(f.body).toMatchObject({ totalResults: 1, startIndex: 1, itemsPerPage: 1 });
    expect(f.body.Resources[0].id).toBe(aliceId);
    const none = await scim('get', `/Users?filter=${encodeURIComponent('userName eq "nobody@nowhere.test"')}`);
    expect(none.body).toMatchObject({ totalResults: 0, Resources: [] });
    const ext = await scim('get', `/Users?filter=${encodeURIComponent('externalId eq "okta-alice"')}`);
    expect(ext.body.Resources.map((r: { id: string }) => r.id)).toEqual([aliceId]);

    const all = await scim('get', '/Users');
    expect(all.body.totalResults).toBe(4); // owner + 3
    const p1 = await scim('get', '/Users?startIndex=1&count=2');
    const p2 = await scim('get', '/Users?startIndex=3&count=2');
    expect(p1.body).toMatchObject({ totalResults: 4, itemsPerPage: 2, startIndex: 1 });
    expect(p2.body).toMatchObject({ totalResults: 4, itemsPerPage: 2, startIndex: 3 });
    const ids = [...p1.body.Resources, ...p2.body.Resources].map((r: { id: string }) => r.id);
    expect(new Set(ids).size).toBe(4);

    const bad = await scim('get', `/Users?filter=${encodeURIComponent('name.familyName co "x"')}`);
    expect(bad.status).toBe(400);
    expect(bad.body.scimType).toBe('invalidFilter');
  });

  it('PATCH active=false deactivates: sessions deleted, SessionGuard 401, password login refused; reactivation restores', async () => {
    // A member with a password and a live session.
    expect((await owner.post('/api/admin/invitations').send({ email: at('dana'), role: 'member' })).status).toBe(201);
    const dana = request.agent(http);
    const signup = await signupVerified(dana, { email: at('dana'), password: PASSWORD, name: 'Dana Doe', workspaceName: 'ignored' });
    expect(signup.status).toBe(201);
    const danaId = signup.body.user.id;
    expect((await dana.get('/api/auth/me')).status).toBe(200);

    const found = await scim('get', `/Users?filter=${encodeURIComponent(`userName eq "${at('dana')}"`)}`);
    expect(found.body.Resources[0].id).toBe(danaId);

    // Azure AD style: path + string boolean.
    const off = await scim('patch', `/Users/${danaId}`, { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);

    const [u] = await db.getDb().select().from(db.users).where(db.eq(db.users.id, danaId));
    expect(u!.active).toBe(false);
    const s = await db.getDb().select().from(db.sessions).where(db.eq(db.sessions.userId, danaId));
    expect(s).toHaveLength(0);

    expect((await dana.get('/api/auth/me')).status).toBe(401);
    const login = await request(http).post('/api/auth/login').send({ email: at('dana'), password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.message).toMatch(/deactivated/i);

    // Okta style: no path, value object.
    const on = await scim('patch', `/Users/${danaId}`, { schemas: [PATCH], Operations: [{ op: 'replace', value: { active: true } }] });
    expect(on.body.active).toBe(true);
    expect((await request(http).post('/api/auth/login').send({ email: at('dana'), password: PASSWORD })).status).toBe(200);
  });

  it('an active session is refused as soon as the user is deactivated (SessionGuard)', async () => {
    // Session row left in place on purpose: the guard must check users.active itself.
    const agent = request.agent(http);
    expect((await agent.post('/api/auth/login').send({ email: at('dana'), password: PASSWORD })).status).toBe(200);
    const [dana] = await db.getDb().select().from(db.users).where(db.eq(db.users.email, at('dana')));
    await db.getDb().update(db.users).set({ active: false }).where(db.eq(db.users.id, dana!.id));
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    await db.getDb().update(db.users).set({ active: true }).where(db.eq(db.users.id, dana!.id));
  });

  it('PUT replaces attributes; owners cannot be deactivated or deleted', async () => {
    const put = await scim('put', `/Users/${aliceId}`, { schemas: [USER], userName: at('alice'), displayName: 'Alice A. Archer', active: true });
    expect(put.status).toBe(200);
    expect(put.body.displayName).toBe('Alice A. Archer');
    expect(put.body.externalId).toBeUndefined(); // omitted on PUT → cleared

    const own = await scim('patch', `/Users/${ownerUserId}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'active', value: false }] });
    expect(own.status).toBe(400);
    expect(own.body.scimType).toBe('mutability');
    expect((await scim('delete', `/Users/${ownerUserId}`)).status).toBe(400);
    const badPatch = await scim('patch', `/Users/${aliceId}`, { Operations: [{ op: 'replace', path: 'active', value: false }] });
    expect(badPatch.status).toBe(400);
  });

  let groupId: string;
  it('groups: create with members, filter by displayName, membership shown on users, patch add/remove', async () => {
    const [bea] = (await scim('get', `/Users?filter=${encodeURIComponent(`userName eq "${at('bea')}"`)}`)).body.Resources;
    const created = await scim('post', '/Groups', { schemas: [GROUP], displayName: 'Litigation', externalId: 'okta-lit', members: [{ value: aliceId }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ displayName: 'Litigation', externalId: 'okta-lit' });
    expect(created.body.members.map((m: { value: string }) => m.value)).toEqual([aliceId]);
    groupId = created.body.id;
    const [row] = await db.getDb().select().from(db.groups).where(db.eq(db.groups.id, groupId));
    expect(row).toMatchObject({ workspaceId, externalId: 'okta-lit', name: 'Litigation' });

    expect((await scim('post', '/Groups', { schemas: [GROUP], displayName: 'litigation' })).status).toBe(409);

    const f = await scim('get', `/Groups?filter=${encodeURIComponent('displayName eq "Litigation"')}`);
    expect(f.body.totalResults).toBe(1);
    expect((await scim('get', `/Groups?excludedAttributes=members`)).body.Resources[0].members).toBeUndefined();

    const alice = await scim('get', `/Users/${aliceId}`);
    expect(alice.body.groups).toEqual([expect.objectContaining({ value: groupId, display: 'Litigation' })]);

    const add = await scim('patch', `/Groups/${groupId}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: bea.id }] }] });
    expect(add.status).toBe(200);
    expect(add.body.members.map((m: { value: string }) => m.value).sort()).toEqual([aliceId, bea.id].sort());

    const rm = await scim('patch', `/Groups/${groupId}`, { schemas: [PATCH], Operations: [
      { op: 'remove', path: `members[value eq "${aliceId}"]` },
      { op: 'replace', path: 'displayName', value: 'Litigation Team' },
    ] });
    expect(rm.body.displayName).toBe('Litigation Team');
    expect(rm.body.members.map((m: { value: string }) => m.value)).toEqual([bea.id]);

    // Members must belong to this workspace.
    const [otherOwner] = await db.getDb().select().from(db.users).where(db.eq(db.users.email, at('other-owner')));
    const foreign = await scim('patch', `/Groups/${groupId}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: otherOwner!.id }] }] });
    expect(foreign.status).toBe(400);

    const put = await scim('put', `/Groups/${groupId}`, { schemas: [GROUP], displayName: 'Litigation Team', members: [{ value: aliceId }] });
    expect(put.body.members.map((m: { value: string }) => m.value)).toEqual([aliceId]);
  });

  it('SCIM group membership changes apply to ethical walls immediately (screening cache invalidated)', async () => {
    const dana = request.agent(http);
    expect((await dana.post('/api/auth/login').send({ email: at('dana'), password: PASSWORD })).status).toBe(200);
    const [danaRow] = await db.getDb().select().from(db.users).where(db.eq(db.users.email, at('dana')));
    const project = await dana.post('/api/projects').send({ name: `Walled ${run}` });
    expect(project.status).toBe(201);
    const projectId = project.body.id;

    const grp = await scim('post', '/Groups', { schemas: [GROUP], displayName: 'Screened team' });
    expect(grp.status).toBe(201);
    const [wall] = await db.getDb().insert(db.ethicalWalls).values({ workspaceId, name: `Wall ${run}`, createdBy: ownerUserId }).returning();
    await db.getDb().insert(db.ethicalWallResources).values({ wallId: wall!.id, resourceType: 'project', resourceId: projectId });
    await db.getDb().insert(db.ethicalWallPrincipals).values({ wallId: wall!.id, principalType: 'group', principalId: grp.body.id });

    // Warm the per-user screening cache: Dana is not in the screened group yet.
    expect((await dana.get(`/api/projects/${projectId}`)).status).toBe(200);

    const add = await scim('patch', `/Groups/${grp.body.id}`, { schemas: [PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: danaRow!.id }] }] });
    expect(add.status).toBe(200);
    expect((await dana.get(`/api/projects/${projectId}`)).status).toBe(404);

    const rm = await scim('patch', `/Groups/${grp.body.id}`, { schemas: [PATCH], Operations: [{ op: 'remove', path: `members[value eq "${danaRow!.id}"]` }] });
    expect(rm.status).toBe(200);
    expect((await dana.get(`/api/projects/${projectId}`)).status).toBe(200);

    await db.getDb().delete(db.ethicalWalls).where(db.eq(db.ethicalWalls.id, wall!.id));
    await db.getDb().delete(db.projects).where(db.eq(db.projects.id, projectId));
    expect((await scim('delete', `/Groups/${grp.body.id}`)).status).toBe(204);
  });

  it('is scoped to the token workspace', async () => {
    expect((await scim('get', `/Users/${aliceId}`, undefined, otherToken)).status).toBe(404);
    expect((await scim('get', `/Groups/${groupId}`, undefined, otherToken)).status).toBe(404);
    const list = await scim('get', '/Users', undefined, otherToken);
    expect(list.body.Resources.map((r: { userName: string }) => r.userName)).toEqual([at('other-owner')]);
    expect((await scim('patch', `/Users/${aliceId}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'active', value: false }] }, otherToken)).status).toBe(404);
  });

  it('a person in two workspaces: one workspace deactivating them does not lock them out of the other', async () => {
    const other = await scim('post', '/Users', { schemas: [USER], userName: at('alice') }, otherToken);
    expect(other.status).toBe(201);
    expect(other.body.id).toBe(aliceId);
    const off = await scim('patch', `/Users/${aliceId}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'active', value: false }] }, otherToken);
    expect(off.body.active).toBe(false);
    const [u] = await db.getDb().select().from(db.users).where(db.eq(db.users.id, aliceId));
    expect(u!.active).toBe(true);
    expect((await scim('get', `/Users/${aliceId}`)).body.active).toBe(true);
    // Renaming a shared account is refused.
    const rename = await scim('patch', `/Users/${aliceId}`, { schemas: [PATCH], Operations: [{ op: 'replace', path: 'userName', value: at('alice2') }] }, otherToken);
    expect(rename.status).toBe(400);
  });

  it('DELETE removes the membership; DELETE group works', async () => {
    expect((await scim('delete', `/Groups/${groupId}`)).status).toBe(204);
    expect((await scim('get', `/Groups/${groupId}`)).status).toBe(404);
    const [cy] = (await scim('get', `/Users?filter=${encodeURIComponent(`userName eq "${at('cy')}"`)}`)).body.Resources;
    expect((await scim('delete', `/Users/${cy.id}`)).status).toBe(204);
    expect((await scim('get', `/Users/${cy.id}`)).status).toBe(404);
    const m = await db.getDb().select().from(db.memberships).where(db.eq(db.memberships.userId, cy.id));
    expect(m).toHaveLength(0);
  });

  it('accepts application/json bodies too, and rejects malformed SCIM JSON', async () => {
    const res = await request(http).post('/api/scim/v2/Users').set('Authorization', `Bearer ${token}`)
      .send({ schemas: [USER], userName: at('json') });
    expect(res.status).toBe(201);
    const broken = await request(http).post('/api/scim/v2/Users').set('Authorization', `Bearer ${token}`)
      .set('Content-Type', SCIM_CT).send('{"userName": ');
    expect(broken.status).toBe(400);
  });

  it('audits provisioning and token events', async () => {
    const rows = await db.getDb().select({ action: db.auditEvents.action }).from(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
    const actions = rows.map((r) => r.action);
    expect(actions).toContain('scim.token');
    expect(actions).toContain('scim.provision');
  });

  it('revoked tokens are rejected', async () => {
    expect((await owner.delete(`/api/scim/tokens/${tokenId}`)).status).toBe(204);
    const res = await scim('get', '/Users');
    expect(res.status).toBe(401);
    expect(res.body.schemas).toEqual([ERROR]);
    const list = await owner.get('/api/scim/tokens');
    expect(list.body.find((t: { id: string }) => t.id === tokenId).revokedAt).toBeTruthy();
  });
});
