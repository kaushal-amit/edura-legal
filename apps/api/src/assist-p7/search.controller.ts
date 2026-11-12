import { Controller, ForbiddenException, Get } from '@nestjs/common';
import type { z } from 'zod';
import {
  and, chronologies, contracts, desc, documents, eq, files, getDb, grids, ilike, inArray, isNull, matters, or, projects, researchRuns, threads, workflows,
} from '@edura/db';
import {
  GlobalSearchQuerySchema, SEARCH_RESULT_TYPES,
  type GlobalSearchDTO, type SearchGroupDTO, type SearchResultDTO, type SearchResultType,
} from '@edura/shared';
import { AgentBuilderService } from '../agent-builder/agent-builder.service.js';
import { AccessService } from '../common/access.service.js';
import { ai } from '../common/lazy.js';
import { iso } from '../common/mappers.js';
import { ChronologiesService } from '../chronologies/chronologies.service.js';
import { spaceGrantedIds, wallScreenedIds } from '../common/screening.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZQuery } from '../common/zod.pipe.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DocumentsService } from '../documents/documents.service.js';

type Q = z.infer<typeof GlobalSearchQuerySchema>;
const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * A1 — global search (Ctrl/Cmd+K). Every group is filtered through the same access rules as the module's own
 * list or detail route (owner / admin / share / space grant, ethical walls, recycle bin), so walled or unshared
 * items never appear. Candidates are matched by name first, then each one is permission-checked.
 */
@Controller('search')
export class GlobalSearchController {
  constructor(
    private readonly access: AccessService,
    private readonly contractsSvc: ContractsService,
    private readonly documentsSvc: DocumentsService,
    private readonly agentsSvc: AgentBuilderService,
    private readonly chronologiesSvc: ChronologiesService,
  ) {}

  @Get()
  async search(@Auth() auth: AuthContext, @ZQuery(GlobalSearchQuerySchema) q: Q): Promise<GlobalSearchDTO> {
    if (!(await ai().isAssistFeatureOn('global_search', auth.workspace.id, auth.user.id))) throw new ForbiddenException('Global search is not enabled');
    const wanted = new Set<SearchResultType>(
      q.types ? q.types.split(',').map((t) => t.trim()).filter((t): t is SearchResultType => (SEARCH_RESULT_TYPES as readonly string[]).includes(t)) : SEARCH_RESULT_TYPES,
    );
    // Guests (external collaborators) only see what reaches them through spaces; they do not use global search.
    if (auth.role === 'guest') return { query: q.q, groups: [] };
    const term = like(q.q);
    const n = q.limit;
    const runners: Record<SearchResultType, () => Promise<SearchResultDTO[]>> = {
      thread: () => this.threads(auth, term, n),
      project: () => this.projects(auth, term, n),
      file: () => this.files(auth, term, n),
      grid: () => this.grids(auth, term, n),
      workflow: () => this.workflows(auth, term, n),
      agent: () => this.agents(auth, q.q, n),
      matter: () => this.matters(auth, term, n),
      contract: () => this.contracts(auth, term, n),
      document: () => this.documents(auth, term, n),
      chronology: () => this.chronologies(auth, term, n),
      research: () => this.research(auth, term, n),
    };
    const types = SEARCH_RESULT_TYPES.filter((t) => wanted.has(t));
    const results = await Promise.all(types.map((t) => runners[t]().catch(() => [] as SearchResultDTO[])));
    const groups: SearchGroupDTO[] = types.map((type, i) => ({ type, items: results[i]! })).filter((g) => g.items.length > 0);
    return { query: q.q, groups };
  }

  /** Keep the first `n` rows the caller may see. */
  private async keep<T>(rows: T[], n: number, can: (r: T) => Promise<boolean>): Promise<T[]> {
    const out: T[] = [];
    for (const r of rows) {
      if (out.length >= n) break;
      if (await can(r).catch(() => false)) out.push(r);
    }
    return out;
  }

  /** Same visibility as GET /threads: own, shared, or granted through a space; never walled. */
  private async threadScope(auth: AuthContext) {
    const shared = [...new Set([...await this.access.sharedIds(auth, 'thread'), ...(await spaceGrantedIds(auth, 'thread')).keys()])];
    const walled = await wallScreenedIds(auth, 'thread');
    const where = shared.length ? or(eq(threads.ownerId, auth.user.id), inArray(threads.id, shared)) : eq(threads.ownerId, auth.user.id);
    return { where, walled };
  }

