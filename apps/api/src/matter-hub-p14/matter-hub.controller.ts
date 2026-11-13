import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, asc, auditEvents, desc, eq, getDb, ilike, inArray, isNotNull, matters, ne, obligations, or, sql, tasks, users, type SQL,
} from '@edura/db';
import {
  CreateMatterLinkSchema, MATTER_LINK_TYPES, MatterLinkCandidatesQuerySchema, MatterPickerQuerySchema,
  type ItemMatterLinkDTO, type MatterKeyDateDTO, type MatterLinkCandidateDTO, type MatterLinkedItemDTO, type MatterLinksDTO,
  type MatterLinkType, type MatterOpenTaskDTO, type MatterOverviewDTO, type MatterPickOptionDTO, type MatterTimelineEventDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { canEditMatter, MatterLinksService, type LinkedItem } from './links.service.js';

/** Audit resource type for each linkable item type (as the owning modules log them). */
const AUDIT_TYPE: Record<MatterLinkType, string> = {
  contract: 'contract', thread: 'thread', draft: 'thread', document: 'document', grid: 'grid', chronology: 'chronology',
  research: 'research_run', project: 'project',
};

function linkType(type: string): MatterLinkType {
  if (!(MATTER_LINK_TYPES as readonly string[]).includes(type)) throw new NotFoundException('Unknown item type');
  return type as MatterLinkType;
}

/**
 * Phase 14 — M: the matter as hub. Link existing work to a matter from either side, list it grouped by type, and the
 * Overview (linked work, key dates from linked contracts, open tasks, activity timeline). Guests are refused by the
 * GuestGuard (none of these routes is on their allow-list); viewers read only.
 */
@Controller()
export class MatterHubController {
  constructor(private readonly links: MatterLinksService) {}

  @Get('matters/:id/links')
  async list(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterLinksDTO> {
    const { matter, permission } = await this.links.matters.matter(auth, id, 'view');
    const items = await this.links.linked(auth, matter);
    return { items: items.map((i) => this.links.dto(auth, permission, i)), counts: this.links.counts(items), canLink: canEditMatter(auth, permission) };
  }

  @Get('matters/:id/link-candidates')
  async candidates(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZQuery(MatterLinkCandidatesQuerySchema) q: z.infer<typeof MatterLinkCandidatesQuerySchema>,
  ): Promise<MatterLinkCandidateDTO[]> {
    const { matter } = await this.links.matters.matter(auth, id, 'view');
    if (auth.role === 'guest') return []; // guests never link work
    const [found, linked] = await Promise.all([this.links.items.candidates(auth, q.type, q.q), this.links.linked(auth, matter)]);
    const have = new Set(linked.filter((l) => l.type === q.type).map((l) => l.id));
    return found.map((i) => ({ type: i.type, id: i.id, title: i.title, subtitle: i.subtitle, updatedAt: i.updatedAt?.toISOString() ?? null, linked: have.has(i.id) }));
  }

  @Post('matters/:id/links')
  async link(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateMatterLinkSchema) body: z.infer<typeof CreateMatterLinkSchema>): Promise<MatterLinkedItemDTO> {
    const { item, permission } = await this.links.link(auth, id, body.type, body.id, 'manual');
    return this.links.dto(auth, permission, item);
  }

  @Delete('matters/:id/links/:type/:resourceId')
  @HttpCode(204)
  async unlink(@Auth() auth: AuthContext, @Param('id') id: string, @Param('type') type: string, @Param('resourceId') resourceId: string): Promise<void> {
    assertUuid(resourceId, 'Item');
    await this.links.unlink(auth, id, linkType(type), resourceId);
  }

  @Get('matters/:id/overview')
  async overview(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterOverviewDTO> {
    const { matter, permission } = await this.links.matters.matter(auth, id, 'view');
    const items = await this.links.linked(auth, matter);
    const db = getDb();
    const now = Date.now();
    const today = new Date().toISOString().slice(0, 10);

    // Key dates: open obligations with a date, from linked contracts the caller can see.
    const contractItems = items.filter((i) => i.type === 'contract');
    const contractTitle = new Map(contractItems.map((c) => [c.id, c.title]));
    const obl = contractItems.length ? await db.select().from(obligations)
      .where(and(eq(obligations.workspaceId, auth.workspace.id), inArray(obligations.contractId, [...contractTitle.keys()]), eq(obligations.status, 'open'), isNotNull(obligations.dueDate)))
      .orderBy(asc(obligations.dueDate)).limit(40) : [];
    const keyDates: MatterKeyDateDTO[] = obl.map((o) => ({
      id: o.id, kind: 'obligation', date: o.dueDate!, title: o.description.slice(0, 300), context: contractTitle.get(o.contractId) ?? '',
      party: o.party, status: o.status, overdue: o.dueDate! < today, href: `/contracts/${o.contractId}?tab=obligations`,
    }));

    // Open tasks, soonest due first.
    const taskRows = await db.select({ t: tasks, assignee: users.name }).from(tasks).leftJoin(users, eq(users.id, tasks.assigneeUserId))
      .where(and(eq(tasks.matterId, matter.id), ne(tasks.status, 'done')))
      .orderBy(sql`${tasks.dueDate} asc nulls last`, asc(tasks.ordinal)).limit(15);
    const openTasks: MatterOpenTaskDTO[] = taskRows.map(({ t, assignee }) => ({
      id: t.id, title: t.title, status: t.status, dueDate: t.dueDate?.toISOString() ?? null,
      overdue: !!t.dueDate && t.dueDate.getTime() < now, assigneeName: t.assigneeType === 'agent' ? null : assignee ?? null,
    }));
    for (const t of openTasks.filter((x) => x.dueDate).slice(0, 10)) {
      keyDates.push({ id: t.id, kind: 'task', date: t.dueDate!, title: t.title, context: matter.name, party: t.assigneeName ?? '', status: t.status, overdue: t.overdue, href: `/matters/${matter.id}?task=${t.id}` });
    }
    keyDates.sort((a, b) => a.date.localeCompare(b.date));

    // Timeline: audit events on the matter, its tasks and every linked item the caller can see.
    const titles = new Map<string, { type: MatterLinkType | 'matter'; title: string; href: string | null }>();
    const conds: SQL[] = [and(eq(auditEvents.resourceType, 'matter'), eq(auditEvents.resourceId, matter.id))!];
    titles.set(`matter:${matter.id}`, { type: 'matter', title: matter.name, href: null });
    const allTaskIds = (await db.select({ id: tasks.id, title: tasks.title }).from(tasks).where(eq(tasks.matterId, matter.id)));
    if (allTaskIds.length) {
      conds.push(and(eq(auditEvents.resourceType, 'task'), inArray(auditEvents.resourceId, allTaskIds.map((t) => t.id)))!);
      for (const t of allTaskIds) titles.set(`task:${t.id}`, { type: 'matter', title: t.title, href: `/matters/${matter.id}?task=${t.id}` });
    }
    const byType = new Map<MatterLinkType, LinkedItem[]>();
    for (const i of items) byType.set(i.type, [...(byType.get(i.type) ?? []), i]);
    for (const [type, list] of byType) {
      if (type === 'draft') {
        conds.push(and(eq(auditEvents.resourceType, 'thread'), inArray(sql`${auditEvents.metadata}->>'draftId'`, list.map((d) => d.id)))!);
        for (const d of list) titles.set(`draft:${d.id}`, { type, title: d.title, href: d.href });
        continue;
      }
      conds.push(and(eq(auditEvents.resourceType, AUDIT_TYPE[type]), inArray(auditEvents.resourceId, list.map((i) => i.id)))!);
      for (const i of list) titles.set(`${AUDIT_TYPE[type]}:${i.id}`, { type, title: i.title, href: i.href });
    }
    const events = await db.select({ e: auditEvents, actor: users.name }).from(auditEvents).leftJoin(users, eq(users.id, auditEvents.userId))
      .where(and(eq(auditEvents.workspaceId, auth.workspace.id), or(...conds)))
      .orderBy(desc(auditEvents.createdAt)).limit(60);
    const timeline: MatterTimelineEventDTO[] = events.map(({ e, actor }) => {
      const draftId = typeof e.metadata?.draftId === 'string' ? e.metadata.draftId : null;
      const key = draftId && titles.has(`draft:${draftId}`) ? `draft:${draftId}` : `${e.resourceType}:${e.resourceId}`;
      const ref = titles.get(key);
      const linkedTitle = (e.action === 'matter.link' || e.action === 'matter.unlink') && typeof e.metadata?.title === 'string' ? e.metadata.title : null;
      return {
        id: e.id, action: e.action, at: e.createdAt.toISOString(), actor: actor ?? null,
        type: ref?.type ?? 'matter', resourceId: e.resourceId ?? '', title: linkedTitle ?? ref?.title ?? '', href: ref?.href ?? null,
      };
    });

    return {
      counts: this.links.counts(items), items: items.map((i) => this.links.dto(auth, permission, i)),
      keyDates: keyDates.slice(0, 30), openTasks,
      // Guests see the work shared with them, not the firm's activity on the matter.
      timeline: auth.role === 'guest' ? [] : timeline, canLink: canEditMatter(auth, permission),
    };
  }

  // ───────────────────────── Item side ─────────────────────────

  /** Matters the caller can link work to (edit access), for the item-side "Add to matter" picker. */
  @Get('matter-links/pick-matters')
  async pickMatters(@Auth() auth: AuthContext, @ZQuery(MatterPickerQuerySchema) q: z.infer<typeof MatterPickerQuerySchema>): Promise<MatterPickOptionDTO[]> {
    const vis = await this.links.matters.visibleMatters(auth);
    const term = q.q?.trim() ? `%${q.q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
    const rows = await getDb().select().from(matters)
      .where(and(eq(matters.workspaceId, auth.workspace.id), vis.where, ne(matters.status, 'closed'),
        term ? or(ilike(matters.name, term), ilike(matters.clientName, term), ilike(matters.matterNumber, term)) : undefined))
      .orderBy(desc(matters.updatedAt)).limit(100);
    return rows.filter((m) => canEditMatter(auth, vis.permission(m))).slice(0, 40)
      .map((m) => ({ id: m.id, name: m.name, clientName: m.clientName, matterNumber: m.matterNumber, status: m.status }));
  }

  @Get('matter-links/:type/:id')
  async ofItem(@Auth() auth: AuthContext, @Param('type') type: string, @Param('id') id: string): Promise<ItemMatterLinkDTO[]> {
    assertUuid(id, 'Item');
    const rows = await this.links.mattersOf(auth, linkType(type), id);
    return rows.map(({ matter, permission, source, item }) => ({
      matterId: matter.id, name: matter.name, clientName: matter.clientName, matterNumber: matter.matterNumber, source,
      canUnlink: canEditMatter(auth, permission) && (source !== 'native' || item.type === 'project' || this.links.items.canEditItem(auth, item)),
    }));
  }
}
