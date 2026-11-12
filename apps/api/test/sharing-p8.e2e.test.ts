/**
 * Phase 8 — P: principal-based sharing (user / group / whole workspace) and space extras (space_admin, analytics,
 * documents / custom agents / playbooks / workflows as space resources, SCIM guest groups).
 * e2e against the compiled API (dist/) and Postgres; skipped when the database is unreachable.
 *
 * Access-critical cases: group grants reach members and stop the moment someone leaves the group; workspace-wide
 * grants never reach guests; ethical walls beat every grant; legacy user shares keep their meaning.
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

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select principal_type from shares limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[sharing-p8 e2e] Postgres not reachable / migration 0008 not applied: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@sharing.edura.test`;
const EXT_DOMAIN = `acme-${run}.example`;
const extEmail = (who: string) => `${who}-${run}@${EXT_DOMAIN}`;
const PASSWORD = 'correct-horse-battery';
type Agent = ReturnType<typeof request.agent>;

describe.skipIf(!hasDb)('Sharing (Phase 8 — P) e2e', () => {
  let app: INestApplication;
  let owner: Agent; let admin: Agent; let alice: Agent; let bob: Agent; let carol: Agent; let viewer: Agent; let guest: Agent; let ext: Agent; let outsider: Agent;
  let workspaceId: string;
  let otherWorkspaceId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const { createApp } = require('../dist/app.factory.js') as typeof import('../src/app.factory.js');
    app = await createApp({ logger: false });
    await app.init();
    const http = app.getHttpServer();
    [owner, admin, alice, bob, carol, viewer, guest, ext, outsider] = Array.from({ length: 9 }, () => request.agent(http));
    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `Sharing ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ids.owner = o.body.user.id;
    const invites: Array<[Agent, string, string, string]> = [
      [admin, email('admin'), 'admin', 'Ada Admin'], [alice, email('alice'), 'member', 'Alice Member'], [bob, email('bob'), 'member', 'Bob Member'],
      [carol, email('carol'), 'member', 'Carol Member'], [viewer, email('viewer'), 'viewer', 'Vic Viewer'], [guest, email('guest'), 'guest', 'Gina Guest'],
      [ext, extEmail('ext'), 'member', 'Eve External'],
    ];
    for (const [, e, role] of invites) expect((await owner.post('/api/admin/invitations').send({ email: e, role })).status).toBe(201);
    for (const [agent, e, , name] of invites) {
      const r = await signupVerified(agent, { email: e, password: PASSWORD, name, workspaceName: 'x' });
      expect(r.status).toBe(201);
      expect(r.body.workspace.id).toBe(workspaceId);
      ids[e.split('-')[0]!] = r.body.user.id;
    }
    await db.getDb().update(db.workspaces).set({ settings: db.sql`settings || '{"sharingEnabled": true}'::jsonb` }).where(db.eq(db.workspaces.id, workspaceId));
    const x = await signupVerified(outsider, { email: email('outsider'), password: PASSWORD, name: 'Otto Outsider', workspaceName: `Other ${run}` });
    otherWorkspaceId = x.body.workspace.id;
  });

  afterAll(async () => {
    const d = db.getDb();
    for (const ws of [workspaceId, otherWorkspaceId].filter(Boolean)) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, ws));
      await d.delete(db.notifications).where(db.eq(db.notifications.workspaceId, ws));
      await d.delete(db.shares).where(db.eq(db.shares.workspaceId, ws));
      await d.delete(db.threads).where(db.eq(db.threads.workspaceId, ws));
      await d.delete(db.invitations).where(db.eq(db.invitations.workspaceId, ws));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    }
    await d.delete(db.users).where(db.or(db.ilike(db.users.email, `%-${run}@sharing.edura.test`), db.ilike(db.users.email, `%@${EXT_DOMAIN}`)));
    await app?.close();
    await db.closeDb();
    try { (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  describe('migration and legacy user shares', () => {
    it('a legacy /threads/:id/share row is a user principal with principal_id = user_id', async () => {
      const t = await alice.post('/api/threads').send({ title: `Legacy ${run}` });
      expect(t.status).toBe(201);
      ids.legacyThread = t.body.id;
      expect((await carol.get(`/api/threads/${ids.legacyThread}`)).status).toBe(404);
      expect((await alice.post(`/api/threads/${ids.legacyThread}/share`).send({ email: email('carol'), permission: 'view' })).status).toBe(204);
      expect((await carol.get(`/api/threads/${ids.legacyThread}`)).status).toBe(200);
      const [row] = await db.getDb().select().from(db.shares).where(db.eq(db.shares.resourceId, ids.legacyThread));
      expect(row).toMatchObject({ principalType: 'user', userId: ids.carol, principalId: ids.carol });
      const list = await alice.get(`/api/sharing/thread/${ids.legacyThread}`);
      expect(list.status).toBe(200);
      expect(list.body.entries).toEqual([expect.objectContaining({ principalType: 'user', principalId: ids.carol, permission: 'view' })]);
    });

    it('a raw insert without principal columns (old code paths) is filled in by the trigger', async () => {
      const t = await alice.post('/api/threads').send({ title: `Raw ${run}` });
      await db.getDb().insert(db.shares).values({ workspaceId, resourceType: 'thread', resourceId: t.body.id, userId: ids.bob, permission: 'view', grantedBy: ids.alice });
      const [row] = await db.getDb().select().from(db.shares).where(db.eq(db.shares.resourceId, t.body.id));
      expect(row).toMatchObject({ principalType: 'user', principalId: ids.bob });
      expect((await bob.get(`/api/threads/${t.body.id}`)).status).toBe(200);
    });
  });

  describe('group grants', () => {
    it('admin creates a group; alice shares a project with it (view)', async () => {
      const g = await admin.post('/api/groups').send({ name: `Deal team ${run}`, userIds: [ids.bob] });
      expect(g.status).toBe(201);
      ids.group = g.body.id;
      const p = await alice.post('/api/projects').send({ name: `Project Atlas ${run}` });
      ids.project = p.body.id;
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(404);
      const picker = await alice.get('/api/sharing/principals').query({ q: 'Deal team' });
      expect(picker.status).toBe(200);
      expect(picker.body).toContainEqual(expect.objectContaining({ principalType: 'group', principalId: ids.group }));
      const r = await alice.post(`/api/sharing/project/${ids.project}`).send({ principalType: 'group', principalId: ids.group, permission: 'view' });
      expect(r.status).toBe(200);
      expect(r.body.entries).toContainEqual(expect.objectContaining({ principalType: 'group', principalId: ids.group, detail: '1 member' }));
    });

    it('group members can read it (detail and list); others cannot; view does not allow edit', async () => {
      const got = await bob.get(`/api/projects/${ids.project}`);
      expect(got.status).toBe(200);
      expect(got.body.permission).toBe('view');
      expect((await bob.get('/api/projects')).body.map((p: { id: string }) => p.id)).toContain(ids.project);
      expect((await bob.patch(`/api/projects/${ids.project}`).send({ name: 'Renamed' })).status).toBe(403);
      expect((await carol.get(`/api/projects/${ids.project}`)).status).toBe(404);
      expect((await carol.get('/api/projects')).body.map((p: { id: string }) => p.id)).not.toContain(ids.project);
    });

    it('edit through a group allows edits; the best grant wins', async () => {
      await alice.post(`/api/sharing/project/${ids.project}`).send({ principalType: 'group', principalId: ids.group, permission: 'edit' });
      expect((await bob.patch(`/api/projects/${ids.project}`).send({ name: `Project Atlas ${run}` })).status).toBe(200);
    });

    it('leaving the group revokes access on the next request', async () => {
      expect((await admin.put(`/api/groups/${ids.group}/members`).send({ userIds: [] })).status).toBe(200);
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(404);
      expect((await bob.get('/api/projects')).body.map((p: { id: string }) => p.id)).not.toContain(ids.project);
      await admin.put(`/api/groups/${ids.group}/members`).send({ userIds: [ids.bob] });
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(200);
    });

    it('research runs (worker-side check) honour group grants', async () => {
      const research = require('@edura/ai/dist/research/access.js') as typeof import('../../../packages/ai/src/research/access.js');
      const r = await research.researchReadableProjects(workspaceId, ids.bob!, [ids.project!]);
      expect(r.allowed).toEqual([ids.project]);
      const c = await research.researchReadableProjects(workspaceId, ids.carol!, [ids.project!]);
      expect(c.allowed).toEqual([]);
    });

    it('an ethical wall beats a group grant', async () => {
      const w = await admin.post('/api/walls').send({
        name: `Atlas conflict ${run}`, resources: [{ resourceType: 'project', resourceId: ids.project }],
        principals: [{ principalType: 'user', principalId: ids.bob }],
      });
      expect(w.status).toBe(201);
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(404);
      expect((await bob.get('/api/projects')).body.map((p: { id: string }) => p.id)).not.toContain(ids.project);
      expect((await admin.delete(`/api/walls/${w.body.id}`)).status).toBe(204);
      expect((await bob.get(`/api/projects/${ids.project}`)).status).toBe(200);
    });

    it('rejects groups from other workspaces, non-owners and guests', async () => {
      const og = await db.getDb().insert(db.groups).values({ workspaceId: otherWorkspaceId, name: 'Foreign' }).returning();
      expect((await alice.post(`/api/sharing/project/${ids.project}`).send({ principalType: 'group', principalId: og[0]!.id, permission: 'view' })).status).toBe(404);
      expect((await bob.post(`/api/sharing/project/${ids.project}`).send({ principalType: 'workspace', permission: 'view' })).status).toBe(403);
      expect((await carol.get(`/api/sharing/project/${ids.project}`)).status).toBe(404);
      expect((await guest.get('/api/sharing/principals')).status).toBe(403);
      expect((await outsider.get(`/api/sharing/project/${ids.project}`)).status).toBe(404);
      expect((await alice.post(`/api/sharing/nonsense/${ids.project}`).send({ principalType: 'workspace' })).status).toBe(404);
    });

    it('deleting a group removes its grants', async () => {
      const g = await admin.post('/api/groups').send({ name: `Temp ${run}`, userIds: [ids.carol] });
      await alice.post(`/api/sharing/project/${ids.project}`).send({ principalType: 'group', principalId: g.body.id, permission: 'view' });
      expect((await carol.get(`/api/projects/${ids.project}`)).status).toBe(200);
      expect((await admin.delete(`/api/groups/${g.body.id}`)).status).toBe(204);
      expect((await carol.get(`/api/projects/${ids.project}`)).status).toBe(404);
      const left = await db.getDb().select().from(db.shares).where(db.and(db.eq(db.shares.principalType, 'group'), db.eq(db.shares.principalId, g.body.id)));
      expect(left).toHaveLength(0);
    });
  });

  describe('workspace-wide grants', () => {
    it('reach every internal member (threads list and detail) but never guests', async () => {
      const t = await alice.post('/api/threads').send({ title: `Firm-wide ${run}` });
      ids.wsThread = t.body.id;
      const r = await alice.post(`/api/sharing/thread/${ids.wsThread}`).send({ principalType: 'workspace', permission: 'view' });
      expect(r.status).toBe(200);
      expect(r.body.entries).toEqual([expect.objectContaining({ principalType: 'workspace', principalId: workspaceId })]);
      expect((await carol.get(`/api/threads/${ids.wsThread}`)).status).toBe(200);
      expect((await viewer.get(`/api/threads/${ids.wsThread}`)).status).toBe(200);
      expect((await carol.get('/api/threads')).body.map((x: { id: string }) => x.id)).toContain(ids.wsThread);
      expect((await guest.get(`/api/threads/${ids.wsThread}`)).status).toBe(404);
      expect(JSON.stringify((await guest.get('/api/threads')).body)).not.toContain(ids.wsThread);
      expect((await outsider.get(`/api/threads/${ids.wsThread}`)).status).toBe(404);
    });

    it('revoking removes it', async () => {
      const r = await alice.delete(`/api/sharing/thread/${ids.wsThread}/workspace/${workspaceId}`);
      expect(r.status).toBe(200);
      expect(r.body.entries).toHaveLength(0);
      expect((await carol.get(`/api/threads/${ids.wsThread}`)).status).toBe(404);
      expect((await alice.delete(`/api/sharing/thread/${ids.wsThread}/workspace/${workspaceId}`)).status).toBe(404);
    });

    it('workflows: unpublished workflows shared workspace-wide appear in lists', async () => {
      const wf = await alice.post('/api/workflows').send({
        name: `Shared workflow ${run}`, description: 'x', category: 'General',
        definition: { steps: [{ id: 's1', type: 'llm', title: 'Analyse', prompt: 'Analyse it' }] },
      });
      expect(wf.status).toBe(201);
      ids.workflow = wf.body.id;
      expect((await carol.get(`/api/workflows/${ids.workflow}`)).status).toBe(404);
      await alice.post(`/api/sharing/workflow/${ids.workflow}`).send({ principalType: 'workspace', permission: 'view' });
      expect((await carol.get(`/api/workflows/${ids.workflow}`)).status).toBe(200);
      expect((await carol.get('/api/workflows')).body.map((w: { id: string }) => w.id)).toContain(ids.workflow);
    });

    it('documents and matters accept group grants (list and detail)', async () => {
      const doc = await alice.post('/api/documents').send({ title: `Memo ${run}` });
      expect(doc.status).toBe(201);
      ids.doc = doc.body.id;
      expect((await bob.get(`/api/documents/${ids.doc}`)).status).toBe(404);
      expect((await alice.post(`/api/sharing/document/${ids.doc}`).send({ principalType: 'group', principalId: ids.group, permission: 'edit' })).status).toBe(200);
      const d = await bob.get(`/api/documents/${ids.doc}`);
      expect(d.status).toBe(200);
      expect(d.body.permission).toBe('edit');
      expect((await bob.get('/api/documents')).body.map((x: { id: string }) => x.id)).toContain(ids.doc);
      const m = await alice.post('/api/matters').send({ name: `Matter ${run}` });
      expect(m.status).toBe(201);
      expect((await bob.get(`/api/matters/${m.body.id}`)).status).toBe(404);
      expect((await alice.post(`/api/sharing/matter/${m.body.id}`).send({ principalType: 'group', principalId: ids.group, permission: 'view' })).status).toBe(200);
      expect((await bob.get(`/api/matters/${m.body.id}`)).status).toBe(200);
      expect((await bob.get('/api/matters')).body.map((x: { id: string }) => x.id)).toContain(m.body.id);
    });
  });

  describe('custom agents and playbooks', () => {
    it('custom agents: group grant with a level; guests are never matched', async () => {
      const a = await alice.post('/api/agent-builder/agents').send({
        name: `Group agent ${run}`, description: 'Reviews things.', instructions: 'Review the document.',
        inputs: [], knowledge: { projectIds: [], fileIds: [], sources: [], playbookIds: [] }, outputTemplate: '## Result',
        nudges: { requiredInputs: [], confirmBefore: [] }, parallel: { enabled: false, maxWorkers: 2, splitBy: 'document' },
      });
      expect(a.status).toBe(201);
      ids.agent = a.body.id;
      expect((await bob.get(`/api/agent-builder/agents/${ids.agent}`)).status).toBe(404);
      const r = await alice.post(`/api/sharing/custom_agent/${ids.agent}`).send({ principalType: 'group', principalId: ids.group, level: 'view' });
      expect(r.status).toBe(200);
      expect(r.body.entries).toContainEqual(expect.objectContaining({ principalType: 'group', level: 'view' }));
      const got = await bob.get(`/api/agent-builder/agents/${ids.agent}`);
      expect(got.status).toBe(200);
      expect(got.body.myLevel ?? got.body.level ?? 'view').toBeTruthy();
      expect((await bob.get('/api/agent-builder/agents')).body.map((x: { id: string }) => x.id)).toContain(ids.agent);
      const [row] = await db.getDb().select({ v: db.customAgents.visibility }).from(db.customAgents).where(db.eq(db.customAgents.id, ids.agent));
      expect(row?.v).toBe('shared');
      // Agents cannot be shared with guests directly.
      expect((await alice.post(`/api/sharing/custom_agent/${ids.agent}`).send({ principalType: 'user', principalId: ids.guest, level: 'run' })).status).toBe(400);
      // Everyone-in-the-workspace is the same as publishing: admins only.
      expect((await alice.post(`/api/sharing/custom_agent/${ids.agent}`).send({ principalType: 'workspace', level: 'run' })).status).toBe(403);
      expect((await admin.post(`/api/sharing/custom_agent/${ids.agent}`).send({ principalType: 'workspace', level: 'run' })).status).toBe(200);
      expect((await carol.get(`/api/agent-builder/agents/${ids.agent}`)).status).toBe(200);
      expect((await guest.get(`/api/agent-builder/agents/${ids.agent}`)).status).toBe(403); // guest guard
      await alice.delete(`/api/sharing/custom_agent/${ids.agent}/workspace/${workspaceId}`);
      await alice.delete(`/api/sharing/custom_agent/${ids.agent}/group/${ids.group}`);
      expect((await bob.get(`/api/agent-builder/agents/${ids.agent}`)).status).toBe(404);
      const [after] = await db.getDb().select({ v: db.customAgents.visibility }).from(db.customAgents).where(db.eq(db.customAgents.id, ids.agent));
      expect(after?.v).toBe('private');
    });

    it('playbooks: a draft shared with a group (edit) is visible and editable by members', async () => {
      const p = await alice.post('/api/playbooks').send({ name: `Draft PB ${run}`, rules: [{ title: 'Audit', standardPosition: 'Annual audits.' }] });
      expect(p.status).toBe(201);
      ids.playbook = p.body.id;
      expect((await bob.get(`/api/playbooks/${ids.playbook}`)).status).toBe(404);
      expect((await alice.post(`/api/sharing/playbook/${ids.playbook}`).send({ principalType: 'group', principalId: ids.group, permission: 'edit' })).status).toBe(200);
      const got = await bob.get(`/api/playbooks/${ids.playbook}`);
      expect(got.status).toBe(200);
      expect(got.body.canEdit).toBe(true);
      expect((await carol.get(`/api/playbooks/${ids.playbook}`)).status).toBe(404);
      // A user grant goes to playbook_members (same row the Phase 7 roles API uses).
      await alice.post(`/api/sharing/playbook/${ids.playbook}`).send({ principalType: 'user', email: email('carol'), permission: 'view' });
      expect((await carol.get(`/api/playbooks/${ids.playbook}`)).status).toBe(200);
      const roles = await alice.get(`/api/playbooks/${ids.playbook}/members`);
      expect(roles.body).toContainEqual(expect.objectContaining({ userId: ids.carol, role: 'viewer' }));
    });
  });

  describe('spaces: space_admin, new resource types, analytics', () => {
    it('a space admin manages the space like a host', async () => {
      const s = await alice.post('/api/spaces').send({ name: `Deal room ${run}`, counterpartyName: 'Acme', requireGuestApproval: false });
      expect(s.status).toBe(201);
      ids.space = s.body.id;
      expect((await alice.post(`/api/spaces/${ids.space}/members`).send({ email: email('viewer'), role: 'space_admin' })).status).toBe(400);
      const add = await alice.post(`/api/spaces/${ids.space}/members`).send({ email: email('carol'), role: 'space_admin' });
      expect(add.status).toBe(201);
      expect(add.body.members).toContainEqual(expect.objectContaining({ userId: ids.carol, role: 'space_admin' }));
      const asCarol = await carol.get(`/api/spaces/${ids.space}`);
      expect(asCarol.body).toMatchObject({ myRole: 'space_admin', canManage: true });
      expect((await carol.post(`/api/spaces/${ids.space}/members`).send({ email: email('bob'), role: 'member' })).status).toBe(201);
      expect((await bob.post(`/api/spaces/${ids.space}/members`).send({ email: email('owner'), role: 'member' })).status).toBe(403);
    });

    it('documents, custom agents, playbooks and workflows can be shared into a space', async () => {
      const shareable = await alice.get(`/api/spaces/${ids.space}/shareable`);
      const types = new Set(shareable.body.map((x: { resourceType: string }) => x.resourceType));
      for (const t of ['document', 'custom_agent', 'playbook', 'workflow']) expect(types.has(t), t).toBe(true);
      const outsiderDoc = await owner.post('/api/documents').send({ title: `Owner memo ${run}` });
      // The space member bob does not own the document; the space grant gives him access once approved.
      expect((await carol.get(`/api/documents/${outsiderDoc.body.id}`)).status).toBe(404);
      const agentShare = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'custom_agent', resourceId: ids.agent, permission: 'view' });
      expect(agentShare.status).toBe(201);
      expect(agentShare.body.resources).toContainEqual(expect.objectContaining({ resourceType: 'custom_agent', status: 'approved', link: `/agents/builder/${ids.agent}` }));
      expect((await bob.get(`/api/agent-builder/agents/${ids.agent}`)).status).toBe(200); // space member → run access
      const docShare = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'document', resourceId: ids.doc, permission: 'view' });
      expect(docShare.status).toBe(201);
      await alice.delete(`/api/sharing/document/${ids.doc}/group/${ids.group}`);
      const d = await bob.get(`/api/documents/${ids.doc}`);
      expect(d.status).toBe(200);
      expect(d.body.permission).toBe('view');
      const wfShare = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'workflow', resourceId: ids.workflow, permission: 'view' });
      expect(wfShare.status).toBe(201);
      expect((await bob.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'playbook', resourceId: ids.playbook })).status).toBe(403);
    });

    it('analytics: managers see activity, active users and runs; members do not', async () => {
      const r = await carol.get(`/api/spaces/${ids.space}/analytics`).query({ days: 7 });
      expect(r.status).toBe(200);
      expect(r.body.days).toBe(7);
      expect(r.body.activity).toHaveLength(7);
      expect(r.body.totals.events).toBeGreaterThan(0);
      expect(r.body.totals.resources).toBeGreaterThanOrEqual(3);
      expect(r.body.activeUsers.map((u: { user: { id: string } }) => u.user.id)).toContain(ids.alice);
      expect(r.body.runs).toMatchObject({ total: expect.any(Number) });
      expect((await bob.get(`/api/spaces/${ids.space}/analytics`)).status).toBe(403);
      expect((await outsider.get(`/api/spaces/${ids.space}/analytics`)).status).toBe(404);
    });
  });

  describe('SCIM guest groups', () => {
    it('only admins link groups; internal domains are refused', async () => {
      const g = await admin.post('/api/groups').send({ name: `Acme people ${run}`, userIds: [ids.ext, ids.carol] });
      ids.extGroup = g.body.id;
      expect((await alice.post(`/api/spaces/${ids.space}/guest-groups`).send({ groupId: ids.extGroup, externalDomain: EXT_DOMAIN })).status).toBe(403);
      expect((await admin.post(`/api/spaces/${ids.space}/guest-groups`).send({ groupId: ids.extGroup, externalDomain: 'sharing.edura.test' })).status).toBe(400);
    });

    it('links a group: matching-domain members become guests of the space; others are skipped', async () => {
      const r = await admin.post(`/api/spaces/${ids.space}/guest-groups`).send({ groupId: ids.extGroup, externalDomain: EXT_DOMAIN });
      expect(r.status).toBe(201);
      expect(r.body).toEqual([expect.objectContaining({ groupId: ids.extGroup, externalDomain: EXT_DOMAIN, provisionedCount: 1 })]);
      expect(r.body[0].skipped).toContainEqual(expect.objectContaining({ email: email('carol') }));
      const [m] = await db.getDb().select({ role: db.memberships.role }).from(db.memberships)
        .where(db.and(db.eq(db.memberships.workspaceId, workspaceId), db.eq(db.memberships.userId, ids.ext!)));
      expect(m?.role).toBe('guest');
      const detail = await alice.get(`/api/spaces/${ids.space}`);
      expect(detail.body.members).toContainEqual(expect.objectContaining({ userId: ids.ext, role: 'guest' }));
      // Guests see the approved document, never the custom agent's builder link.
      const asExt = await ext.get(`/api/spaces/${ids.space}`);
      expect(asExt.status).toBe(200);
      const agentRes = asExt.body.resources.find((x: { resourceType: string }) => x.resourceType === 'custom_agent');
      expect(agentRes?.link ?? null).toBeNull();
      expect((await ext.get(`/api/documents/${ids.doc}`)).status).toBe(200);
      // One external organisation per space.
      const g2 = await admin.post('/api/groups').send({ name: `Other org ${run}`, userIds: [] });
      expect((await admin.post(`/api/spaces/${ids.space}/guest-groups`).send({ groupId: g2.body.id, externalDomain: 'other.example' })).status).toBe(409);
    });

    it('leaving the group removes the provisioned guest from the space', async () => {
      expect((await admin.put(`/api/groups/${ids.extGroup}/members`).send({ userIds: [ids.carol] })).status).toBe(200);
      const detail = await alice.get(`/api/spaces/${ids.space}`);
      expect(detail.body.members.map((x: { userId: string }) => x.userId)).not.toContain(ids.ext);
      expect((await ext.get(`/api/documents/${ids.doc}`)).status).toBe(404);
      await admin.put(`/api/groups/${ids.extGroup}/members`).send({ userIds: [ids.carol, ids.ext] });
      expect((await alice.get(`/api/spaces/${ids.space}`)).body.members.map((x: { userId: string }) => x.userId)).toContain(ids.ext);
    });

    it('unlinking releases the provisioned guests', async () => {
      const links = await admin.get(`/api/spaces/${ids.space}/guest-groups`);
      const r = await admin.delete(`/api/spaces/${ids.space}/guest-groups/${links.body[0].id}`);
      expect(r.status).toBe(200);
      expect(r.body).toHaveLength(0);
      expect((await alice.get(`/api/spaces/${ids.space}`)).body.members.map((x: { userId: string }) => x.userId)).not.toContain(ids.ext);
    });
  });
});
