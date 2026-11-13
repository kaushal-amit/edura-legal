import { Injectable } from '@nestjs/common';
import {
  and, chronologies, contracts, desc, documents, eq, getDb, grids, ilike, inArray, isNull, or, projects, researchRuns, threadDrafts, threads,
} from '@edura/db';
import type { MatterLinkType } from '@edura/shared';
import { AccessService, type Permission } from '../common/access.service.js';
import { wallScreenedIds } from '../common/screening.js';
import { isAdminRole, type AuthContext } from '../common/types.js';
import { ChronologiesService } from '../chronologies/chronologies.service.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DocumentsService } from '../documents/documents.service.js';

/** One item the caller can open, in the shape the matter hub shows. */
export interface HubItem {
  type: MatterLinkType;
  id: string;
  title: string;
  subtitle: string;
  href: string;
  updatedAt: Date | null;
  permission: Permission;
  /** The item's own matter field (contracts, chronologies, documents). */
  nativeMatterId: string | null;
}

const CANDIDATE_SCAN = 150;
const like = (q: string) => `%${q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;

/**
 * Phase 14 — M: loads matter-hub items of every linkable type through each item's own access rule (shares, spaces,
 * project inheritance, ethical walls). Anything the caller could not open directly is dropped, so a link never reveals
 * an item and never grants access to one.
 */
@Injectable()
export class HubItemsService {
  constructor(
    private readonly access: AccessService,
    private readonly contractsSvc: ContractsService,
    private readonly chronologiesSvc: ChronologiesService,
    private readonly documentsSvc: DocumentsService,
  ) {}

  /** Visible items of one type among `ids` (missing, other-workspace and invisible ids are dropped). */
  async load(auth: AuthContext, type: MatterLinkType, ids: string[]): Promise<HubItem[]> {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return [];
    const db = getDb();
    const ws = auth.workspace.id;
    switch (type) {
      case 'contract': {
        const rows = await db.select().from(contracts).where(and(eq(contracts.workspaceId, ws), inArray(contracts.id, uniq)));
        return (await this.contractsSvc.visibleContracts(auth, rows)).map(({ contract: c, permission }) => ({
          type, id: c.id, title: c.title, subtitle: [c.counterparty, c.contractType, c.status].filter(Boolean).join(' · '),
          href: `/contracts/${c.id}`, updatedAt: c.updatedAt, permission, nativeMatterId: c.matterId,
        }));
      }
      case 'thread': {
        const rows = await db.select().from(threads).where(and(eq(threads.workspaceId, ws), inArray(threads.id, uniq)));
        const out: HubItem[] = [];
        for (const t of rows) {
          const p = await this.access.permissionFor(auth, 'thread', t.id, t.ownerId);
          if (p) out.push({ type, id: t.id, title: t.title || 'Untitled thread', subtitle: '', href: `/t/${t.id}`, updatedAt: t.updatedAt, permission: p, nativeMatterId: null });
        }
        return out;
      }
      case 'draft': {
        const rows = await db.select({ d: threadDrafts, threadTitle: threads.title, threadOwner: threads.ownerId }).from(threadDrafts)
          .innerJoin(threads, eq(threads.id, threadDrafts.threadId))
          .where(and(eq(threadDrafts.workspaceId, ws), inArray(threadDrafts.id, uniq)));
        const out: HubItem[] = [];
        const perms = new Map<string, Permission | null>();
        for (const { d, threadTitle, threadOwner } of rows) {
          if (!perms.has(d.threadId)) perms.set(d.threadId, await this.access.permissionFor(auth, 'thread', d.threadId, threadOwner));
          const p = perms.get(d.threadId);
          if (p) out.push({ type, id: d.id, title: d.name, subtitle: threadTitle, href: `/t/${d.threadId}?drafts=1`, updatedAt: d.updatedAt, permission: p, nativeMatterId: null });
        }
        return out;
      }
      case 'document': {
        const rows = await db.select().from(documents).where(and(eq(documents.workspaceId, ws), inArray(documents.id, uniq)));
        return (await this.documentsSvc.visible(auth, rows)).map(({ doc: d, permission }) => ({
          type, id: d.id, title: d.title, subtitle: '', href: `/documents/${d.id}`, updatedAt: d.updatedAt, permission, nativeMatterId: d.matterId,
        }));
      }
      case 'grid': {
        const rows = await db.select({ id: grids.id }).from(grids).where(and(eq(grids.workspaceId, ws), inArray(grids.id, uniq)));
        const out: HubItem[] = [];
        for (const r of rows) {
          const got = await this.access.grid(auth, r.id, 'view').catch(() => null);
          if (!got) continue;
          const g = got.grid;
          out.push({
            type, id: g.id, title: g.name, subtitle: '', href: g.projectId ? `/vault/${g.projectId}/grids/${g.id}` : `/grids/${g.id}`,
            updatedAt: g.updatedAt, permission: got.permission, nativeMatterId: null,
          });
        }
        return out;
      }
      case 'chronology': {
        const rows = await db.select().from(chronologies).where(and(eq(chronologies.workspaceId, ws), inArray(chronologies.id, uniq)));
        return (await this.chronologiesSvc.visible(auth, rows)).map(({ chronology: c, permission }) => ({
          type, id: c.id, title: c.name, subtitle: c.status, href: `/chronologies/${c.id}`, updatedAt: c.updatedAt, permission, nativeMatterId: c.matterId,
        }));
      }
      case 'research': {
        // Research runs are private to the person who ran them (the research routes allow nobody else, admins included).
        const rows = await db.select().from(researchRuns)
          .where(and(eq(researchRuns.workspaceId, ws), eq(researchRuns.userId, auth.user.id), inArray(researchRuns.id, uniq)));
        return rows.map((r) => ({
          type, id: r.id, title: r.question.slice(0, 200), subtitle: r.status, href: `/research/${r.id}`, updatedAt: r.updatedAt, permission: 'owner' as const, nativeMatterId: null,
        }));
      }
      case 'project': {
        const rows = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, ws), inArray(projects.id, uniq), isNull(projects.deletedAt)));
        const out: HubItem[] = [];
        for (const r of rows) {
          const got = await this.access.project(auth, r.id, 'view').catch(() => null);
          if (got) out.push({ type, id: r.id, title: got.project.name, subtitle: got.project.description.slice(0, 120), href: `/vault/${r.id}`, updatedAt: got.project.updatedAt, permission: got.permission, nativeMatterId: null });
        }
        return out;
      }
    }
  }

  /** One visible item, or null (never throws for invisible items: callers answer 404). */
  async one(auth: AuthContext, type: MatterLinkType, id: string): Promise<HubItem | null> {
    return (await this.load(auth, type, [id]))[0] ?? null;
  }

  /** Items of a type the caller can see, newest first, optionally filtered by title (for the "Link existing…" picker). */
  async candidates(auth: AuthContext, type: MatterLinkType, q: string | undefined, limit = 30): Promise<HubItem[]> {
    const db = getDb();
    const ws = auth.workspace.id;
    const term = q?.trim() ? like(q) : null;
    let ids: string[] = [];
    switch (type) {
      case 'contract':
        ids = (await db.select({ id: contracts.id }).from(contracts)
          .where(and(eq(contracts.workspaceId, ws), term ? or(ilike(contracts.title, term), ilike(contracts.counterparty, term)) : undefined))
          .orderBy(desc(contracts.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      case 'thread': {
        // Like the thread list: your own threads and those shared with you (not every thread an admin could open).
        const shared = await this.access.sharedIds(auth, 'thread');
        ids = (await db.select({ id: threads.id }).from(threads)
          .where(and(eq(threads.workspaceId, ws), shared.length ? or(eq(threads.ownerId, auth.user.id), inArray(threads.id, shared)) : eq(threads.ownerId, auth.user.id),
            term ? ilike(threads.title, term) : undefined))
          .orderBy(desc(threads.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      }
      case 'draft': {
        const shared = await this.access.sharedIds(auth, 'thread');
        ids = (await db.select({ id: threadDrafts.id }).from(threadDrafts).innerJoin(threads, eq(threads.id, threadDrafts.threadId))
          .where(and(eq(threadDrafts.workspaceId, ws), shared.length ? or(eq(threads.ownerId, auth.user.id), inArray(threads.id, shared)) : eq(threads.ownerId, auth.user.id),
            term ? ilike(threadDrafts.name, term) : undefined))
          .orderBy(desc(threadDrafts.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      }
      case 'document':
        ids = (await db.select({ id: documents.id }).from(documents).where(and(eq(documents.workspaceId, ws), term ? ilike(documents.title, term) : undefined))
          .orderBy(desc(documents.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      case 'grid':
        ids = (await db.select({ id: grids.id }).from(grids).where(and(eq(grids.workspaceId, ws), term ? ilike(grids.name, term) : undefined))
          .orderBy(desc(grids.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      case 'chronology':
        ids = (await db.select({ id: chronologies.id }).from(chronologies).where(and(eq(chronologies.workspaceId, ws), term ? ilike(chronologies.name, term) : undefined))
          .orderBy(desc(chronologies.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      case 'research':
        ids = (await db.select({ id: researchRuns.id }).from(researchRuns)
          .where(and(eq(researchRuns.workspaceId, ws), eq(researchRuns.userId, auth.user.id), term ? ilike(researchRuns.question, term) : undefined))
          .orderBy(desc(researchRuns.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id);
        break;
      case 'project': {
        const walled = await wallScreenedIds(auth, 'project');
        ids = (await db.select({ id: projects.id }).from(projects)
          .where(and(eq(projects.workspaceId, ws), isNull(projects.deletedAt), term ? ilike(projects.name, term) : undefined))
          .orderBy(desc(projects.updatedAt)).limit(CANDIDATE_SCAN)).map((r) => r.id).filter((id) => !walled.has(id));
        break;
      }
    }
    const items = await this.load(auth, type, ids);
    const order = new Map(ids.map((id, i) => [id, i]));
    return items.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).slice(0, limit);
  }

  /** Whether the caller may change the item itself (needed to clear a native matter field). */
  canEditItem(auth: AuthContext, item: HubItem): boolean {
    return auth.role !== 'viewer' && auth.role !== 'guest' && (item.permission === 'owner' || item.permission === 'admin' || item.permission === 'edit' || isAdminRole(auth.role));
  }
}
