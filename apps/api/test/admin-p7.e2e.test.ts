/**
 * Phase 7 agent G: feature controls, branding, notice, notifications hub, space templates, view-as-guest preview,
 * per-organisation access levels, agents export. Runs against the compiled API (dist/) and the dev Postgres
 * (needs migration 0007). Skipped when the DB or the G tables are unavailable.
 */
import { createRequire } from 'node:module';
import { signupVerified } from './verify-helper.js';
import { randomUUID } from 'node:crypto';
import { Module, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const db = require('@edura/db') as typeof import('@edura/db');
db.loadEnv();
const shared = require('@edura/shared') as typeof import('@edura/shared');

async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from feature_settings limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[admin-p7 e2e] Postgres not reachable or migration 0007 not applied: skipping');

const run = randomUUID().slice(0, 8);
const email = (who: string) => `${who}-${run}@admin-p7.edura.test`;
const PASSWORD = 'correct-horse-battery';
const PARTNER_DOMAIN = `partner-${run}.test`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

describe('pure helpers', () => {
  it('evaluates feature settings: default, workspace scope, group scope', () => {
    const none = new Set<string>();
    expect(shared.evaluateFeature(undefined, 'translate', none)).toBe(true);
    expect(shared.evaluateFeature({ enabled: false, scope: 'workspace', groupIds: [] }, 'translate', none)).toBe(false);
    expect(shared.evaluateFeature({ enabled: true, scope: 'workspace', groupIds: [] }, 'translate', none)).toBe(true);
    expect(shared.evaluateFeature({ enabled: true, scope: 'groups', groupIds: ['g1'] }, 'memory', new Set(['g2']))).toBe(false);
    expect(shared.evaluateFeature({ enabled: true, scope: 'groups', groupIds: ['g1'] }, 'memory', new Set(['g1']))).toBe(true);
    expect(shared.evaluateFeature({ enabled: false, scope: 'groups', groupIds: ['g1'] }, 'memory', new Set(['g1']))).toBe(false);
  });

  it('caps a guest permission by organisation level', () => {
    const cap = shared.capByOrgLevel;
    expect(cap('project', 'edit', null)).toBe('edit');
    expect(cap('project', 'edit', 'edit')).toBe('edit');
    expect(cap('project', 'edit', 'view')).toBe('view');
    expect(cap('thread', 'edit', 'view')).toBe('view');
    expect(cap('thread', 'edit', 'run')).toBe('edit');
    expect(cap('grid', 'edit', 'run')).toBe('edit');
    expect(cap('project', 'edit', 'run')).toBe('view');
    expect(cap('matter', 'edit', 'run')).toBe('view');
    expect(cap('thread', 'view', 'edit')).toBe('view');
  });

  it('reads the organisation level from space metadata by exact email domain', () => {
    const md = { orgAccess: { 'acme.com': 'view', 'bad.com': 'root' } };
    expect(shared.orgLevelFromMetadata(md, 'Jo@ACME.com')).toBe('view');
    expect(shared.orgLevelFromMetadata(md, 'jo@mail.acme.com')).toBeNull();
    expect(shared.orgLevelFromMetadata(md, 'jo@bad.com')).toBeNull();
    expect(shared.orgLevelFromMetadata(null, 'jo@acme.com')).toBeNull();
    expect(shared.orgLevelFromMetadata({}, 'nope')).toBeNull();
  });

  it('classifies notification kinds into hub groups', () => {
    expect(shared.notificationGroups('comment.mention')).toContain('mentions');
    expect(shared.notificationGroups('space.approval')).toEqual(expect.arrayContaining(['approvals', 'sharing']));
    expect(shared.notificationGroups('task.review_requested')).toEqual(['approvals']);
    expect(shared.notificationGroups('schedule.run_done')).toEqual(['runs']);
    expect(shared.notificationGroups('chronology.ready')).toEqual(['runs']);
    expect(shared.notificationGroups('intake.message')).toEqual([]);
  });

  it('sniffs logo image types and refuses SVG and renamed files', () => {
    const { sniffImageType } = require('../dist/admin-p7/experience.controller.js') as typeof import('../src/admin-p7/experience.controller.js');
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImageType(Buffer.from('plain text file'))).toBeNull();
  });

  it('neutralises spreadsheet formulas in the agents CSV', () => {
    const { csvCell } = require('../dist/admin-p7/agents-export.controller.js') as typeof import('../src/admin-p7/agents-export.controller.js');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('plain, with comma')).toBe('"plain, with comma"');
    expect(csvCell(null)).toBe('""');
  });
});

