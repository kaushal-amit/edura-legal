/**
 * Phase 13 — A1 (persona walkthrough scope): invited people get no workspace of their own (email invitations, Space
 * guests and invite links), copyable invite links (role preset, single use or expiring, revocable) that still need a
 * verified email, the first-run organisation-type question, and the per-person navigation mode.
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signupVerified, verificationTokenFor } from './verify-helper.js';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from invite_links limit 1`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const ok = await reachable();
if (!ok) console.warn('[activation-invites-p13] Postgres (with phase13-a.sql) not reachable: skipping e2e');
const run = randomUUID().slice(0, 8);
const email = (who: string) => `inv-${who}-${run}@e2e.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe.skipIf(!ok)('invites, first-run question and navigation mode', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let workspaceId = '';

  const membershipsOf = async (addr: string) => db.getDb().select({ ws: db.memberships.workspaceId, role: db.memberships.role }).from(db.memberships)
    .innerJoin(db.users, db.eq(db.users.id, db.memberships.userId)).where(db.eq(db.users.email, addr));
  const ownedWorkspaces = async (addr: string) => (await membershipsOf(addr)).filter((m) => m.role === 'owner');

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    owner = request.agent(http);
    const s = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Orla Owner', workspaceName: `Invites ${run}` });
    expect(s.status).toBe(201);
    workspaceId = s.body.workspace.id;
  });
  afterAll(async () => {
    const own = await db.getDb().select({ ws: db.memberships.workspaceId }).from(db.memberships)
      .innerJoin(db.users, db.eq(db.users.id, db.memberships.userId))
      .where(db.and(db.ilike(db.users.email, `%-${run}@e2e.edura.test`), db.eq(db.memberships.role, 'owner')));
    for (const o of own) await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, o.ws));
    await db.getDb().delete(db.users).where(db.ilike(db.users.email, `%-${run}@e2e.edura.test`));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  it('still asks for a workspace name when nobody invited the person', async () => {
    const r = await request(http).post('/api/auth/signup').send({ email: email('solo'), password: PASSWORD, name: 'Solo' });
    expect(r.status).toBe(400);
  });

  it('creates no workspace for an invited member; verifying the email joins and signs them in', async () => {
    expect((await owner.post('/api/admin/invitations').send({ email: email('member'), role: 'member' })).status).toBe(201);
    const a = request.agent(http);
    const s = await a.post('/api/auth/signup').send({ email: email('member'), password: PASSWORD, name: 'Mia Member', workspaceName: 'Ignored' });
    expect(s.status).toBe(201);
    expect(s.body.joinPending).toBe(true);
    expect(s.body.workspace).toBeUndefined();
    expect(await membershipsOf(email('member'))).toEqual([]);
    expect((await a.get('/api/auth/me')).status).toBe(401);
    const ws = await db.getDb().select().from(db.workspaces).where(db.eq(db.workspaces.name, 'Ignored'));
    expect(ws).toHaveLength(0);

    // Signing in before verifying explains what to do (and re-sends the link) instead of failing obscurely.
    const early = await request(http).post('/api/auth/login').send({ email: email('member'), password: PASSWORD });
    expect(early.status).toBe(403);
    expect(early.body.message).toMatch(/Confirm your email/);

    const v = await a.post('/api/auth/verify-email').send({ token: verificationTokenFor(email('member')) });
    expect(v.status).toBe(200);
    expect(v.body.joined.map((j: { workspaceId: string }) => j.workspaceId)).toEqual([workspaceId]);
    expect(v.body.switched).toBe(true);
    const me = await a.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.workspace.id).toBe(workspaceId);
    expect(me.body.role).toBe('member');
    expect(await ownedWorkspaces(email('member'))).toEqual([]);
  });

  it('creates no workspace for a Space guest either', async () => {
    const space = await owner.post('/api/spaces').send({ name: `Client space ${run}` });
    expect(space.status).toBe(201);
    expect((await owner.post(`/api/spaces/${space.body.id}/members`).send({ email: email('guest'), role: 'guest' })).status).toBe(201);
    const g = request.agent(http);
    const s = await g.post('/api/auth/signup').send({ email: email('guest'), password: PASSWORD, name: 'Gil Guest', workspaceName: 'Client Co' });
    expect(s.status).toBe(201);
    expect(s.body.joinPending).toBe(true);
    const v = await g.post('/api/auth/verify-email').send({ token: verificationTokenFor(email('guest')) });
    expect(v.status).toBe(200);
    expect(v.body.switched).toBe(true);
    expect(await membershipsOf(email('guest'))).toEqual([{ ws: workspaceId, role: 'guest' }]);
    expect((await g.get('/api/auth/me')).body.role).toBe('guest');
  });

  it('invite links: role preset, single use, verified email required, revocable', async () => {
    const created = await owner.post('/api/admin/invite-links').send({ role: 'viewer', expiresInDays: 3, singleUse: true });
    expect(created.status).toBe(201);
    expect(created.body.url).toContain('/signup?invite=');
    expect(created.body.link).toMatchObject({ role: 'viewer', singleUse: true, state: 'active', useCount: 0 });
    const token = created.body.token as string;
    // Only the hash is stored.
    const [row] = await db.getDb().select().from(db.inviteLinks).where(db.eq(db.inviteLinks.id, created.body.link.id));
    expect(row!.tokenHash).not.toContain(token);

    const preview = await request(http).post('/api/invite-links/preview').send({ token });
    expect(preview.body).toEqual({ valid: true, workspaceName: `Invites ${run}`, role: 'viewer' });

    const a = request.agent(http);
    const s = await a.post('/api/auth/signup').send({ email: email('linked'), password: PASSWORD, name: 'Lin Linked', inviteToken: token });
    expect(s.status).toBe(201);
    expect(s.body.joinPending).toBe(true);
    expect(await membershipsOf(email('linked'))).toEqual([]); // not before the email is verified
    const v = await a.post('/api/auth/verify-email').send({ token: verificationTokenFor(email('linked')) });
    expect(v.body.joined).toEqual([expect.objectContaining({ workspaceId, role: 'viewer' })]);
    expect((await a.get('/api/auth/me')).body.workspace.id).toBe(workspaceId);

    // Single use: the next person is turned away.
    const again = await request(http).post('/api/auth/signup').send({ email: email('late'), password: PASSWORD, name: 'Late', inviteToken: token });
    expect(again.status).toBe(400);
    expect((await request(http).post('/api/invite-links/preview').send({ token })).body.valid).toBe(false);
    const list = await owner.get('/api/admin/invite-links');
    expect(list.body[0]).toMatchObject({ state: 'used', useCount: 1 });

    // A multi-use link works for a signed-in person with a verified email at once, and stops working when revoked.
    const multi = await owner.post('/api/admin/invite-links').send({ role: 'member', singleUse: false });
    const other = request.agent(http);
    const o = await signupVerified(other, { email: email('other'), password: PASSWORD, name: 'Oli Other', workspaceName: `Other ${run}` });
    const own = o.body.workspace.id;
    const acc = await other.post('/api/invite-links/accept').send({ token: multi.body.token });
    expect(acc.status).toBe(200);
    expect(acc.body).toMatchObject({ joined: true, verificationRequired: false, signInRequired: false, workspaceId });
    const me = await other.get('/api/auth/me');
    expect(me.body.workspace.id).toBe(workspaceId);
    expect(me.body.role).toBe('member');
    expect(own).not.toBe(workspaceId);
    expect((await owner.delete(`/api/admin/invite-links/${multi.body.link.id}`)).status).toBe(204);
    expect((await request(http).post('/api/invite-links/preview').send({ token: multi.body.token })).body.valid).toBe(false);

    // Members cannot create links; only owners create admin links.
    expect((await other.post('/api/admin/invite-links').send({ role: 'member' })).status).toBe(403);
    expect((await a.post('/api/admin/invite-links').send({ role: 'member' })).status).toBe(403);
  });

  it('asks the first-run question and picks the checklist variant', async () => {
    const before = await owner.get('/api/activation');
    expect(before.body.orgType).toBeNull();
    const r = await owner.post('/api/activation/org-type').send({ orgType: 'law_firm' });
    expect(r.status).toBe(200);
    expect(r.body.orgType).toBe('law_firm');
    expect(r.body.profile).toBe('law_firm');
    const ids = r.body.steps.map((s: { id: string }) => s.id);
    expect(ids).toContain('build_chronology');
    expect(ids).not.toContain('intake_portal');
    const other = await owner.post('/api/activation/org-type').send({ orgType: 'other' });
    expect(other.body).toMatchObject({ orgType: 'other', profile: 'in_house' });
    expect((await owner.post('/api/activation/org-type').send({ orgType: 'bank' })).status).toBe(400);
  });

  it('remembers the navigation mode per person (Essentials by default for new accounts)', async () => {
    const first = await owner.get('/api/ui-preferences');
    expect(first.body).toEqual({ navMode: 'essentials', chosen: false });
    const put = await owner.put('/api/ui-preferences').send({ navMode: 'full' });
    expect(put.status).toBe(200);
    expect((await owner.get('/api/ui-preferences')).body).toEqual({ navMode: 'full', chosen: true });
    // A second session (another browser) sees the same choice.
    const again = request.agent(http);
    expect((await again.post('/api/auth/login').send({ email: email('owner'), password: PASSWORD })).status).toBe(200);
    expect((await again.get('/api/ui-preferences')).body.navMode).toBe('full');
    expect((await owner.put('/api/ui-preferences').send({ navMode: 'compact' })).status).toBe(400);
  });
});
