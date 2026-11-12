// Phase 8 — G (G16): POST /assist/suggest ranks what the caller can use for the draft prompt: knowledge sources,
// Vault projects, review tables, workflows and custom agents. Keyword overlap + recent use; no model call (the web app
// debounces keystrokes). Access is checked with the same rules as opening each item.
import { Controller, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';
import { and, desc, eq, getDb, grids, isNull, or, projects, workflows } from '@edura/db';
import { AssistSuggestSchema, AssistSuggestUseSchema, type AssistSuggestionDTO, type AssistSuggestionsDTO, type KnowledgeSourceId } from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AgentBuilderService } from '../agent-builder/agent-builder.service.js';
import { isFeatureOn } from '../common/features.js';
import { ai, sources } from '../common/lazy.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';

const CANDIDATES_PER_KIND = 300;

@Controller('assist')
export class AssistSuggestController {
  constructor(private readonly access: AccessService, private readonly agents: AgentBuilderService) {}

  @Post('suggest')
  @AllowViewer()
  @HttpCode(200)
  async suggest(@Auth() auth: AuthContext, @ZBody(AssistSuggestSchema) body: z.infer<typeof AssistSuggestSchema>): Promise<AssistSuggestionsDTO> {
    if (!(await isFeatureOn(auth, 'assist_suggestions'))) return { suggestions: [] };
    const db = getDb();
    const ws = auth.workspace.id;
    const enabled = auth.workspace.settings?.enabledSources ?? [];
    const sourceCands = enabled.flatMap((id) => {
      try {
        const s = sources().getSource(id as KnowledgeSourceId);
        if (!s.configured()) return [];
        return [{ kind: 'source' as const, id, title: s.name, subtitle: s.jurisdiction ?? null, keywords: `${s.description} ${ai().SOURCE_KEYWORDS[id] ?? ''}` }];
      } catch { return []; }
    });
    const [projectRows, gridRows, workflowRows, agentList] = await Promise.all([
      db.select({ id: projects.id, name: projects.name, description: projects.description }).from(projects)
        .where(and(eq(projects.workspaceId, ws), isNull(projects.deletedAt))).orderBy(desc(projects.updatedAt)).limit(CANDIDATES_PER_KIND),
      db.select({ id: grids.id, name: grids.name, projectName: projects.name }).from(grids).leftJoin(projects, eq(projects.id, grids.projectId))
        .where(and(eq(grids.workspaceId, ws), isNull(projects.deletedAt))).orderBy(desc(grids.updatedAt)).limit(CANDIDATES_PER_KIND),
      db.select({ id: workflows.id, name: workflows.name, description: workflows.description, category: workflows.category }).from(workflows)
        .where(or(eq(workflows.workspaceId, ws), isNull(workflows.workspaceId))).orderBy(desc(workflows.updatedAt)).limit(CANDIDATES_PER_KIND),
      auth.role === 'guest' ? Promise.resolve([]) : this.agents.listFor(auth, { scope: 'runnable', archived: false }).catch(() => []),
    ]);
    const candidates = [
      ...sourceCands,
      ...projectRows.map((p) => ({ kind: 'project' as const, id: p.id, title: p.name, subtitle: 'Vault project', keywords: p.description ?? '' })),
      ...gridRows.map((g) => ({ kind: 'grid' as const, id: g.id, title: g.name, subtitle: g.projectName ?? 'Review table' })),
      ...workflowRows.map((w) => ({ kind: 'workflow' as const, id: w.id, title: w.name, subtitle: w.category, keywords: w.description, href: `/workflows/${w.id}` })),
      ...agentList.map((a) => ({ kind: 'agent' as const, id: a.id, title: a.name, subtitle: `@${a.handle}`, keywords: a.description, handle: a.handle })),
    ];
    const recent = await ai().loadRecentUse(ws, auth.user.id);
    const ranked: AssistSuggestionDTO[] = ai().rankSuggestions(body.prompt, candidates, recent, { limit: 40, exclude: body.exclude });
    // Keep only what the caller may open (sources and agents are already filtered).
    const out: AssistSuggestionDTO[] = [];
    for (const s of ranked) {
      if (out.length >= body.limit) break;
      const ok = s.kind === 'project' ? await this.access.project(auth, s.id, 'view').then(() => true, () => false)
        : s.kind === 'grid' ? await this.access.grid(auth, s.id, 'view').then(() => true, () => false)
          : s.kind === 'workflow' ? await this.access.workflow(auth, s.id, 'view').then(() => true, () => false)
            : true;
      if (ok) out.push(s);
    }
    return { suggestions: out };
  }

  /** Records that the user picked a suggestion (the recent-use half of the ranking). Not audited: no content change. */
  @Post('suggest/use')
  @AllowViewer()
  @HttpCode(204)
  async use(@Auth() auth: AuthContext, @ZBody(AssistSuggestUseSchema) body: z.infer<typeof AssistSuggestUseSchema>): Promise<void> {
    await ai().recordSuggestionUse(auth.workspace.id, auth.user.id, body.kind, body.id);
  }
}
