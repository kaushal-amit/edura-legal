import { and, contracts, eq, getDb, grids, inArray, matters, projects, spaces, threads, isNull } from '@edura/db';
import type { WallResourceType } from '@edura/shared';

/** Minimal view of a screenable / shareable resource. */
export interface ResourceRow { type: WallResourceType; id: string; title: string; ownerId: string; projectId: string | null }

/** Loads resources of mixed types, scoped to the workspace. Missing (or other-workspace) ids are absent from the map. */
export async function loadResources(
  workspaceId: string, refs: Array<{ type: WallResourceType; id: string }>,
): Promise<Map<string, ResourceRow>> {
  const out = new Map<string, ResourceRow>();
  const byType = new Map<WallResourceType, string[]>();
  for (const r of refs) byType.set(r.type, [...(byType.get(r.type) ?? []), r.id]);
  const db = getDb();
  const put = (row: ResourceRow) => out.set(`${row.type}:${row.id}`, row);
  for (const [type, idsRaw] of byType) {
    const ids = [...new Set(idsRaw)];
    if (!ids.length) continue;
    switch (type) {
      case 'project': {
        const rows = await db.select({ id: projects.id, title: projects.name, ownerId: projects.ownerId }).from(projects)
          .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, ids), isNull(projects.deletedAt))); // Phase 7 — C
        rows.forEach((r) => put({ type, ...r, projectId: r.id }));
        break;
      }
      case 'thread': {
        const rows = await db.select({ id: threads.id, title: threads.title, ownerId: threads.ownerId }).from(threads)
          .where(and(eq(threads.workspaceId, workspaceId), inArray(threads.id, ids)));
        rows.forEach((r) => put({ type, ...r, projectId: null }));
        break;
      }
      case 'grid': {
        const rows = await db.select({ id: grids.id, title: grids.name, ownerId: grids.ownerId, projectId: grids.projectId }).from(grids)
          .where(and(eq(grids.workspaceId, workspaceId), inArray(grids.id, ids)));
        rows.forEach((r) => put({ type, ...r }));
        break;
      }
      case 'matter': {
        const rows = await db.select({ id: matters.id, title: matters.name, ownerId: matters.ownerId, projectId: matters.projectId }).from(matters)
          .where(and(eq(matters.workspaceId, workspaceId), inArray(matters.id, ids)));
        rows.forEach((r) => put({ type, ...r }));
        break;
      }
      case 'contract': {
        const rows = await db.select({ id: contracts.id, title: contracts.title, ownerId: contracts.ownerId, projectId: contracts.projectId }).from(contracts)
          .where(and(eq(contracts.workspaceId, workspaceId), inArray(contracts.id, ids)));
        rows.forEach((r) => put({ type, ...r }));
        break;
      }
      case 'space': {
        const rows = await db.select({ id: spaces.id, title: spaces.name, ownerId: spaces.ownerId }).from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, ids)));
        rows.forEach((r) => put({ type, ...r, projectId: null }));
        break;
      }
    }
  }
  return out;
}

/** In-app link for a resource. */
export function resourceLink(row: Pick<ResourceRow, 'type' | 'id' | 'projectId'>): string {
  switch (row.type) {
    case 'project': return `/vault/${row.id}`;
    case 'thread': return `/t/${row.id}`;
    case 'grid': return `/vault/${row.projectId}/grids/${row.id}`;
    case 'matter': return `/matters/${row.id}`;
    case 'contract': return `/contracts/${row.id}`;
    case 'space': return `/spaces/${row.id}`;
  }
}