describe.skipIf(!hasDb)('Admin P7 e2e', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let alice: ReturnType<typeof request.agent>;
  let bob: ReturnType<typeof request.agent>;
  let guest: ReturnType<typeof request.agent>;
  let outsider: ReturnType<typeof request.agent>;
  let workspaceId: string;
  let otherWorkspaceId: string;
  const ids: Record<string, string> = {};
  const guestEmail = `gina-${run}@${PARTNER_DOMAIN}`;

  beforeAll(async () => {
    const { AppModule } = require('../dist/app.module.js') as typeof import('../src/app.module.js');
    const { AdminP7Module } = require('../dist/admin-p7/admin-p7.module.js') as typeof import('../src/admin-p7/admin-p7.module.js');
    class TestRoot {}
    Module({ imports: [AppModule, AdminP7Module] })(TestRoot);
    const nest = await NestFactory.create<NestExpressApplication>(TestRoot, { logger: false, rawBody: true });
    nest.setGlobalPrefix('api');
    nest.use(cookieParser());
    nest.useBodyParser('json', { limit: '2mb' });
    await nest.init();
    app = nest;
    const http = app.getHttpServer();
    [owner, admin, alice, bob, guest, outsider] = Array.from({ length: 6 }, () => request.agent(http));

    const o = await signupVerified(owner, { email: email('owner'), password: PASSWORD, name: 'Olga Owner', workspaceName: `AdminP7 ${run}` });
    expect(o.status).toBe(201);
    workspaceId = o.body.workspace.id;
    ids.owner = o.body.user.id;
    for (const [who, role] of [['admin', 'admin'], ['alice', 'member'], ['bob', 'member']] as const) {
      expect((await owner.post('/api/admin/invitations').send({ email: email(who), role })).status).toBe(201);
    }
    for (const [agent, who, name] of [[admin, 'admin', 'Ada Admin'], [alice, 'alice', 'Alice Member'], [bob, 'bob', 'Bob Member']] as const) {
      const r = await signupVerified(agent, { email: email(who), password: PASSWORD, name, workspaceName: 'x' });
      expect(r.status).toBe(201);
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
    await d.delete(db.users).where(db.ilike(db.users.email, `%-${run}@%`));
    await app?.close();
    await db.closeDb();
    try {
      (require('@edura/queue') as typeof import('@edura/queue')).redisConnection().disconnect();
    } catch { /* redis never opened */ }
  });

  // ───────────────────────── G1 ─────────────────────────

  describe('G1 feature controls', () => {
    it('every feature is on by default and the flags are per caller', async () => {
      const r = await alice.get('/api/features');
      expect(r.status).toBe(200);
      expect(Object.keys(r.body.flags).sort()).toEqual([...shared.FEATURE_KEYS].sort());
      // Phase 11 — B3: preview features and features behind an optional AI service start off.
      const gated = (k: string) => shared.featureStage(k as never) === 'preview' || shared.servicesForFeature(k as never).length > 0;
      expect(Object.entries(r.body.flags).every(([k, v]) => v === !gated(k))).toBe(true);
    });

    it('only admins read or change the settings', async () => {
      expect((await alice.get('/api/admin/features')).status).toBe(403);
      expect((await alice.put('/api/admin/features').send({ features: [{ key: 'translate', enabled: false, scope: 'workspace' }] })).status).toBe(403);
      const list = await admin.get('/api/admin/features');
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(shared.FEATURE_KEYS.length);
      expect(list.body[0]).toMatchObject({ customized: false, enabled: true, scope: 'workspace' });
    });

    it('switching a feature off hides it for everyone, in the API helper and in /features, at once', async () => {
      const r = await admin.put('/api/admin/features').send({ features: [{ key: 'translate', enabled: false, scope: 'workspace' }] });
      expect(r.status).toBe(200);
      expect(r.body.find((f: { key: string }) => f.key === 'translate')).toMatchObject({ enabled: false, customized: true });
      for (const who of [alice, owner, bob]) {
        const f = await who.get('/api/features');
        expect(f.body.flags.translate).toBe(false);
        expect(f.body.flags.memory).toBe(true);
      }
      const ai = require('@edura/ai') as typeof import('@edura/ai');
      expect(await ai.featureEnabled(workspaceId, ids.alice!, 'translate')).toBe(false);
      expect(await ai.featureEnabled(workspaceId, ids.alice!, 'memory')).toBe(true);
      // Another workspace is unaffected.
      expect((await outsider.get('/api/features')).body.flags.translate).toBe(true);
      const audit = await admin.get('/api/admin/audit?action=feature.update');
      expect(audit.body.items.length).toBeGreaterThan(0);
    });

    it('limits a feature to chosen groups', async () => {
      const g = await owner.post('/api/groups').send({ name: `Pilot ${run}`, userIds: [ids.alice] });
      expect(g.status).toBe(201);
      ids.group = g.body.id;
      const r = await admin.put('/api/admin/features').send({ features: [{ key: 'memory', enabled: true, scope: 'groups', groupIds: [ids.group] }] });
      expect(r.status).toBe(200);
      expect(r.body.find((f: { key: string }) => f.key === 'memory')).toMatchObject({ enabled: true, scope: 'groups', groupIds: [ids.group] });
      expect((await alice.get('/api/features')).body.flags.memory).toBe(true);
      expect((await bob.get('/api/features')).body.flags.memory).toBe(false);
    });

    it('rejects unknown groups, empty group scopes and unknown keys', async () => {
      expect((await admin.put('/api/admin/features').send({ features: [{ key: 'memory', enabled: true, scope: 'groups', groupIds: [randomUUID()] }] })).status).toBe(400);
      expect((await admin.put('/api/admin/features').send({ features: [{ key: 'memory', enabled: true, scope: 'groups', groupIds: [] }] })).status).toBe(400);
      expect((await admin.put('/api/admin/features').send({ features: [{ key: 'nope', enabled: true, scope: 'workspace' }] })).status).toBe(400);
    });

    it('FeatureGuard answers 403 for a disabled feature and passes an enabled one', async () => {
      const { FeatureGuard, assertFeature } = require('../dist/common/features.js') as typeof import('../src/common/features.js');
      const { Reflector } = require('@nestjs/core') as typeof import('@nestjs/core');
      const auth = { workspace: { id: workspaceId }, user: { id: ids.alice } } as never;
      await expect(assertFeature(auth, 'translate')).rejects.toThrow(/not enabled/);
      await expect(assertFeature(auth, 'documents')).resolves.toBeUndefined();
      const reflector = { getAllAndOverride: () => 'translate' } as unknown as InstanceType<typeof Reflector>;
      const ctx = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ auth }) }) } as unknown as ExecutionContext;
      await expect(new FeatureGuard(reflector).canActivate(ctx)).rejects.toThrow(/not enabled/);
    });

    it('can switch a feature back on', async () => {
      await admin.put('/api/admin/features').send({ features: [{ key: 'translate', enabled: true, scope: 'workspace' }] });
      expect((await alice.get('/api/features')).body.flags.translate).toBe(true);
    });
  });

  // ───────────────────────── G2 / G3 ─────────────────────────

  describe('G2 branding', () => {
    it('admins set the name, accent and login message; members read them', async () => {
      expect((await alice.put('/api/admin/branding').send({ displayName: 'Nope' })).status).toBe(403);
      const r = await admin.put('/api/admin/branding').send({ displayName: 'Brightline Legal', accentColor: '#1D4ED8', loginMessage: 'Welcome. Use your firm email.' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ displayName: 'Brightline Legal', accentColor: '#1d4ed8', hasLogo: false, logoUrl: null });
      const b = await alice.get('/api/branding');
      expect(b.body).toMatchObject({ displayName: 'Brightline Legal', accentColor: '#1d4ed8', loginMessage: 'Welcome. Use your firm email.' });
      expect((await outsider.get('/api/branding')).body.displayName).toBe('');
    });

    it('validates the accent colour', async () => {
      expect((await admin.put('/api/admin/branding').send({ accentColor: 'red' })).status).toBe(400);
      expect((await admin.put('/api/admin/branding').send({ accentColor: 'url(javascript:alert(1))' })).status).toBe(400);
      expect((await admin.put('/api/admin/branding').send({ accentColor: '' })).status).toBe(200);
    });

    it('stores a PNG logo, serves it with safe headers, refuses other files, and removes it', async () => {
      expect((await alice.post('/api/admin/branding/logo').attach('file', PNG, 'logo.png')).status).toBe(403);
      expect((await admin.post('/api/admin/branding/logo').attach('file', Buffer.from('<svg onload=alert(1)></svg>'), 'logo.png')).status).toBe(400);
      expect((await admin.post('/api/admin/branding/logo').attach('file', Buffer.alloc(300 * 1024, 1), 'big.png')).status).toBeGreaterThanOrEqual(400);
      const up = await admin.post('/api/admin/branding/logo').attach('file', PNG, 'logo.png');
      expect(up.status).toBe(200);
      expect(up.body).toMatchObject({ hasLogo: true });
      expect(up.body.logoUrl).toMatch(/^\/api\/branding\/logo\?v=1$/);
      const img = await alice.get('/api/branding/logo').buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(img.status).toBe(200);
      expect(img.headers['content-type']).toBe('image/png');
      expect(img.headers['x-content-type-options']).toBe('nosniff');
      expect((img.body as Buffer).equals(PNG)).toBe(true);
      expect((await outsider.get('/api/branding/logo')).status).toBe(404);
      const del = await admin.delete('/api/admin/branding/logo');
      expect(del.body).toMatchObject({ hasLogo: false, logoUrl: null });
      expect((await alice.get('/api/branding/logo')).status).toBe(404);
    });
  });

  describe('G3 notice banner', () => {
    it('is inactive until an admin publishes it; members only receive active text', async () => {
      expect((await alice.get('/api/notice')).body).toMatchObject({ active: false, text: '', dismissed: false });
      expect((await alice.put('/api/admin/notice').send({ text: 'x', active: true })).status).toBe(403);
      expect((await admin.put('/api/admin/notice').send({ text: '', active: true })).status).toBe(400);
      const draft = await admin.put('/api/admin/notice').send({ text: 'Maintenance on Friday 18:00.', level: 'warning', active: false });
      expect(draft.body).toMatchObject({ active: false, text: 'Maintenance on Friday 18:00.' });
      expect((await alice.get('/api/notice')).body.text).toBe('');
    });

    it('shows to every member, and a dismissal is per user', async () => {
      const pub = await admin.put('/api/admin/notice').send({ text: 'Maintenance on Friday 18:00.', level: 'warning', active: true });
      expect(pub.body.active).toBe(true);
      ids.noticeVersion = String(pub.body.version);
      for (const who of [alice, bob, owner]) expect((await who.get('/api/notice')).body).toMatchObject({ active: true, level: 'warning', dismissed: false });
      const d = await alice.post('/api/notice/dismiss');
      expect(d.status).toBe(200);
      expect(d.body.dismissed).toBe(true);
      expect((await alice.get('/api/notice')).body.dismissed).toBe(true);
      expect((await bob.get('/api/notice')).body.dismissed).toBe(false);
      // Dismissing twice is harmless.
      expect((await alice.post('/api/notice/dismiss')).status).toBe(200);
      expect((await outsider.get('/api/notice')).body.active).toBe(false);
    });

    it('a changed notice shows again; an unchanged republish does not', async () => {
      const same = await admin.put('/api/admin/notice').send({ text: 'Maintenance on Friday 18:00.', level: 'warning', active: true });
      expect(String(same.body.version)).toBe(ids.noticeVersion);
      expect((await alice.get('/api/notice')).body.dismissed).toBe(true);
      const changed = await admin.put('/api/admin/notice').send({ text: 'Maintenance moved to Saturday.', level: 'warning', active: true });
      expect(changed.body.version).toBeGreaterThan(Number(ids.noticeVersion));
      expect((await alice.get('/api/notice')).body.dismissed).toBe(false);
    });

    it('turning the notice off removes it', async () => {
      await admin.put('/api/admin/notice').send({ text: 'Maintenance moved to Saturday.', level: 'warning', active: false });
      expect((await bob.get('/api/notice')).body).toMatchObject({ active: false, text: '' });
    });
  });

  // ───────────────────────── G4 ─────────────────────────

  describe('G4 notifications hub', () => {
    it('filters by group, counts per group, pages with a cursor and marks read', async () => {
      const kinds: Array<[string, string, string | null]> = [
        ['comment.mention', 'Mentioned in a task', '/matters/1'],
        ['space.approval', 'Approval requested', '/spaces/2'],
        ['schedule.run_done', 'Run finished', '/agents/3'],
        ['space.invite', 'Added to a space', '//evil.example/phish'],
        ['intake.message', 'New message', null],
        ['watch.digest', 'Digest ready', '/watch'],
      ];
      for (const [i, [kind, title, link]] of kinds.entries()) {
        await db.getDb().insert(db.notifications).values({
          workspaceId, userId: ids.alice!, kind, title, link, createdAt: new Date(Date.now() - (kinds.length - i) * 1000),
        });
      }
      await db.getDb().insert(db.notifications).values({ workspaceId, userId: ids.bob!, kind: 'comment.mention', title: 'Bob only' });

      const all = await alice.get('/api/notifications/hub');
      expect(all.status).toBe(200);
      expect(all.body.items).toHaveLength(6);
      expect(all.body.items[0].title).toBe('Digest ready'); // newest first
      expect(JSON.stringify(all.body)).not.toContain('Bob only');
      expect(all.body.counts.all).toEqual({ total: 6, unread: 6 });
      expect(all.body.counts.mentions.total).toBe(1);
      expect(all.body.counts.approvals.total).toBe(1);
      expect(all.body.counts.runs.total).toBe(2);
      expect(all.body.counts.sharing.total).toBe(2); // space.approval and space.invite
      const unsafe = all.body.items.find((n: { title: string }) => n.title === 'Added to a space');
      expect(unsafe.link).toBeNull();
      expect(all.body.items.find((n: { title: string }) => n.title === 'Run finished').link).toBe('/agents/3');

      const runs = await alice.get('/api/notifications/hub?group=runs');
      expect(runs.body.items.map((n: { title: string }) => n.title).sort()).toEqual(['Digest ready', 'Run finished']);
      expect((await alice.get('/api/notifications/hub?group=bogus')).status).toBe(400);

      const p1 = await alice.get('/api/notifications/hub?limit=4');
      expect(p1.body.items).toHaveLength(4);
      expect(p1.body.nextCursor).toBeTruthy();
      const p2 = await alice.get(`/api/notifications/hub?limit=4&cursor=${p1.body.nextCursor}`);
      expect(p2.body.items).toHaveLength(2);
      expect(p2.body.nextCursor).toBeNull();
      const seen = new Set([...p1.body.items, ...p2.body.items].map((n: { id: string }) => n.id));
      expect(seen.size).toBe(6);

      const part = await alice.post('/api/notifications/read-group').send({ group: 'mentions' });
      expect(part.body.updated).toBe(1);
      expect((await alice.get('/api/notifications/hub?unread=1')).body.items).toHaveLength(5);
      expect((await bob.get('/api/notifications/hub')).body.counts.all.unread).toBe(1); // untouched
      const rest = await alice.post('/api/notifications/read-group').send({});
      expect(rest.body.updated).toBe(5);
      expect((await alice.get('/api/notifications/hub')).body.unreadCount).toBe(0);
    });
  });

  // ───────────────────────── G5 / G6 / G7 ─────────────────────────

  describe('spaces: templates, organisation access and preview', () => {
    it('saves a space as a template (members by role, resources as placeholders) and creates a space from it', async () => {
      const s = await owner.post('/api/spaces').send({ name: 'Acme deal room', counterpartyName: 'Acme Corp' });
      ids.space = s.body.id;
      await owner.post(`/api/spaces/${ids.space}/members`).send({ email: email('alice'), role: 'member' });
      const proj = await alice.post('/api/projects').send({ name: `Data room ${run}` });
      ids.project = proj.body.id;
      const sh = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'project', resourceId: ids.project, permission: 'edit' });
      expect(sh.status).toBe(201);
      ids.sr = sh.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.project).id;

      expect((await bob.post('/api/space-templates').send({ name: 'Bob steals', fromSpaceId: ids.space })).status).toBe(404);
      expect((await alice.post('/api/space-templates').send({ name: 'Alice tries', fromSpaceId: ids.space })).status).toBe(403);
      const t = await owner.post('/api/space-templates').send({ name: 'Deal room', description: 'Standard deal room', fromSpaceId: ids.space });
      expect(t.status).toBe(201);
      ids.template = t.body.id;
      expect(t.body.placeholders).toEqual([{ resourceType: 'project', label: `Data room ${run}`, permission: 'edit' }]);
      expect(t.body.members).toEqual(expect.arrayContaining([
        expect.objectContaining({ userId: ids.owner, role: 'host' }), expect.objectContaining({ userId: ids.alice, role: 'member' }),
      ]));
      expect(t.body.canDelete).toBe(true);

      expect((await bob.get('/api/space-templates')).body.map((x: { id: string }) => x.id)).toContain(ids.template);
      expect((await outsider.get('/api/space-templates')).body).toHaveLength(0);

      const made = await bob.post(`/api/space-templates/${ids.template}/create`).send({ name: 'Globex deal room', counterpartyName: 'Globex' });
      expect(made.status).toBe(201);
      ids.space3 = made.body.id;
      const detail = await bob.get(`/api/spaces/${ids.space3}`);
      expect(detail.body).toMatchObject({ name: 'Globex deal room', counterpartyName: 'Globex', myRole: 'host' });
      expect(detail.body.members.map((m: { userId: string; role: string }) => [m.userId, m.role]).sort()).toEqual(
        [[ids.bob, 'host'], [ids.owner, 'host'], [ids.alice, 'member']].sort(),
      );
      expect(detail.body.resources).toHaveLength(0);
      const ph = await bob.get(`/api/spaces/${ids.space3}/placeholders`);
      expect(ph.body).toEqual([expect.objectContaining({ resourceType: 'project', label: `Data room ${run}`, filledResourceId: null })]);
    });

    it('a placeholder is only filled by a resource already shared into the space', async () => {
      const [p] = (await bob.get(`/api/spaces/${ids.space3}/placeholders`)).body;
      const mine = await bob.post('/api/projects').send({ name: `Globex data ${run}` });
      expect((await bob.post(`/api/spaces/${ids.space3}/placeholders/${p.id}/fill`).send({ resourceId: mine.body.id })).status).toBe(409);
      expect((await bob.post(`/api/spaces/${ids.space3}/resources`).send({ resourceType: 'project', resourceId: mine.body.id, permission: 'edit' })).status).toBe(201);
      const filled = await bob.post(`/api/spaces/${ids.space3}/placeholders/${p.id}/fill`).send({ resourceId: mine.body.id });
      expect(filled.status).toBe(200);
      expect(filled.body[0].filledResourceId).toBe(mine.body.id);
      expect((await bob.post(`/api/spaces/${ids.space3}/placeholders/${randomUUID()}/fill`).send({ resourceId: mine.body.id })).status).toBe(404);
    });

    it('only the author or an admin renames or deletes a template', async () => {
      expect((await bob.patch(`/api/space-templates/${ids.template}`).send({ name: 'Hijack' })).status).toBe(403);
      expect((await bob.delete(`/api/space-templates/${ids.template}`)).status).toBe(403);
      expect((await owner.patch(`/api/space-templates/${ids.template}`).send({ name: 'Deal room v2' })).body.name).toBe('Deal room v2');
      const scratch = await alice.post('/api/space-templates').send({
        name: 'From scratch', placeholders: [{ resourceType: 'matter', label: 'Matter file', permission: 'view' }], members: [{ userId: ids.bob, role: 'member' }],
      });
      expect(scratch.status).toBe(201);
      expect((await alice.post('/api/space-templates').send({ name: 'Bad', members: [{ userId: randomUUID(), role: 'member' }] })).status).toBe(400);
      expect((await admin.delete(`/api/space-templates/${scratch.body.id}`)).status).toBe(204);
      expect((await alice.post(`/api/space-templates/${scratch.body.id}/create`).send({ name: 'x' })).status).toBe(404);
    });

    it('invites a guest from another organisation and approves the shared project on both sides', async () => {
      const inv = await owner.post(`/api/spaces/${ids.space}/members`).send({ email: guestEmail, role: 'guest' });
      expect(inv.status).toBe(201);
      const s = await signupVerified(guest, { email: guestEmail, password: PASSWORD, name: 'Gina Guest', workspaceName: 'x' });
      expect(s.status).toBe(201);
      ids.guest = s.body.user.id;
      expect((await guest.get('/api/spaces')).body).toHaveLength(1);
      expect((await owner.post(`/api/spaces/${ids.space}/resources/${ids.sr}/approve`).send({})).status).toBe(200);
      expect((await guest.post(`/api/spaces/${ids.space}/resources/${ids.sr}/approve`).send({})).status).toBe(200);
      const p = await guest.get(`/api/projects/${ids.project}`);
      expect(p.body.permission).toBe('edit'); // no organisation level set: the grant applies as shared
    });

    it('lists organisations with guest counts and only to hosts', async () => {
      expect((await alice.get(`/api/spaces/${ids.space}/org-access`)).status).toBe(403);
      expect((await guest.get(`/api/spaces/${ids.space}/org-access`)).status).toBe(403);
      const r = await owner.get(`/api/spaces/${ids.space}/org-access`);
      expect(r.body.organisations).toEqual([{ organisation: PARTNER_DOMAIN, level: null, guests: 1, pending: 0 }]);
    });

    it('an organisation level caps what its guests can do, immediately and reversibly', async () => {
      expect((await alice.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'view' })).status).toBe(403);
      expect((await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: 'not a domain', level: 'view' })).status).toBe(400);
      expect((await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'admin' })).status).toBe(400);

      const set = await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'view' });
      expect(set.status).toBe(200);
      expect(set.body.organisations[0]).toMatchObject({ organisation: PARTNER_DOMAIN, level: 'view' });
      expect((await guest.get(`/api/projects/${ids.project}`)).body.permission).toBe('view');
      expect((await guest.patch(`/api/projects/${ids.project}`).send({ name: 'pwned' })).status).toBe(403);
      // Internal members are never capped.
      expect((await alice.get(`/api/projects/${ids.project}`)).body.permission).toBe('owner');

      // run: still read-only for a project...
      await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'run' });
      expect((await guest.get(`/api/projects/${ids.project}`)).body.permission).toBe('view');
      // ...and restored by edit or by clearing the level.
      await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'edit' });
      expect((await guest.get(`/api/projects/${ids.project}`)).body.permission).toBe('edit');
      await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: null });
      expect((await owner.get(`/api/spaces/${ids.space}/org-access`)).body.organisations[0].level).toBeNull();
      const audit = await admin.get('/api/admin/audit?action=space.org_access');
      expect(audit.body.items.length).toBeGreaterThanOrEqual(4);
    });

    it('applies the level to thread and grid grants through the space screening helpers', async () => {
      const screening = require('../dist/common/screening.js') as typeof import('../src/common/screening.js');
      const t = await alice.post('/api/threads').send({});
      ids.thread = t.body.id;
      const r = await alice.post(`/api/spaces/${ids.space}/resources`).send({ resourceType: 'thread', resourceId: ids.thread, permission: 'edit' });
      const sr = r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.thread);
      await owner.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({});
      await guest.post(`/api/spaces/${ids.space}/resources/${sr.id}/approve`).send({});
      const auth = { workspace: { id: workspaceId }, user: { id: ids.guest, email: guestEmail }, role: 'guest' } as never;
      const level = async (l: string | null) => {
        await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: l });
      };
      await level(null);
      expect(await screening.spacePermission(auth, 'thread', ids.thread!)).toBe('edit');
      expect((await screening.spaceGrantedIds(auth, 'thread')).get(ids.thread!)).toBe('edit');
      await level('view');
      expect(await screening.spacePermission(auth, 'thread', ids.thread!)).toBe('view');
      expect((await screening.spaceGrantedIds(auth, 'thread')).get(ids.thread!)).toBe('view');
      await level('run');
      expect(await screening.spacePermission(auth, 'thread', ids.thread!)).toBe('edit'); // threads are used by running them
      expect(await screening.spacePermission(auth, 'project', ids.project!)).toBe('view');
      // Another organisation's setting does not touch this guest.
      await level(null);
      await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: 'someone-else.test', level: 'view' });
      expect(await screening.spacePermission(auth, 'thread', ids.thread!)).toBe('edit');
    });

    it('previews the guest view from stored grants without changing anything', async () => {
      await owner.put(`/api/spaces/${ids.space}/org-access`).send({ organisation: PARTNER_DOMAIN, level: 'view' });
      expect((await alice.get(`/api/spaces/${ids.space}/preview?userId=${ids.guest}`)).status).toBe(403);
      expect((await guest.get(`/api/spaces/${ids.space}/preview?userId=${ids.guest}`)).status).toBe(403);
      expect((await bob.get(`/api/spaces/${ids.space}/preview?userId=${ids.guest}`)).status).toBe(404);
      expect((await owner.get(`/api/spaces/${ids.space}/preview?userId=${ids.alice}`)).status).toBe(404); // not a guest
      expect((await owner.get(`/api/spaces/${ids.space}/preview`)).status).toBe(400);

      const r = await owner.get(`/api/spaces/${ids.space}/preview?userId=${ids.guest}`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        readOnly: true, orgLevel: 'view', as: { kind: 'guest', userId: ids.guest, organisation: PARTNER_DOMAIN },
        space: { id: ids.space, name: 'Acme deal room' },
      });
      const proj = r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.project);
      expect(proj).toMatchObject({ permission: 'view', status: 'approved', openable: true, title: `Data room ${run}` });
      expect(r.body.members.map((m: { role: string }) => m.role)).toContain('guest');
      // The preview matches what the guest really gets.
      expect((await guest.get(`/api/projects/${ids.project}`)).body.permission).toBe(proj.permission);

      const byOrg = await owner.get(`/api/spaces/${ids.space}/preview?organisation=${PARTNER_DOMAIN}`);
      expect(byOrg.body).toMatchObject({ as: { kind: 'organisation', userId: null }, orgLevel: 'view' });
      const edit = await owner.get(`/api/spaces/${ids.space}/preview?organisation=other-org.test`);
      expect(edit.body.orgLevel).toBeNull();
      expect(edit.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.project).permission).toBe('edit');

      // Preview is read-only: the guest session and the space are untouched.
      expect((await guest.get('/api/auth/me')).body.user.id).toBe(ids.guest);
      expect((await owner.get(`/api/spaces/${ids.space}`)).body.members).toHaveLength(3);
      expect((await admin.get('/api/admin/audit?action=space.preview')).body.items.length).toBeGreaterThan(0);
    });

    it('hides revoked shares from the preview and counts them', async () => {
      expect((await owner.post(`/api/spaces/${ids.space}/resources/${ids.sr}/revoke`)).status).toBe(200);
      const r = await owner.get(`/api/spaces/${ids.space}/preview?userId=${ids.guest}`);
      expect(r.body.resources.find((x: { resourceId: string }) => x.resourceId === ids.project)).toBeUndefined();
      expect(r.body.hiddenCount).toBeGreaterThanOrEqual(1);
    });
  });

  // ───────────────────────── G8 ─────────────────────────

  describe('G8 agents export', () => {
    it('exports every agent with owner, sharing, last run and embedded file count (admins only)', async () => {
      const proj = await alice.post('/api/projects').send({ name: `Agent KB ${run}` });
      const d = db.getDb();
      const [agent] = await d.insert(db.customAgents).values({
        workspaceId, ownerId: ids.alice!, name: `=Risky agent ${run}`, handle: `export-${run}`, visibility: 'shared',
        knowledge: { fileIds: [randomUUID()], projectIds: [proj.body.id] },
      }).returning();
      await d.insert(db.customAgentShares).values({ agentId: agent!.id, userId: ids.bob!, level: 'edit' });
      await d.insert(db.agentRuns).values({
        workspaceId, userId: ids.bob!, task: 'run', context: { customAgentId: agent!.id } as never, status: 'done',
      });
      expect((await alice.get('/api/admin/agents/export.csv')).status).toBe(403);
      const r = await admin.get('/api/admin/agents/export.csv').buffer(true).parse((res, cb) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => { s += c; });
        res.on('end', () => cb(null, s));
      });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('text/csv');
      expect(r.headers['content-disposition']).toContain('agents-');
      const text = r.body as string;
      const lines = text.replace(/^﻿/, '').trim().split('\r\n');
      expect(lines[0]).toBe(shared.AGENTS_EXPORT_COLUMNS.map((c) => `"${c}"`).join(','));
      const row = lines.find((l) => l.includes(`export-${run}`))!;
      expect(row).toContain(`"'=Risky agent ${run}"`); // formula neutralised
      expect(row).toContain(`"${email('alice')}"`);
      expect(row).toContain('"shared (edit)"');
      expect(row).toMatch(/,"1","\d{4}-\d{2}-\d{2}T[^"]+","1","/); // one run, a last-run time, one embedded file (empty project)
      expect((await admin.get('/api/admin/audit?action=agent.export')).body.items.length).toBeGreaterThan(0);
    });
  });
});
