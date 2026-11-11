/**
 * Research runs re-check Vault access when they execute: researchReadableProjects against the docker Postgres.
 * Skipped when the database is unreachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { researchReadableProjects } from '../src/research/access.js';

db.loadEnv();
async function reachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const ok = await reachable();

describe.skipIf(!ok)('research: Vault access re-checked at run time', () => {
  const d = db.getDb();
  const tag = randomUUID().slice(0, 8);
  let ws: string; let owner: string; let member: string; let stranger: string;
  let mine: string; let theirs: string; let kb: string;

  beforeAll(async () => {
    const mk = async (n: string) => (await d.insert(db.users).values({ email: `ra-${n}-${tag}@test.edura.test`, name: n }).returning())[0]!.id;
    owner = await mk('owner'); member = await mk('member'); stranger = await mk('stranger');
    ws = (await d.insert(db.workspaces).values({ name: `RA ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning())[0]!.id;
    await d.insert(db.memberships).values([{ workspaceId: ws, userId: owner, role: 'owner' }, { workspaceId: ws, userId: member, role: 'member' }]);
    mine = (await d.insert(db.projects).values({ workspaceId: ws, ownerId: member, name: 'Member project' }).returning())[0]!.id;
    theirs = (await d.insert(db.projects).values({ workspaceId: ws, ownerId: owner, name: 'Owner project' }).returning())[0]!.id;
    kb = (await d.insert(db.projects).values({ workspaceId: ws, ownerId: owner, name: 'Knowledge base', isKnowledgeBase: true }).returning())[0]!.id;
  });

  afterAll(async () => {
    if (ws) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, ws));
    await d.delete(db.users).where(db.ilike(db.users.email, `ra-%-${tag}@test.edura.test`));
    await db.closeDb();
  });

  it('keeps own, shared and knowledge-base projects, and drops the rest', async () => {
    expect(await researchReadableProjects(ws, member, [mine, theirs, kb])).toEqual({ allowed: expect.arrayContaining([mine, kb]), dropped: [theirs] });
    await d.insert(db.shares).values({ workspaceId: ws, resourceType: 'project', resourceId: theirs, userId: member, permission: 'view', grantedBy: owner });
    expect((await researchReadableProjects(ws, member, [theirs])).allowed).toEqual([theirs]);
  });

  it('drops a project an active ethical wall screens, and everything for a non-member', async () => {
    const [wall] = await d.insert(db.ethicalWalls).values({ workspaceId: ws, name: 'Conflict', reason: 'test', active: true, createdBy: owner }).returning();
    await d.insert(db.ethicalWallResources).values({ wallId: wall!.id, resourceType: 'project', resourceId: theirs });
    await d.insert(db.ethicalWallPrincipals).values({ wallId: wall!.id, principalType: 'user', principalId: member });
    expect(await researchReadableProjects(ws, member, [theirs, mine])).toEqual({ allowed: [mine], dropped: [theirs] });
    // The owner of the workspace is not behind this wall.
    expect((await researchReadableProjects(ws, owner, [theirs])).allowed).toEqual([theirs]);
    expect(await researchReadableProjects(ws, stranger, [mine])).toEqual({ allowed: [], dropped: [mine] });
  });
});
