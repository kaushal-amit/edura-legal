import { Injectable } from '@nestjs/common';
import { and, chronologies, contracts, eq, getDb, inArray, matters, researchRuns } from '@edura/db';
import { enqueueGraph, type GraphJob } from '@edura/queue';
import type { GraphAnchor, GraphVisibilityFilter, KgNodeRow } from '@edura/ai';
import { AccessService } from '../common/access.service.js';
import type { AuthContext } from '../common/types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function anchorsOf(row: Pick<KgNodeRow, 'metadata'>): GraphAnchor[] {
  const a = (row.metadata as Record<string, unknown> | null)?.anchors;
  return Array.isArray(a) ? (a as GraphAnchor[]).filter((x) => x && typeof x.id === 'string' && UUID_RE.test(x.id)) : [];
}

@Injectable()
export class GraphService {
  constructor(private readonly access: AccessService) {}

  /** Queue dispatch (replaced in tests so jobs run in-process instead of on a live worker). */
  dispatch: (job: GraphJob) => Promise<unknown> = (job) => enqueueGraph(job);

  /**
   * Visibility of graph nodes for one request. Public-law nodes are visible to every member. A workspace node
   * is visible when the user can view at least one of its anchors (the contract, matter, chronology, file or
   * research run it was built from), using the same access rules (walls, shares, spaces) as those resources.
   * Results are cached for the lifetime of the returned filter.
   */
  visibility(auth: AuthContext): GraphVisibilityFilter {
    const cache = new Map<string, boolean>();
    const key = (a: GraphAnchor) => `${a.type}:${a.id}`;
    const resolve = async (anchors: GraphAnchor[]) => {
      const todo = anchors.filter((a) => !cache.has(key(a)));
      const ids = (t: GraphAnchor['type']) => [...new Set(todo.filter((a) => a.type === t).map((a) => a.id))];
      const db = getDb();
      const ws = auth.workspace.id;
      const byType: [GraphAnchor['type'], 'contract' | 'matter' | 'chronology', { id: string; ownerId: string }[]][] = [];
      const c = ids('contract');
      if (c.length) byType.push(['contract', 'contract', await db.select({ id: contracts.id, ownerId: contracts.ownerId }).from(contracts).where(and(inArray(contracts.id, c), eq(contracts.workspaceId, ws)))]);
      const m = ids('matter');
      if (m.length) byType.push(['matter', 'matter', await db.select({ id: matters.id, ownerId: matters.ownerId }).from(matters).where(and(inArray(matters.id, m), eq(matters.workspaceId, ws)))]);
      const ch = ids('chronology');
      if (ch.length) byType.push(['chronology', 'chronology', await db.select({ id: chronologies.id, ownerId: chronologies.ownerId }).from(chronologies).where(and(inArray(chronologies.id, ch), eq(chronologies.workspaceId, ws)))]);
      for (const [type, shareType, rows] of byType) {
        for (const id of ids(type)) {
          const row = rows.find((r) => r.id === id);
          cache.set(`${type}:${id}`, !!row && !!(await this.access.permissionFor(auth, shareType, id, row.ownerId)));
        }
      }
      for (const id of ids('file')) cache.set(`file:${id}`, await this.access.file(auth, id, 'view').then(() => true, () => false));
      const r = ids('research');
      if (r.length) {
        // Research runs are personal: only the user who started one sees its report node.
        const mine = await db.select({ id: researchRuns.id }).from(researchRuns)
          .where(and(inArray(researchRuns.id, r), eq(researchRuns.workspaceId, ws), eq(researchRuns.userId, auth.user.id)));
        for (const id of r) cache.set(`research:${id}`, mine.some((x) => x.id === id));
      }
      for (const a of todo) if (!cache.has(key(a))) cache.set(key(a), false);
    };
    return async (nodes) => {
      const out = new Set<string>();
      const ws = nodes.filter((n) => n.workspaceId !== null);
      for (const n of nodes) if (n.workspaceId === null) out.add(n.id);
      const own = ws.filter((n) => n.workspaceId === auth.workspace.id);
      await resolve(own.flatMap(anchorsOf));
      for (const n of own) if (anchorsOf(n).some((a) => cache.get(key(a)))) out.add(n.id);
      return out;
    };
  }
}
