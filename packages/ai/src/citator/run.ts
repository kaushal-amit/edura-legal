/**
 * Cite check job (database side): load the text to check (pasted text, a Vault file, an Assist message or a
 * research report), run the pipeline with the CourtListener client and the `case_treatments` cache, and
 * store the results on the `cite_checks` row.
 */
import { and, caseTreatments, citeChecks, eq, getDb, inArray, messages, researchRuns, sql } from '@edura/db';
import { getFileText } from '@edura/retrieval';
import {
  CITATOR_DEFAULT_CITING_CAP, CITATOR_MAX_CASES,
  type CiteCheckResult, type CiteCheckStreamEvent, type CaseTreatmentValue,
} from '@edura/shared';
import { courtlistener } from '@edura/sources';
import { stripMarkers } from '../citations.js';
import { loadSettings } from '../context.js';
import { isMockLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { checkCitations, type CachedTreatment, type CitatorClient, type TreatmentCache } from './check.js';
import { queueGraphJob } from '../graph/enqueue.js';
import { publicPropositionSources, withWorkspaceCaseLaw } from '../caselaw-p14.js';
import { heuristicPropositionAssessor, llmPropositionAssessor } from './proposition.js';

/** Cache over `case_treatments` (shared by all workspaces: it holds public case law only). */
export function dbTreatmentCache(): TreatmentCache {
  return {
    async get(cited, citing) {
      if (!citing.length) return new Map();
      const rows = await getDb().select().from(caseTreatments)
        .where(and(eq(caseTreatments.citedOpinionId, cited), inArray(caseTreatments.citingOpinionId, citing)));
      return new Map(rows.map((r) => [r.citingOpinionId, {
        citedOpinionId: r.citedOpinionId, citingOpinionId: r.citingOpinionId, treatment: r.treatment as CaseTreatmentValue,
        evidence: r.evidence, reason: String(r.metadata?.reason ?? ''), citingCaseName: r.citingCaseName, citingCourt: r.citingCourt,
        citingCourtId: String(r.metadata?.courtId ?? ''), citingDate: r.citingDate, citingUrl: r.citingUrl, model: r.model,
      } satisfies CachedTreatment]));
    },
    async put(rows) {
      if (!rows.length) return;
      await getDb().insert(caseTreatments).values(rows.map((r) => ({
        citedOpinionId: r.citedOpinionId, citingOpinionId: r.citingOpinionId, treatment: r.treatment, evidence: r.evidence,
        citingCaseName: r.citingCaseName.slice(0, 500), citingCourt: r.citingCourt.slice(0, 200), citingDate: r.citingDate,
        citingUrl: r.citingUrl, model: r.model, metadata: { reason: r.reason, courtId: r.citingCourtId }, checkedAt: new Date(),
      }))).onConflictDoUpdate({
        target: [caseTreatments.citedOpinionId, caseTreatments.citingOpinionId],
        set: {
          treatment: sql`excluded.treatment`, evidence: sql`excluded.evidence`, citingCaseName: sql`excluded.citing_case_name`,
          citingCourt: sql`excluded.citing_court`, citingDate: sql`excluded.citing_date`, citingUrl: sql`excluded.citing_url`,
          model: sql`excluded.model`, metadata: sql`excluded.metadata`, checkedAt: sql`excluded.checked_at`,
        },
      });
    },
  };
}

/** The default client: COURTLISTENER_BASE_URL / COURTLISTENER_TOKEN from the environment. */
export function defaultCitatorClient(): CitatorClient {
  return courtlistener.client();
}

/** Text of the source of a cite check (null when it is gone). Markers are removed from Assist / research text. */
export async function citeCheckSourceText(row: { workspaceId: string; sourceKind: string; sourceId: string | null; metadata: Record<string, unknown> }): Promise<string | null> {
  const db = getDb();
  if (row.sourceKind === 'text') return typeof row.metadata.text === 'string' ? row.metadata.text : null;
  if (!row.sourceId) return null;
  if (row.sourceKind === 'file') return (await getFileText(row.sourceId))?.text ?? null;
  if (row.sourceKind === 'message') {
    const [m] = await db.select({ content: messages.content, draft: messages.draft }).from(messages).where(eq(messages.id, row.sourceId));
    return m ? stripMarkers([m.content, m.draft ?? ''].filter(Boolean).join('\n\n')) : null;
  }
  if (row.sourceKind === 'research') {
    const [r] = await db.select({ report: researchRuns.report }).from(researchRuns)
      .where(and(eq(researchRuns.id, row.sourceId), eq(researchRuns.workspaceId, row.workspaceId)));
    return r?.report ? stripMarkers(r.report) : null;
  }
  return null;
}

export interface RunCiteCheckOptions {
  emit?: (e: CiteCheckStreamEvent) => void | Promise<void>;
  client?: CitatorClient | null;
  cache?: TreatmentCache;
  citingCap?: number;
  signal?: AbortSignal;
  /** Phase 14 — P3: proposition source texts (tests inject them; default: the public sources). */
  propositionSources?: import('./coverage-p14.js').PropositionSourceProvider | null;
}

export async function runCiteCheck(checkId: string, opts: RunCiteCheckOptions = {}): Promise<{ results: CiteCheckResult[]; notes: string[] }> {
  const [row] = await getDb().select({ workspaceId: citeChecks.workspaceId }).from(citeChecks).where(eq(citeChecks.id, checkId));
  if (!row) throw new Error('Cite check not found');
  // Phase 14 — P3: the workspace's own CourtListener token (Settings), else the server's.
  return withWorkspaceCaseLaw(row.workspaceId, () => runCiteCheckScoped(checkId, opts));
}

async function runCiteCheckScoped(checkId: string, opts: RunCiteCheckOptions): Promise<{ results: CiteCheckResult[]; notes: string[] }> {
  const db = getDb();
  const [row] = await db.select().from(citeChecks).where(eq(citeChecks.id, checkId));
  if (!row) throw new Error('Cite check not found');
  const emit = async (e: CiteCheckStreamEvent) => { try { await opts.emit?.(e); } catch { /* best effort */ } };
  await db.update(citeChecks).set({ status: 'running', error: null, updatedAt: new Date() }).where(eq(citeChecks.id, checkId));
  await emit({ type: 'citecheck.status', checkId, status: 'running' });

  const text = await citeCheckSourceText(row);
  if (text == null) throw new Error('The text to check is no longer available');
  const settings = await loadSettings(row.workspaceId);
  const allowed = settings.allowedModelTiers;
  const client = opts.client === undefined ? defaultCitatorClient() : opts.client;
  const cap = opts.citingCap ?? (Number(row.metadata?.citingCap) || CITATOR_DEFAULT_CITING_CAP);
  const results: CiteCheckResult[] = [];
  const usage: import('../llm/index.js').UsageContext = { workspaceId: row.workspaceId, userId: row.userId, feature: 'citator' };
  const sources = opts.propositionSources === undefined ? publicPropositionSources(client) : opts.propositionSources;
  const out = await checkCitations({
    propositions: sources ? { provider: sources, assess: isMockLLM() ? heuristicPropositionAssessor : llmPropositionAssessor({ allowed, usage, signal: opts.signal }) } : undefined,
    text, client, cache: opts.cache ?? dbTreatmentCache(), citingCap: cap, maxCases: CITATOR_MAX_CASES,
    model: isMockLLM() ? 'mock' : modelFor('standard', allowed), allowed,
    usage: { workspaceId: row.workspaceId, userId: row.userId, feature: 'citator' }, signal: opts.signal,
    emit: async (e) => {
      if (e.type === 'progress') await emit({ type: 'citecheck.progress', checkId, done: e.done, total: e.total, label: e.label });
      else { results.push(e.result); await emit({ type: 'citecheck.result', checkId, result: e.result }); }
    },
  });
  await db.update(citeChecks).set({
    status: 'done', results: out.results as unknown as Record<string, unknown>[], error: null, updatedAt: new Date(),
    metadata: sql`${citeChecks.metadata} || ${JSON.stringify({ tokenConfigured: out.tokenConfigured, notes: out.notes, citingCap: cap, chars: text.length })}::jsonb`,
  }).where(eq(citeChecks.id, checkId));
  await emit({ type: 'citecheck.status', checkId, status: 'done' });
  // Phase 5 (knowledge graph): record the checked cases and their treatment edges (best effort, queued).
  if (out.results.some((r) => r.resolution === 'resolved')) void queueGraphJob({ action: 'ingest', workspaceId: row.workspaceId, source: 'citecheck', sourceId: checkId });
  return { results: out.results, notes: out.notes };
}

/** Mark a failed check (worker error path). */
export async function failCiteCheck(checkId: string, error: string, emit?: (e: CiteCheckStreamEvent) => void | Promise<void>): Promise<void> {
  await getDb().update(citeChecks).set({ status: 'failed', error: error.slice(0, 2000), updatedAt: new Date() }).where(eq(citeChecks.id, checkId)).catch(() => undefined);
  try { await emit?.({ type: 'citecheck.status', checkId, status: 'failed', error }); } catch { /* best effort */ }
}
