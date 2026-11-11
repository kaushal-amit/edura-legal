import { Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, getDb, inArray, projects, researchRuns } from '@edura/db';
import { enqueueResearch, type ResearchJob } from '@edura/queue';
import {
  RESEARCH_DEFAULT_BUDGET, RESEARCH_MAX_BUDGET,
  type KnowledgeSourceId, type ResearchBudget, type ResearchPlanStep, type ResearchRunDTO, type ResearchRunSummaryDTO, type ResearchUsage,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import type { AuthContext } from '../common/types.js';

export type ResearchRow = typeof researchRuns.$inferSelect;

export function budgetOf(b: Partial<ResearchBudget> | null | undefined): ResearchBudget {
  const n = (v: unknown, def: number, min: number, max: number) => {
    const x = Math.floor(Number(v));
    return Number.isFinite(x) && x > 0 ? Math.min(Math.max(x, min), max) : def;
  };
  return {
    maxSearches: n(b?.maxSearches, RESEARCH_DEFAULT_BUDGET.maxSearches, 1, RESEARCH_MAX_BUDGET.maxSearches),
    maxTokens: n(b?.maxTokens, RESEARCH_DEFAULT_BUDGET.maxTokens, 5_000, RESEARCH_MAX_BUDGET.maxTokens),
  };
}

export function metaOf(r: Pick<ResearchRow, 'metadata'>) {
  const m = (r.metadata ?? {}) as Record<string, unknown>;
  const u = (m.usage ?? {}) as Partial<ResearchUsage>;
  return {
    title: typeof m.title === 'string' ? m.title : '',
    budget: budgetOf(m.budget as Partial<ResearchBudget> | undefined),
    usage: { searches: Number(u.searches ?? 0), inputTokens: Number(u.inputTokens ?? 0), outputTokens: Number(u.outputTokens ?? 0) },
    notes: Array.isArray(m.notes) ? (m.notes as unknown[]).map(String) : [],
    available: Array.isArray(m.available) ? (m.available as unknown[]).map(String) : null,
    citeCheckId: typeof m.citeCheckId === 'string' ? m.citeCheckId : null,
  };
}

const planOf = (r: ResearchRow) => (Array.isArray(r.plan) ? r.plan : []) as unknown as ResearchPlanStep[];

export function toResearchSummary(r: ResearchRow): ResearchRunSummaryDTO {
  const meta = metaOf(r);
  const plan = planOf(r);
  return {
    id: r.id,
    title: meta.title || r.question.slice(0, 80),
    question: r.question,
    status: r.status,
    jurisdictions: r.jurisdictions,
    sources: r.sources as KnowledgeSourceId[],
    projectIds: r.projectIds,
    searchCount: meta.usage.searches || plan.reduce((n, s) => n + (s.searches?.length ?? 0), 0),
    citationCount: (r.citations ?? []).length,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

@Injectable()
export class ResearchService {
  /** Queue dispatch (replaced in tests so jobs run in-process instead of on a live worker). */
  dispatch: (job: ResearchJob) => Promise<unknown> = (job) => enqueueResearch(job);

  /** Research runs are personal: only the user who started one can see it (404 otherwise). */
  async run(auth: AuthContext, id: string): Promise<ResearchRow> {
    assertUuid(id, 'Research run');
    const [row] = await getDb().select().from(researchRuns)
      .where(and(eq(researchRuns.id, id), eq(researchRuns.workspaceId, auth.workspace.id), eq(researchRuns.userId, auth.user.id))).limit(1);
    if (!row) throw new NotFoundException('Research run not found');
    return row;
  }

  async detail(r: ResearchRow): Promise<ResearchRunDTO> {
    const meta = metaOf(r);
    const names = r.projectIds.length
      ? await getDb().select({ id: projects.id, name: projects.name }).from(projects)
        .where(and(inArray(projects.id, r.projectIds), eq(projects.workspaceId, r.workspaceId)))
      : [];
    return {
      ...toResearchSummary(r),
      plan: planOf(r),
      report: r.report,
      citations: r.citations ?? [],
      error: r.error,
      budget: meta.budget,
      usage: meta.usage,
      threadId: r.threadId,
      notes: meta.notes,
      projects: r.projectIds.map((id) => ({ id, name: names.find((n) => n.id === id)?.name ?? 'Project' })),
      citeCheckId: meta.citeCheckId,
    };
  }
}
