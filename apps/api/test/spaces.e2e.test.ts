/**
 * Spaces, guests, groups and ethical walls: e2e against the compiled API (dist/) and the docker Postgres.
 * Security-critical negative cases: guest isolation before/after two-sided approval, walls blocking
 * owner and admin, guest 403s on internal areas. Skipped when the DB is unreachable.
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
const guestGuard = require('../dist/common/guest.guard.js') as typeof import('../src/common/guest.guard.js');

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from spaces limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[spaces e2e] Postgres not reachable / not migrated: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@spaces.edura.test`;
const PASSWORD = 'correct-horse-battery';

describe('GuestGuard allow-list (pure)', () => {
  const may = guestGuard.guestMayAccess;
  it('allows spaces, auth, notifications and read access to shareable resources', () => {
    expect(may('GET', '/api/spaces')).toBe(true);
    expect(may('POST', '/api/spaces/:id/resources/:rid/approve')).toBe(true);
    expect(may('GET', '/api/auth/me')).toBe(true);
    expect(may('GET', '/api/notifications')).toBe(true);
    expect(may('GET', '/api/projects/:id')).toBe(true);
    expect(may('GET', '/api/projects/:id/files')).toBe(true);
    expect(may('GET', '/api/files/:id/chunks/:chunkId')).toBe(true);
    expect(may('POST', '/api/threads/:id/messages')).toBe(true);
    expect(may('HEAD', '/api/threads/abc')).toBe(true);
  });
  it('denies everything else, including case and trailing-slash variants', () => {
    for (const [m, p] of [
      ['GET', '/api/admin/members'], ['GET', '/api/ADMIN/members'], ['GET', '/api/admin/members/'],
      ['GET', '/api/workflows'], ['GET', '/api/library'], ['GET', '/api/sources'], ['GET', '/api/connectors'],
      ['GET', '/api/connectors/available'], ['GET', '/api/projects'], ['POST', '/api/projects'], ['GET', '/api/groups'],
      ['GET', '/api/walls'], ['GET', '/api/agents/runs'], ['GET', '/api/insights/overview'], ['GET', '/api/watch/items'],
      ['PATCH', '/api/projects/:id'], ['DELETE', '/api/projects/:id'], ['POST', '/api/projects/:id/share'],
      ['POST', '/api/threads'], ['POST', '/api/threads/:id/share'], ['DELETE', '/api/threads/:id'],
      ['POST', '/api/grids/:id/run'], ['POST', '/api/contracts'], ['GET', '/api/playbooks'],
      ['GET', '/api/admin'], ['GET', '/api/spacesx'], ['GET', '/api/agent-schedules'], ['GET', '/api/scim/v2/Users'],
    ] as const) {
      expect(may(m, p), `${m} ${p}`).toBe(false);
    }
  });
});

describe.skipIf(!hasDb)('Spaces e2e', () => {
  let app: INestApplication;
  let http: ReturnType<INestApplication['getHttpServer']>;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let alice: ReturnType<typeof request.agent>;
  let bob: ReturnType<typeof request.agent>;
  let guest: ReturnType<typeof request.agent>;
  let outsider: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let otherWorkspaceId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    http = app.getHttpServer();
    [owner, admin, alice, bob, guest, outsider] = Array.from({ length: 6 }, () => request.agent(http));

    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `Spaces ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ids.owner = o.body.user.id;
    for (const [who, role] of [['admin', 'admin'], ['alice', 'member'], ['bob', 'member']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    for (const [agent, who, name] of [[admin, 'admin', 'Ada Admin'], [alice, 'alice', 'Alice Member'], [bob, 'bob', 'Bob Member']] as const) {
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name, workspaceName: 'x' });
      expect(r.status).toBe(201);
      expect(r.body.workspace.id).toBe(workspaceId);
      ids[who] = r.body.user.id;
    }
    const x = await signupVerified(outsider, { email: email('outsider'), password: PASSWORD, name: 'Otto Outsider', workspaceName: `Other ${run}` });
    otherWorkspaceId = x.body.workspace.id;
  });

  afterAll(async () => {
    const d = db.getDb();
    for (const ws of [workspaceId, otherWorkspaceId].filter(Boolean)) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, ws));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, ws));
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, ws));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, ws));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    }
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@spaces.edura.test`));
    await app?.close();
    await db.closeDb();
    try {
      (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect();
    } catch { /* redis never opened */ }
  });

  describe('spaces and guest onboarding', () => {
    it('creates a space with the creator as host and two-sided approval on by default', async () => {
      const r = await owner.post('/api/spaces').send({ name: 'Acme deal room', counterpartyName: 'Acme Corp' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ name: 'Acme deal room', myRole: 'host', canManage: true, requireGuestApproval: true });
      expect(r.body.members).toEqual([expect.objectContaining({ userId: ids.owner, role: 'host' })]);
      ids.space = r.body.id;
    });

    it('adds an internal member and refuses to add internal users as guests', async () => {
      const r = await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('alice'), role: 'member' });
      expect(r.status).toBe(201);
      expect(r.body.members.map((m: { userId: string }) => m.userId)).toContain(ids.alice);
      expect((await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('bob'), role: 'guest' })).status).toBe(400);
      // A plain member cannot manage membership.
      expect((await alice.post(`/api/spaces/${ids.space}/members`).send({ email: email('bob'), role: 'member' })).status).toBe(403);
    });

    it('invites a guest: workspace invitation (role guest) + pending space membership', async () => {
      const r = await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('guest'), role: 'guest' });
      expect(r.status).toBe(201);
      expect(r.body.pendingGuests).toEqual([expect.objectContaining({ email: email('guest') })]);
      const [inv] = await db.getDb().select().from(db.invitations)
        .where(db.and(db.eq(db.invitations.workspaceId, workspaceId), db.eq(db.invitations.email, email('guest'))));
      expect(inv?.role).toBe('guest');
    });

    it('the guest signs up into the workspace as guest and is attached on first /spaces load', async () => {
      const s = await signupVerified(guest, { email: email('guest'), password: PASSWORD, name: 'Gina Guest', workspaceName: 'x' });
      expect(s.status).toBe(201);
      expect(s.body).toMatchObject({ role: 'guest', workspace: { id: workspaceId } });
      ids.guest = s.body.user.id;
      const list = await guest.get('/api/spaces');
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).toMatchObject({ id: ids.space, myRole: 'guest', canManage: false, guestCount: 1 });
      const detail = await owner.get(`/api/spaces/${ids.space}`);
      expect(detail.body.pendingGuests).toHaveLength(0);
      expect(detail.body.members).toContainEqual(expect.objectContaining({ userId: ids.guest, role: 'guest' }));
    });

    it('non-members cannot see the space; other workspaces get 404', async () => {
      expect((await bob.get(`/api/spaces/${ids.space}`)).status).toBe(404);
      expect((await bob.get('/api/spaces')).body).toHaveLength(0);
      expect((await outsider.get(`/api/spaces/${ids.space}`)).status).toBe(404);
      expect((await admin.get(`/api/spaces/${ids.space}`)).status).toBe(200); // workspace admin oversight
    });
  });

  describe('guest restrictions (GuestGuard)', () => {
    it('guest gets 403 on admin, workflows, library and other internal areas', async () => {
      for (const path of [
        '/api/admin/members', '/api/admin/settings', '/api/admin/audit', '/api/workflows', '/api/library', '/api/sources',
        '/api/agents/runs', '/api/groups', '/api/walls', '/api/ADMIN/members', '/api/admin/members/',
      ]) {
        const r = await guest.get(path);
        expect(r.status, path).toBe(403);
        expect(r.body.statusCode).toBe(403);
      }
      expect((await guest.post('/api/projects').send({ name: 'Mine' })).status).toBe(403);
      expect((await guest.post('/api/threads').send({})).status).toBe(403);
      expect((await guest.post('/api/spaces').send({ name: 'Guest space' })).status).toBe(403);
      expect((await guest.get('/api/auth/me')).status).toBe(200);
    });

    it('a guest cannot list projects they were not given', async () => {
      const p = await alice.post('/api/projects').send({ name: `Alice confidential ${run}` });
      expect(p.status).toBe(201);
      ids.project = p.body.id;
      const kb = await owner.post('/api/projects').send({ name: `Firm KB ${run}` });
      ids.kb = kb.body.id;
      const list = await guest.get('/api/projects');
      expect(list.status).toBe(403);
      expect(JSON.stringify(list.body)).not.toContain(ids.project);
      expect((await guest.get(`/api/projects/${ids.project}`)).status).toBe(404);
      expect((await guest.get(`/api/projects/${ids.project}/files`)).status).toBe(404);
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(404);
    });
  });

  describe('two-sided approval', () => {
    it('a member requests a share: pending, waiting for a host', async () => {
      const r = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.project, permission: 'view' });
      expect(r.status).toBe(201);
      const res = r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.project);
      expect(res).toMatchObject({ status: 'pending', hostApprovedBy: null, guestApprovedBy: null, needsGuestApproval: true });
      ids.sr = res.id;
      // Duplicate request is refused; only the owner of a resource may share it.
      expect((await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.project })).status).toBe(409);
      expect((await owner.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: randomUUID() })).status).toBe(404);
      expect((await guest.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.project })).status).toBe(403);
    });

    it('the guest cannot open the project before both approvals', async () => {
      expect((await guest.get(`/api/projects/${ids.project}`)).status).toBe(404);
      const g = await guest.get(`/api/spaces/${ids.space}`);
      const res = g.body.resources.find((x: { id: string }) => x.id === ids.sr);
      expect(res).toMatchObject({ status: 'pending', link: null, canRevoke: false });
      // The guest cannot approve the host side first.
      expect(res.canApproveAs).toBe('guest');
    });

    it('a host approves: still pending until the guest side approves', async () => {
      const r = await owner.post(`/api/spaces/${ids.space}/resources/${ids.sr}/approve`).send({});
      expect(r.status).toBe(200);
      const res = r.body.resources.find((x: { id: string }) => x.id === ids.sr);
      expect(res).toMatchObject({ status: 'pending', hostApprovedBy: { id: ids.owner }, guestApprovedBy: null, canApproveAs: null });
      expect((await owner.post(`/api/spaces/${ids.space}/resources/${ids.sr}/approve`).send({})).status).toBe(403);
      expect((await guest.get(`/api/projects/${ids.project}`)).status).toBe(404);
      expect((await guest.get(`/api/projects/${ids.project}/files`)).status).toBe(404);
    });

    it('after the guest approves, the guest can view (not edit) the project', async () => {
      const r = await guest.post(`/api/spaces/${ids.space}/resources/${ids.sr}/approve`).send({});
      expect(r.status).toBe(200);
      const res = r.body.resources.find((x: { id: string }) => x.id === ids.sr);
      expect(res).toMatchObject({ status: 'approved', guestApprovedBy: { id: ids.guest }, link: `/vault/${ids.project}` });
      const p = await guest.get(`/api/projects/${ids.project}`);
      expect(p.status).toBe(200);
      expect(p.body.permission).toBe('view');
      expect((await guest.get(`/api/projects/${ids.project}/files`)).status).toBe(200);
      expect((await guest.patch(`/api/projects/${ids.project}`).send({ name: 'pwned' })).status).toBe(403);
      // Still no project listing for guests, and Bob (not a space member) gains nothing.
      expect((await guest.get('/api/projects')).status).toBe(403);
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(404);
    });

    it('activity lists the space events', async () => {
      const r = await guest.get(`/api/spaces/${ids.space}/activity`);
      expect(r.status).toBe(200);
      const actions = r.body.map((e: { action: string }) => e.action);
      expect(actions).toEqual(expect.arrayContaining(['space.create', 'space.member_add', 'space.resource_request', 'space.resource_approve']));
    });

    it('a host revokes: the guest loses access immediately', async () => {
      expect((await guest.post(`/api/spaces/${ids.space}/resources/${ids.sr}/revoke`)).status).toBe(403);
      const r = await owner.post(`/api/spaces/${ids.space}/resources/${ids.sr}/revoke`);
      expect(r.status).toBe(200);
      expect((await guest.get(`/api/projects/${ids.project}`)).status).toBe(404);
      // A revoked share is hidden from guests.
      const g = await guest.get(`/api/spaces/${ids.space}`);
      expect(g.body.resources.find((x: { id: string }) => x.id === ids.sr)).toBeUndefined();
    });

    it('either side can reject a pending share', async () => {
      const t = await alice.post('/api/threads').send({});
      expect(t.status).toBe(201);
      ids.thread = t.body.id;
      const r = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'thread', resourceId: ids.thread, permission: 'edit' });
      const sr = r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.thread);
      const rej = await guest.post(`/api/spaces/${ids.space}/resources/${sr.id}/reject`).send({ note: 'not needed' });
      expect(rej.status).toBe(200);
      expect((await guest.get(`/api/threads/${ids.thread}`)).status).toBe(404);
      expect((await owner.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({})).status).toBe(409);
    });

    it('the resource picker leaves out projects in the recycle bin', async () => {
      const keep = await owner.post('/api/projects').send({ name: `Picker keep ${run}` });
      const gone = await owner.post('/api/projects').send({ name: `Picker gone ${run}` });
      expect((await owner.delete(`/api/projects/${gone.body.id}`)).status).toBeLessThan(300);
      const pick = await owner.get(`/api/spaces/${ids.space}/shareable`).query({ q: `Picker ` });
      expect(pick.status).toBe(200);
      const found = (pick.body as { resourceId: string }[]).map((r) => r.resourceId);
      expect(found).toContain(keep.body.id);
      expect(found).not.toContain(gone.body.id);
    });

    it('without guests (or with guest approval off) a host share is approved at once', async () => {
      const s = await owner.post('/api/spaces').send({ name: 'Internal prep', requireGuestApproval: false });
      ids.space2 = s.body.id;
      await owner.post(`/api/spaces/${ids.space2}/members`).send({ email: email('bob'), role: 'member' });
      const p = await owner.post('/api/projects').send({ name: `Prep ${run}` });
      ids.prep = p.body.id;
      expect((await bob.get(`/api/projects/${ids.prep}`)).status).toBe(404);
      const r = await owner.post(`/api/spaces/${ids.space2}/resources`).send({ resourceType: 'project', resourceId: ids.prep, permission: 'edit' });
      expect(r.body.resources[0]).toMatchObject({ status: 'approved' });
      const b = await bob.get(`/api/projects/${ids.prep}`);
      expect(b.status).toBe(200);
      expect(b.body.permission).toBe('edit');
      // Archiving the space withdraws the grant.
      await owner.patch(`/api/spaces/${ids.space2}`).send({ status: 'archived' });
      expect((await bob.get(`/api/projects/${ids.prep}`)).status).toBe(404);
    });
  });

  describe('groups and ethical walls', () => {
    it('groups are admin-only; SCIM groups are read-only', async () => {
      expect((await alice.get('/api/groups')).status).toBe(403);
      const g = await owner.post('/api/groups').send({ name: 'Litigation', userIds: [ids.admin] });
      expect(g.status).toBe(201);
      expect(g.body.members.map((m: { id: string }) => m.id)).toEqual([ids.admin]);
      ids.group = g.body.id;
      expect((await owner.post('/api/groups').send({ name: 'Bad', userIds: [randomUUID()] })).status).toBe(400);
      const [scim] = await db.getDb().insert(db.groups).values({ workspaceId, name: 'IdP group', externalId: `ext-${run}` }).returning();
      ids.scimGroup = scim!.id;
      expect((await owner.patch(`/api/groups/${scim!.id}`).send({ name: 'renamed' })).status).toBe(403);
      expect((await owner.put(`/api/groups/${scim!.id}/members`).send({ userIds: [] })).status).toBe(403);
      const list = await owner.get('/api/groups');
      expect(list.body.find((x: { id: string }) => x.id === scim!.id)).toMatchObject({ readOnly: true });
    });

    it('a wall blocks the resource owner and an admin (via a group), but not others', async () => {
      const p = await owner.post('/api/projects').send({ name: `Walled ${run}` });
      ids.walled = p.body.id;
      expect((await owner.post(`/api/projects/${ids.walled}/share`).send({ email: email('bob'), permission: 'view' })).status).toBe(204);
      expect((await admin.get(`/api/projects/${ids.walled}`)).status).toBe(200);

      const w = await admin.post('/api/walls').send({
        name: 'Acme conflict', reason: 'Firm acts for the counterparty',
        resources: [{ resourceType: 'project', resourceId: ids.walled }],
        principals: [{ principalType: 'user', principalId: ids.owner }, { principalType: 'group', principalId: ids.group }],
      });
      expect(w.status).toBe(201);
      expect(w.body.principals).toHaveLength(2);
      expect(w.body.resources[0]).toMatchObject({ resourceType: 'project', title: `Walled ${run}` });
      ids.wall = w.body.id;

      expect((await owner.get(`/api/projects/${ids.walled}`)).status).toBe(404);
      expect((await owner.get(`/api/projects/${ids.walled}/files`)).status).toBe(404);
      expect((await owner.delete(`/api/projects/${ids.walled}`)).status).toBe(404);
      expect((await admin.get(`/api/projects/${ids.walled}`)).status).toBe(404);
      expect((await bob.get(`/api/projects/${ids.walled}`)).status).toBe(200);
      // Admins still manage walls while screened by them.
      expect((await admin.get('/api/walls')).body.map((x: { id: string }) => x.id)).toContain(ids.wall);
      expect((await alice.get('/api/walls')).status).toBe(403);
      // A group that screens a wall cannot be deleted silently.
      expect((await owner.delete(`/api/groups/${ids.group}`)).status).toBe(409);
    });

    it('a wall overrides space grants too, and walled resources show as restricted', async () => {
      const r = await owner.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.kb });
      expect(r.status).toBe(201);
      const sr = r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.kb);
      await guest.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({});
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(200);
      const upd = await owner.patch(`/api/walls/${ids.wall}`).send({
        resources: [{ resourceType: 'project', resourceId: ids.walled }, { resourceType: 'project', resourceId: ids.kb }],
        principals: [{ principalType: 'user', principalId: ids.guest }, { principalType: 'user', principalId: ids.owner }, { principalType: 'group', principalId: ids.group }],
      });
      expect(upd.status).toBe(200);
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(404);
      const g = await guest.get(`/api/spaces/${ids.space}`);
      expect(g.body.resources.find((x: { id: string }) => x.id === sr.id)).toMatchObject({ title: 'Restricted resource', link: null });
    });

    it('deactivating the wall restores access', async () => {
      const r = await owner.patch(`/api/walls/${ids.wall}`).send({ active: false });
      expect(r.status).toBe(200);
      expect((await owner.get(`/api/projects/${ids.walled}`)).status).toBe(200);
      expect((await admin.get(`/api/projects/${ids.walled}`)).status).toBe(200);
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(200);
      expect((await owner.delete(`/api/walls/${ids.wall}`)).status).toBe(204);
      expect((await owner.delete(`/api/groups/${ids.group}`)).status).toBe(204);
    });

    it('wall validation rejects resources from other workspaces', async () => {
      const p = await outsider.post('/api/projects').send({ name: 'Elsewhere' });
      const r = await owner.post('/api/walls').send({ name: 'x', resources: [{ resourceType: 'project', resourceId: p.body.id }], principals: [] });
      expect(r.status).toBe(400);
      const pick = await owner.get(`/api/walls/resources?type=project&q=${encodeURIComponent('Walled')}`);
      expect(pick.status).toBe(200);
      expect(pick.body.map((x: { resourceId: string }) => x.resourceId)).toContain(ids.walled);
    });
  });

  describe('membership changes', () => {
    it('removing a guest from the space removes their access', async () => {
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(200);
      const r = await owner.delete(`/api/spaces/${ids.space}/members/${ids.guest}`);
      expect(r.status).toBe(200);
      expect((await guest.get(`/api/projects/${ids.kb}`)).status).toBe(404);
      expect((await guest.get(`/api/spaces/${ids.space}`)).status).toBe(404);
    });

    it('only the owner (or an admin) deletes a space', async () => {
      expect((await alice.delete(`/api/spaces/${ids.space}`)).status).toBe(403);
      expect((await owner.delete(`/api/spaces/${ids.space}`)).status).toBe(204);
      expect((await owner.get(`/api/spaces/${ids.space}`)).status).toBe(404);
    });
  });
});
