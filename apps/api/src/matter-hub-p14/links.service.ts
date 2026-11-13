import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  and, chronologies, contracts, documents, eq, getDb, inArray, matterLinks, matters, or, type SQL,
} from '@edura/db';
import {
  MATTER_LINK_TYPES, type MatterLinkCountsDTO, type MatterLinkedItemDTO, type MatterLinkSource, type MatterLinkType,
} from '@edura/shared';
import { AuditService } from '../common/audit.service.js';
import type { Permission } from '../common/access.service.js';
import type { AuthContext } from '../common/types.js';
import { MattersService } from '../matters/matters.service.js';
import { HubItemsService, type HubItem } from './items.service.js';

type MatterRow = typeof matters.$inferSelect;

export interface LinkedItem extends HubItem { source: MatterLinkSource; linkedAt: Date | null; linkedBy: string | null }

const NATIVE_TYPES = ['contract', 'chronology', 'document'] as const;
type NativeType = (typeof NATIVE_TYPES)[number];
const isNative = (t: MatterLinkType): t is NativeType => (NATIVE_TYPES as readonly string[]).includes(t);

export function canEditMatter(auth: AuthContext, p: Permission): boolean {
  return auth.role !== 'viewer' && auth.role !== 'guest' && (p === 'owner' || p === 'admin' || p === 'edit');
}

export function emptyCounts(): MatterLinkCountsDTO {
  return Object.fromEntries(MATTER_LINK_TYPES.map((t) => [t, 0])) as MatterLinkCountsDTO;
}

/**
 * Phase 14 — M: links between a matter and existing work. Reads always go through HubItemsService, which applies each
 * item's own access rule, so the matter shows only what the caller could open anyway (walled items never appear).
 */
@Injectable()
export class MatterLinksService {
  constructor(
    private readonly audit: AuditService,
    readonly matters: MattersService,
    readonly items: HubItemsService,
  ) {}