  private async threads(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const { where, walled } = await this.threadScope(auth);
    const rows = await getDb().select().from(threads).where(and(
      eq(threads.workspaceId, auth.workspace.id), where, ilike(threads.title, term),
    )).orderBy(desc(threads.updatedAt)).limit(n * 3);
    return rows.filter((r) => !walled.has(r.id)).slice(0, n).map((r) => ({
      type: 'thread', id: r.id, title: r.title, subtitle: null, href: `/t/${r.id}`, updatedAt: iso(r.updatedAt),
    }));
  }

  private async projects(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select().from(projects)
      .where(and(eq(projects.workspaceId, auth.workspace.id), isNull(projects.deletedAt), or(ilike(projects.name, term), ilike(projects.description, term))))
      .orderBy(desc(projects.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (p) => !!(await this.access.project(auth, p.id, 'view')));
    return ok.map((p) => ({
      type: 'project', id: p.id, title: p.name, subtitle: p.isKnowledgeBase ? 'Knowledge base' : p.description.slice(0, 120) || null,
      href: `/vault/${p.id}`, updatedAt: iso(p.updatedAt),
    }));
  }

  private async files(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select({
      id: files.id, name: files.name, projectId: files.projectId, threadId: files.threadId, createdAt: files.createdAt,
      projectName: projects.name, projectDeleted: projects.deletedAt,
    }).from(files)
      .leftJoin(projects, eq(projects.id, files.projectId))
      .where(and(eq(files.workspaceId, auth.workspace.id), isNull(files.deletedAt), ilike(files.name, term)))
      .orderBy(desc(files.createdAt)).limit(n * 5);
    const live = rows.filter((f) => (f.projectId || f.threadId) && !f.projectDeleted);
    // Thread attachments follow the thread list rule (admins do not see other people's threads in search).
    const threadIds = [...new Set(live.map((f) => (f.projectId ? null : f.threadId)).filter((x): x is string => !!x))];
    let visibleThreads = new Set<string>();
    if (threadIds.length) {
      const { where, walled } = await this.threadScope(auth);
      const vis = await getDb().select({ id: threads.id }).from(threads)
        .where(and(eq(threads.workspaceId, auth.workspace.id), inArray(threads.id, threadIds), where));
      visibleThreads = new Set(vis.map((t) => t.id).filter((id) => !walled.has(id)));
    }
    const ok = await this.keep(live, n, async (f) => {
      if (!f.projectId && !visibleThreads.has(f.threadId!)) return false;
      return !!(await this.access.file(auth, f.id, 'view'));
    });
    return ok.map((f) => ({
      type: 'file', id: f.id, title: f.name,
      subtitle: f.projectId ? f.projectName ?? 'Vault' : 'Attached to a thread',
      href: f.projectId ? `/vault/${f.projectId}?file=${f.id}` : `/t/${f.threadId}`,
      updatedAt: iso(f.createdAt),
    }));
  }

  private async grids(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select({ grid: grids, projectName: projects.name }).from(grids)
      .leftJoin(projects, eq(projects.id, grids.projectId)) // Phase 8 — G: standalone tables
      .where(and(eq(grids.workspaceId, auth.workspace.id), isNull(projects.deletedAt), ilike(grids.name, term)))
      .orderBy(desc(grids.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (r) => !!(await this.access.grid(auth, r.grid.id, 'view')));
    return ok.map(({ grid: g, projectName }) => ({
      type: 'grid', id: g.id, title: g.name, subtitle: projectName ?? 'Review table', href: g.projectId ? `/vault/${g.projectId}/grids/${g.id}` : `/grids/${g.id}`, updatedAt: iso(g.updatedAt),
    }));
  }

  private async workflows(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select().from(workflows)
      .where(and(
        or(isNull(workflows.workspaceId), eq(workflows.workspaceId, auth.workspace.id)),
        or(ilike(workflows.name, term), ilike(workflows.description, term)),
      ))
      .orderBy(desc(workflows.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (w) => !!(await this.access.workflow(auth, w.id, 'view')));
    return ok.map((w) => ({
      type: 'workflow', id: w.id, title: w.name, subtitle: w.workspaceId ? w.category : `${w.category} · Built-in`, href: `/workflows/${w.id}`, updatedAt: iso(w.updatedAt),
    }));
  }

  /** Custom agents visible to the caller (owned, shared with them, or published) — the Agent Builder's own list rule. */
  private async agents(auth: AuthContext, raw: string, n: number): Promise<SearchResultDTO[]> {
    const needle = raw.toLowerCase();
    const list = await this.agentsSvc.listFor(auth, { scope: 'visible', archived: false });
    return list
      .filter((a) => a.name.toLowerCase().includes(needle) || a.handle.includes(needle) || a.description.toLowerCase().includes(needle))
      .slice(0, n)
      .map((a) => ({ type: 'agent', id: a.id, title: a.name, subtitle: `@${a.handle}`, href: `/agents/builder/${a.id}`, updatedAt: a.updatedAt ?? null }));
  }

  private async matters(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select().from(matters)
      .where(and(eq(matters.workspaceId, auth.workspace.id), or(ilike(matters.name, term), ilike(matters.matterNumber, term), ilike(matters.clientName, term))))
      .orderBy(desc(matters.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (m) => !!(await this.access.permissionFor(auth, 'matter', m.id, m.ownerId)));
    return ok.map((m) => ({
      type: 'matter', id: m.id, title: m.name, subtitle: [m.matterNumber, m.clientName].filter(Boolean).join(' · ') || null,
      href: `/matters/${m.id}`, updatedAt: iso(m.updatedAt),
    }));
  }

  private async contracts(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select().from(contracts)
      .where(and(eq(contracts.workspaceId, auth.workspace.id), or(ilike(contracts.title, term), ilike(contracts.counterparty, term))))
      .orderBy(desc(contracts.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (c) => !!(await this.contractsSvc.permission(auth, c)));
    return ok.map((c) => ({
      type: 'contract', id: c.id, title: c.title, subtitle: [c.counterparty, c.contractType].filter(Boolean).join(' · ') || null,
      href: `/contracts/${c.id}`, updatedAt: iso(c.updatedAt),
    }));
  }

  /** Same visibility as GET /chronologies: not walled, and view permission through the chronology service. */
  private async chronologies(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const walled = await wallScreenedIds(auth, 'chronology');
    const rows = (await getDb().select().from(chronologies)
      .where(and(eq(chronologies.workspaceId, auth.workspace.id), or(ilike(chronologies.name, term), ilike(chronologies.description, term))))
      .orderBy(desc(chronologies.updatedAt)).limit(n * 4)).filter((c) => !walled.has(c.id));
    const visible = await this.chronologiesSvc.visible(auth, rows);
    return visible.slice(0, n).map(({ chronology: c }) => ({
      type: 'chronology', id: c.id, title: c.name, subtitle: c.description.slice(0, 120) || null, href: `/chronologies/${c.id}`, updatedAt: iso(c.updatedAt),
    }));
  }

  /** Research runs are private to the user who started them (same rule as GET /research). */
  private async research(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    const rows = await getDb().select().from(researchRuns)
      .where(and(eq(researchRuns.workspaceId, auth.workspace.id), eq(researchRuns.userId, auth.user.id), ilike(researchRuns.question, term)))
      .orderBy(desc(researchRuns.updatedAt)).limit(n);
    return rows.map((r) => ({
      type: 'research', id: r.id, title: r.question.length > 120 ? `${r.question.slice(0, 117)}...` : r.question, subtitle: r.status,
      href: `/research/${r.id}`, updatedAt: iso(r.updatedAt),
    }));
  }

  private async documents(auth: AuthContext, term: string, n: number): Promise<SearchResultDTO[]> {
    if (!(await ai().isAssistFeatureOn('documents', auth.workspace.id, auth.user.id))) return [];
    const rows = await getDb().select().from(documents)
      .where(and(eq(documents.workspaceId, auth.workspace.id), ilike(documents.title, term)))
      .orderBy(desc(documents.updatedAt)).limit(n * 4);
    const ok = await this.keep(rows, n, async (d) => !!(await this.documentsSvc.permission(auth, d)));
    return ok.map((d) => ({ type: 'document', id: d.id, title: d.title, subtitle: null, href: `/documents/${d.id}`, updatedAt: iso(d.updatedAt) }));
  }
}
