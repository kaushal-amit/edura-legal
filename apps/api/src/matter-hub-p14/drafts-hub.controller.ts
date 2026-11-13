import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';
import {
  agentRuns, and, desc, documents, eq, getDb, inArray, isNotNull, messages, or, researchRuns, tasks, threadDrafts, threads, users, type SQL,
} from '@edura/db';
import {
  ContentRefSchema, DRAFT_KINDS, DraftsListQuerySchema,
  type DraftContentDTO, type DraftKind, type UnifiedDraftDTO, type UnifiedDraftsDTO,
} from '@edura/shared';
import { z as zod } from 'zod';
import { AccessService, type Permission } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ContentService } from './content.service.js';
import { MatterLinksService } from './links.service.js';

const SCAN = 300;
const ContentBodySchema = zod.object({ source: ContentRefSchema });

interface Draft extends Omit<UnifiedDraftDTO, 'owner' | 'createdAt' | 'updatedAt'> { ownerId: string | null; createdAt: Date; updatedAt: Date }

/**
 * Phase 14 — M: one Drafts list. Aggregates named Assist drafts, answers' draft documents, agent outputs, editor
 * documents and research memos, each through its own access rule, for the workspace page and a matter's Drafts
 * section. Open, export and delete use each feature's existing endpoints (`wordPath`, delete routes).
 */
@Controller()
export class DraftsHubController {
  constructor(
    private readonly access: AccessService,
    private readonly documentsSvc: DocumentsService,
    private readonly content: ContentService,
    private readonly links: MatterLinksService,
  ) {}