  /** Every item linked to the matter (link rows plus the items' own matter fields and the matter's project), visible only. */
  async linked(auth: AuthContext, matter: MatterRow): Promise<LinkedItem[]> {
    const db = getDb();
    const rows = await db.select().from(matterLinks).where(and(eq(matterLinks.matterId, matter.id), eq(matterLinks.workspaceId, auth.workspace.id)));
    const meta = new Map<string, { source: MatterLinkSource; linkedAt: Date | null; linkedBy: string | null }>();
    const ids = new Map<MatterLinkType, Set<string>>(MATTER_LINK_TYPES.map((t) => [t, new Set<string>()]));
    for (const r of rows) {
      ids.get(r.resourceType)?.add(r.resourceId);
      meta.set(`${r.resourceType}:${r.resourceId}`, { source: r.source, linkedAt: r.createdAt, linkedBy: r.linkedBy });
    }
    const native = async (type: NativeType, q: Promise<{ id: string }[]>) => {
      for (const r of await q) {
        ids.get(type)!.add(r.id);
        if (!meta.has(`${type}:${r.id}`)) meta.set(`${type}:${r.id}`, { source: 'native', linkedAt: null, linkedBy: null });
      }
    };
    await native('contract', db.select({ id: contracts.id }).from(contracts).where(and(eq(contracts.workspaceId, auth.workspace.id), eq(contracts.matterId, matter.id))));
    await native('chronology', db.select({ id: chronologies.id }).from(chronologies).where(and(eq(chronologies.workspaceId, auth.workspace.id), eq(chronologies.matterId, matter.id))));
    await native('document', db.select({ id: documents.id }).from(documents).where(and(eq(documents.workspaceId, auth.workspace.id), eq(documents.matterId, matter.id))));
    if (matter.projectId) {
      ids.get('project')!.add(matter.projectId);
      meta.set(`project:${matter.projectId}`, { source: 'native', linkedAt: null, linkedBy: null });
    }
    const out: LinkedItem[] = [];
    for (const type of MATTER_LINK_TYPES) {
      for (const item of await this.items.load(auth, type, [...ids.get(type)!])) {
        const m = meta.get(`${type}:${item.id}`)!;
        // A native link is shown as native even when a link row exists too (the item's own field wins).
        const nativeHere = (isNative(type) && item.nativeMatterId === matter.id) || (type === 'project' && matter.projectId === item.id);
        out.push({ ...item, source: nativeHere ? 'native' : m.source, linkedAt: m.linkedAt, linkedBy: m.linkedBy });
      }
    }
    return out.sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0));
  }

  dto(auth: AuthContext, matterPermission: Permission, i: LinkedItem): MatterLinkedItemDTO {
    const matterEdit = canEditMatter(auth, matterPermission);
    const canUnlink = matterEdit && (i.source !== 'native' || i.type === 'project' || this.items.canEditItem(auth, i));
    return {
      type: i.type, id: i.id, title: i.title, subtitle: i.subtitle, href: i.href, updatedAt: i.updatedAt?.toISOString() ?? null,
      source: i.source, linkedAt: i.linkedAt?.toISOString() ?? null, linkedBy: i.linkedBy, canUnlink,
    };
  }

  counts(items: { type: MatterLinkType }[]): MatterLinkCountsDTO {
    const c = emptyCounts();
    for (const i of items) c[i.type]++;
    return c;
  }

  /**
   * Links an item the caller can see to a matter the caller can edit. 404 when the item is not visible (it is never
   * revealed, and linking never grants anyone access). Idempotent.
   */
  async link(auth: AuthContext, matterId: string, type: MatterLinkType, resourceId: string, source: 'manual' | 'auto' = 'manual'): Promise<{ item: LinkedItem; permission: Permission; created: boolean }> {
    const { matter, permission } = await this.matters.matter(auth, matterId, 'view');
    if (!canEditMatter(auth, permission)) throw new ForbiddenException('You need edit access to this matter to link items');
    const item = await this.items.one(auth, type, resourceId);
    if (!item) throw new NotFoundException('Item not found');
    const already = (isNative(type) && item.nativeMatterId === matter.id) || (type === 'project' && matter.projectId === resourceId);
    let created = false;
    if (!already) {
      const ins = await getDb().insert(matterLinks).values({
        workspaceId: auth.workspace.id, matterId: matter.id, resourceType: type, resourceId, linkedBy: auth.user.id, source,
      }).onConflictDoNothing().returning({ id: matterLinks.id, createdAt: matterLinks.createdAt });
      created = ins.length > 0;
      if (created) {
        await getDb().update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matter.id));
        await this.audit.log(auth, 'matter.link', { type: 'matter', id: matter.id }, { resourceType: type, resourceId, title: item.title.slice(0, 200), source });
      }
    }
    const [row] = await getDb().select().from(matterLinks)
      .where(and(eq(matterLinks.matterId, matter.id), eq(matterLinks.resourceType, type), eq(matterLinks.resourceId, resourceId))).limit(1);
    return {
      item: { ...item, source: already ? 'native' : row?.source ?? source, linkedAt: row?.createdAt ?? null, linkedBy: row?.linkedBy ?? null },
      permission, created,
    };
  }

  /**
   * Removes a link. A native link (the item's own matter field) is cleared on the item, which needs edit access to it;
   * the matter's own project needs matter edit access only.
   */
  async unlink(auth: AuthContext, matterId: string, type: MatterLinkType, resourceId: string): Promise<void> {
    if (!(MATTER_LINK_TYPES as readonly string[]).includes(type)) throw new BadRequestException('Unknown item type');
    const { matter, permission } = await this.matters.matter(auth, matterId, 'view');
    if (!canEditMatter(auth, permission)) throw new ForbiddenException('You need edit access to this matter to unlink items');
    const item = await this.items.one(auth, type, resourceId);
    if (!item) throw new NotFoundException('Item not found');
    const db = getDb();
    const removed = await db.delete(matterLinks)
      .where(and(eq(matterLinks.matterId, matter.id), eq(matterLinks.resourceType, type), eq(matterLinks.resourceId, resourceId)))
      .returning({ id: matterLinks.id });
    let clearedNative = false;
    if (type === 'project' && matter.projectId === resourceId) {
      await db.update(matters).set({ projectId: null, updatedAt: new Date() }).where(eq(matters.id, matter.id));
      clearedNative = true;
    } else if (isNative(type) && item.nativeMatterId === matter.id) {
      if (!this.items.canEditItem(auth, item)) throw new ForbiddenException('You need edit access to the item to remove it from this matter');
      const table = type === 'contract' ? contracts : type === 'chronology' ? chronologies : documents;
      await db.update(table).set({ matterId: null }).where(eq(table.id, resourceId));
      clearedNative = true;
    }
    if (!removed.length && !clearedNative) throw new NotFoundException('That item is not linked to this matter');
    await db.update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matter.id));
    await this.audit.log(auth, 'matter.unlink', { type: 'matter', id: matter.id }, { resourceType: type, resourceId, title: item.title.slice(0, 200), native: clearedNative });
  }

  /** Matters (visible to the caller) that an item is linked to, from either side. The item must be visible. */
  async mattersOf(auth: AuthContext, type: MatterLinkType, resourceId: string): Promise<Array<{ matter: MatterRow; permission: Permission; source: MatterLinkSource; item: HubItem }>> {
    const item = await this.items.one(auth, type, resourceId);
    if (!item) throw new NotFoundException('Item not found');
    const db = getDb();
    const linkRows = await db.select({ matterId: matterLinks.matterId, source: matterLinks.source }).from(matterLinks)
      .where(and(eq(matterLinks.workspaceId, auth.workspace.id), eq(matterLinks.resourceType, type), eq(matterLinks.resourceId, resourceId)));
    const sources = new Map<string, MatterLinkSource>(linkRows.map((r) => [r.matterId, r.source]));
    if (item.nativeMatterId) sources.set(item.nativeMatterId, 'native');
    const conds: SQL[] = [];
    if (sources.size) conds.push(inArray(matters.id, [...sources.keys()]));
    if (type === 'project') conds.push(eq(matters.projectId, resourceId));
    if (!conds.length) return [];
    const vis = await this.matters.visibleMatters(auth);
    const rows = await db.select().from(matters).where(and(eq(matters.workspaceId, auth.workspace.id), or(...conds), vis.where));
    return rows.map((m) => ({
      matter: m, permission: vis.permission(m), item,
      source: (type === 'project' && m.projectId === resourceId) ? 'native' as const : sources.get(m.id) ?? 'manual',
    }));
  }
}
