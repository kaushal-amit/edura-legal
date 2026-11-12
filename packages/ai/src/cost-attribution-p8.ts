// Phase 8 — M: per-matter cost attribution. A model call is tagged with the matter (and client-matter) it was made for,
// either explicitly (UsageContext.matterId / clientMatterId) or through an ambient context set by the entry point
// (an Assist turn, an agent run, a grid job) with withAttribution(). callLLM's usage sink reads both.
import { AsyncLocalStorage } from 'node:async_hooks';
import { and, agentRuns, clientMatterTags, eq, getDb, grids, tasks, matters, projects, sql, usageEvents } from '@edura/db';
import { INSIGHT_PRICE_PER_MTOK } from './insights/metrics.js';

export interface UsageAttribution { matterId?: string | null; clientMatterId?: string | null }

const als = new AsyncLocalStorage<UsageAttribution>();

/** Runs `fn` with an ambient attribution; every callLLM inside it is tagged unless its own context says otherwise. */
export function withAttribution<T>(attr: UsageAttribution, fn: () => Promise<T>): Promise<T> {
  if (!attr.matterId && !attr.clientMatterId) return fn();
  return als.run({ matterId: attr.matterId ?? null, clientMatterId: attr.clientMatterId ?? null }, fn);
}
export function currentAttribution(): UsageAttribution { return als.getStore() ?? {}; }

type Tag = { resourceType: 'thread' | 'project' | 'grid'; resourceId: string };

async function clientMatterFor(workspaceId: string, tags: Tag[]): Promise<string | null> {
  const db = getDb();
  for (const t of tags) {
    const [row] = await db.select({ id: clientMatterTags.clientMatterId }).from(clientMatterTags)
      .where(and(eq(clientMatterTags.workspaceId, workspaceId), eq(clientMatterTags.resourceType, t.resourceType), eq(clientMatterTags.resourceId, t.resourceId))).limit(1);
    if (row) return row.id;
  }
  return null;
}

async function matterForProject(workspaceId: string, projectId: string | null | undefined): Promise<string | null> {
  if (!projectId) return null;
  const [row] = await getDb().select({ id: matters.id }).from(matters)
    .where(and(eq(matters.workspaceId, workspaceId), eq(matters.projectId, projectId))).limit(1);
  return row?.id ?? null;
}

/**
 * The matter and client-matter a unit of work belongs to, from what the caller knows:
 *  - matterId (matter tasks), projectId (a project linked to a matter), threadId (Assist; its context projects and its client-matter tag),
 *  - gridId (a grid in a matter's project, or tagged), agentRunId (a matter task's run, its thread, or its context project).
 * Never throws; attribution is best effort.
 */
export async function resolveAttribution(a: {
  workspaceId: string; matterId?: string | null; projectId?: string | null; projectIds?: string[]; threadId?: string | null; gridId?: string | null; agentRunId?: string | null;
}): Promise<UsageAttribution> {
  try {
    const db = getDb();
    let matterId = a.matterId ?? null;
    const tags: Tag[] = [];
    const projectIds = [...(a.projectIds ?? []), ...(a.projectId ? [a.projectId] : [])];
    let threadId = a.threadId ?? null;
    if (a.agentRunId) {
      const [run] = await db.select({ threadId: agentRuns.threadId, context: agentRuns.context }).from(agentRuns)
        .where(and(eq(agentRuns.id, a.agentRunId), eq(agentRuns.workspaceId, a.workspaceId))).limit(1);
      if (run) {
        threadId = threadId ?? run.threadId;
        projectIds.push(...(run.context?.projectIds ?? []));
        const [task] = await db.select({ matterId: tasks.matterId }).from(tasks).where(eq(tasks.agentRunId, a.agentRunId)).limit(1);
        if (task) matterId = matterId ?? task.matterId;
      }
    }
    if (a.gridId) {
      const [g] = await db.select({ projectId: grids.projectId }).from(grids).where(and(eq(grids.id, a.gridId), eq(grids.workspaceId, a.workspaceId))).limit(1);
      tags.push({ resourceType: 'grid', resourceId: a.gridId });
      if (g?.projectId) projectIds.push(g.projectId);
    }
    if (threadId) tags.push({ resourceType: 'thread', resourceId: threadId });
    for (const p of projectIds) tags.push({ resourceType: 'project', resourceId: p });
    for (const p of projectIds) { matterId = matterId ?? await matterForProject(a.workspaceId, p); if (matterId) break; }
    const clientMatterId = await clientMatterFor(a.workspaceId, tags);
    return { matterId, clientMatterId };
  } catch {
    return {};
  }
}

/** Estimated cost in SQL (list prices per model tier, same as Insights). */
export function usageCostSql() {
  const p = INSIGHT_PRICE_PER_MTOK;
  return sql<number>`coalesce(sum(case ${usageEvents.tier}
    when 'deep' then ${usageEvents.inputTokens} * ${p.deep.input}::float8 + ${usageEvents.outputTokens} * ${p.deep.output}::float8
    when 'fast' then ${usageEvents.inputTokens} * ${p.fast.input}::float8 + ${usageEvents.outputTokens} * ${p.fast.output}::float8
    else ${usageEvents.inputTokens} * ${p.standard.input}::float8 + ${usageEvents.outputTokens} * ${p.standard.output}::float8 end), 0)::float8 / 1000000.0`;
}

/** Convenience for entry points: resolve, then run `fn` inside the attribution. */
export async function withResolvedAttribution<T>(
  a: Parameters<typeof resolveAttribution>[0], fn: () => Promise<T>,
): Promise<T> {
  return withAttribution(await resolveAttribution(a), fn);
}

/** Entry-point helpers: look up the owning workspace from the id the job was started with. */
export async function withAgentRunAttribution<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const [run] = await getDb().select({ workspaceId: agentRuns.workspaceId }).from(agentRuns).where(eq(agentRuns.id, runId)).limit(1).catch(() => []);
  return run ? withResolvedAttribution({ workspaceId: run.workspaceId, agentRunId: runId }, fn) : fn();
}
export async function withGridAttribution<T>(gridId: string, fn: () => Promise<T>): Promise<T> {
  const [g] = await getDb().select({ workspaceId: grids.workspaceId }).from(grids).where(eq(grids.id, gridId)).limit(1).catch(() => []);
  return g ? withResolvedAttribution({ workspaceId: g.workspaceId, gridId }, fn) : fn();
}