  @Get('drafts-hub')
  async list(@Auth() auth: AuthContext, @ZQuery(DraftsListQuerySchema) q: z.infer<typeof DraftsListQuerySchema>): Promise<UnifiedDraftsDTO> {
    const db = getDb();
    const ws = auth.workspace.id;
    const want = (k: DraftKind) => !q.kind || q.kind === k;

    // Matter scope: only work linked to the matter (threads, drafts, documents, research) and its agent tasks' runs.
    let scope: { threads: string[]; drafts: string[]; documents: string[]; research: string[]; runs: string[] } | null = null;
    if (q.matterId) {
      const { matter } = await this.links.matters.matter(auth, q.matterId, 'view');
      const linked = await this.links.linked(auth, matter);
      const ids = (t: string) => linked.filter((l) => l.type === t).map((l) => l.id);
      const runs = (await db.select({ id: tasks.agentRunId }).from(tasks).where(and(eq(tasks.matterId, matter.id), isNotNull(tasks.agentRunId))))
        .map((r) => r.id!).filter(Boolean);
      scope = { threads: ids('thread'), drafts: ids('draft'), documents: ids('document'), research: ids('research'), runs };
    }

    // Threads the caller reaches in the workspace-wide list: their own and those shared with them.
    const shared = scope ? [] : await this.access.sharedIds(auth, 'thread');
    const threadReach = (): SQL | undefined => (shared.length ? or(eq(threads.ownerId, auth.user.id), inArray(threads.id, shared)) : eq(threads.ownerId, auth.user.id));
    const threadPerm = new Map<string, Permission | null>();
    const canSeeThread = async (id: string, ownerId: string) => {
      if (!threadPerm.has(id)) threadPerm.set(id, await this.access.permissionFor(auth, 'thread', id, ownerId));
      return threadPerm.get(id) ?? null;
    };
    const out: Draft[] = [];
    const writer = auth.role !== 'viewer' && auth.role !== 'guest';

    if (want('assist_draft') && await ai().isAssistFeatureOn('drafts', ws, auth.user.id).catch(() => true)) {
      const where = scope
        ? (scope.drafts.length || scope.threads.length
          ? or(scope.drafts.length ? inArray(threadDrafts.id, scope.drafts) : undefined, scope.threads.length ? inArray(threadDrafts.threadId, scope.threads) : undefined)
          : null)
        : threadReach();
      if (where !== null) {
        const rows = await db.select({ d: threadDrafts, t: threads }).from(threadDrafts).innerJoin(threads, eq(threads.id, threadDrafts.threadId))
          .where(and(eq(threadDrafts.workspaceId, ws), where)).orderBy(desc(threadDrafts.updatedAt)).limit(SCAN);
        for (const { d, t } of rows) {
          const p = await canSeeThread(t.id, t.ownerId);
          if (!p) continue;
          out.push({
            kind: 'assist_draft', id: d.id, title: d.name, layout: d.layout, sourceLabel: t.title, sourceHref: `/t/${t.id}`,
            href: `/t/${t.id}?drafts=1`, ownerId: d.ownerId, createdAt: d.createdAt, updatedAt: d.updatedAt,
            canDelete: writer && p !== 'view', wordPath: `/drafts/${d.id}/docx`, threadId: t.id, messageId: null,
          });
        }
      }
    }

    if (want('answer_draft')) {
      const where = scope ? (scope.threads.length ? inArray(messages.threadId, scope.threads) : null) : threadReach();
      if (where !== null) {
        const rows = await db.select({ m: { id: messages.id, threadId: messages.threadId, draftTitle: messages.draftTitle, createdAt: messages.createdAt }, t: threads })
          .from(messages).innerJoin(threads, eq(threads.id, messages.threadId))
          .where(and(eq(threads.workspaceId, ws), eq(messages.role, 'assistant'), isNotNull(messages.draft), where))
          .orderBy(desc(messages.createdAt)).limit(SCAN);
        for (const { m, t } of rows) {
          if (!(await canSeeThread(t.id, t.ownerId))) continue;
          out.push({
            kind: 'answer_draft', id: m.id, title: m.draftTitle?.trim() || t.title, layout: null, sourceLabel: t.title, sourceHref: `/t/${t.id}`,
            href: `/t/${t.id}`, ownerId: t.ownerId, createdAt: m.createdAt, updatedAt: m.createdAt, canDelete: false,
            wordPath: `/threads/${t.id}/export?messageId=${m.id}&citations=1`, threadId: t.id, messageId: m.id,
          });
        }
      }
    }

    if (want('agent_output')) {
      const where = scope
        ? (scope.runs.length || scope.threads.length
          ? or(scope.runs.length ? inArray(agentRuns.id, scope.runs) : undefined, scope.threads.length ? inArray(agentRuns.threadId, scope.threads) : undefined)
          : null)
        : eq(agentRuns.userId, auth.user.id);
      if (where !== null) {
        const rows = await db.select({ id: agentRuns.id, userId: agentRuns.userId, task: agentRuns.task, threadId: agentRuns.threadId, createdAt: agentRuns.createdAt, updatedAt: agentRuns.updatedAt })
          .from(agentRuns).where(and(eq(agentRuns.workspaceId, ws), isNotNull(agentRuns.output), where)).orderBy(desc(agentRuns.updatedAt)).limit(SCAN);
        for (const r of rows) {
          // Agent runs are private to the person who ran them (and admins), like the agent run routes.
          if (r.userId !== auth.user.id && !isAdminRole(auth.role)) continue;
          out.push({
            kind: 'agent_output', id: r.id, title: r.task.split('\n')[0]!.slice(0, 160) || 'Agent output', layout: null,
            sourceLabel: r.task.split('\n')[0]!.slice(0, 80), sourceHref: `/agents/${r.id}`, href: `/agents/${r.id}`, ownerId: r.userId,
            createdAt: r.createdAt, updatedAt: r.updatedAt, canDelete: false, wordPath: `/agents/runs/${r.id}/export`, threadId: r.threadId, messageId: null,
          });
        }
      }
    }

    if (want('document')) {
      const where = scope ? (scope.documents.length ? inArray(documents.id, scope.documents) : null) : undefined;
      if (where !== null) {
        const rows = await db.select().from(documents).where(and(eq(documents.workspaceId, ws), where)).orderBy(desc(documents.updatedAt)).limit(SCAN);
        for (const { doc: d, permission } of await this.documentsSvc.visible(auth, rows)) {
          out.push({
            kind: 'document', id: d.id, title: d.title, layout: null, sourceLabel: '', sourceHref: null, href: `/documents/${d.id}`,
            ownerId: d.ownerId, createdAt: d.createdAt, updatedAt: d.updatedAt, canDelete: writer && permission === 'owner',
            wordPath: `/documents/${d.id}/export`, threadId: null, messageId: null,
          });
        }
      }
    }

    if (want('research_memo')) {
      const where = scope ? (scope.research.length ? inArray(researchRuns.id, scope.research) : null) : undefined;
      if (where !== null) {
        const rows = await db.select().from(researchRuns)
          .where(and(eq(researchRuns.workspaceId, ws), eq(researchRuns.userId, auth.user.id), isNotNull(researchRuns.report), where))
          .orderBy(desc(researchRuns.updatedAt)).limit(SCAN);
        for (const r of rows) {
          out.push({
            kind: 'research_memo', id: r.id, title: r.question.slice(0, 160), layout: null, sourceLabel: r.jurisdictions.join(', '), sourceHref: null,
            href: `/research/${r.id}`, ownerId: r.userId, createdAt: r.createdAt, updatedAt: r.updatedAt,
            canDelete: writer && !['planning', 'running'].includes(r.status), wordPath: `/research/${r.id}/export`, threadId: r.threadId, messageId: null,
          });
        }
      }
    }

    const counts = Object.fromEntries(DRAFT_KINDS.map((k) => [k, 0])) as Record<DraftKind, number>;
    const term = q.q?.trim().toLowerCase();
    let items = out.filter((d) => !term || d.title.toLowerCase().includes(term) || d.sourceLabel.toLowerCase().includes(term));
    if (q.mine === '1') items = items.filter((d) => d.ownerId === auth.user.id);
    for (const d of items) counts[d.kind]++;
    items.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    items = items.slice(0, q.limit);
    const ownerIds = [...new Set(items.map((d) => d.ownerId).filter((x): x is string => !!x))];
    const names = new Map(ownerIds.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds))).map((u) => [u.id, u.name]) : []);
    return {
      counts,
      items: items.map(({ ownerId, createdAt, updatedAt, ...d }) => ({
        ...d, owner: ownerId ? { id: ownerId, name: names.get(ownerId) ?? '' } : null, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(),
      })),
    };
  }

  /** The text of any answer, draft, output, document, memo or finding (Markdown / plain-text export, copy, email draft). */
  @AllowViewer()
  @Post('drafts-hub/content')
  @HttpCode(200)
  async contentOf(@Auth() auth: AuthContext, @ZBody(ContentBodySchema) body: z.infer<typeof ContentBodySchema>): Promise<DraftContentDTO> {
    const c = await this.content.resolve(auth, body.source);
    return { title: c.title, markdown: c.markdown, citations: c.citations };
  }
}
