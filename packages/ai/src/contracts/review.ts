/**
 * Contract review orchestrator (runs in the worker for QUEUES.contract jobs; tests call it directly).
 * Findings are claimed atomically (pending → running), so two orchestrators never run the same rule twice.
 */
import {
  and, asc, contractFindings, contracts, contractVersions, desc, eq, files, getDb, inArray, notInArray, obligations,
  playbookRules, sql,
} from '@edura/db';
import { getFileText } from '@edura/retrieval';
import { emitDomainEvent, tryLock } from '@edura/queue';
import {
  readFindingP7, readReviewMode, readReviewParams, ruleStructure,
  type Citation, type ContractFindingDTO, type ContractFindingP7Extra, type ContractFindingStatus, type ContractStatus,
  type ContractStreamEvent, type PlaybookSeverity,
} from '@edura/shared';
import { loadSettings } from '../context.js';
import { analyzeContractRuleP7 } from '../playbook-p7/analyze.js';
import { extractContractObligations, summarizeContractFindings } from './analyze.js';
import { detectParties } from './heuristics.js';
import { resolveContractParty } from '../party-p14.js'; // Phase 14 — P1

export const CONTRACT_RULE_CONCURRENCY = 6;

type FindingRow = typeof contractFindings.$inferSelect;
type Emit = (e: ContractStreamEvent) => void | Promise<void>;

/** A `contract.finding` event; Phase 7 — D adds the finding's review detail (`p7`) for the live UI. */
function findingEvent(contractId: string, f: FindingRow): ContractStreamEvent {
  const e: ContractStreamEvent & ContractFindingP7Extra = {
    type: 'contract.finding', contractId, finding: toContractFindingDTO(f), p7: readFindingP7(f.id, f.metadata),
  };
  return e;
}

export function toContractFindingDTO(f: FindingRow): ContractFindingDTO {
  const m = (f.metadata ?? {}) as Record<string, unknown>;
  return {
    id: f.id, versionId: f.versionId, ruleId: f.ruleId, ruleTitle: f.ruleTitle,
    ordinal: typeof m.ordinal === 'number' ? m.ordinal : 0,
    severity: (['low', 'medium', 'high'].includes(String(m.severity)) ? m.severity : 'medium') as PlaybookSeverity,
    label: f.label, status: f.status, clauseText: f.clauseText, clauseExact: m.clauseExact === true,
    explanation: f.explanation, suggestedRedline: f.suggestedRedline,
    originalRedline: typeof m.originalRedline === 'string' ? m.originalRedline : null,
    citations: f.citations ?? [], error: f.error, editedBy: f.editedBy,
    updatedAt: (f.updatedAt instanceof Date ? f.updatedAt : new Date(f.updatedAt)).toISOString(),
    ...findingPartyFields(m),
  };
}

/** Phase 14 — P1: stance and party of a finding (metadata.p14), for the DTO. */
export function findingPartyFields(m: Record<string, unknown>): Pick<ContractFindingDTO, 'stance' | 'actingFor'> {
  const p = (m.p14 ?? null) as { stance?: unknown; actingFor?: unknown } | null;
  if (!p) return {};
  const stance = ['favourable', 'balanced', 'unfavourable', 'unknown'].includes(String(p.stance)) ? p.stance as ContractFindingDTO['stance'] : null;
  return { stance, actingFor: typeof p.actingFor === 'string' ? p.actingFor : null };
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

export async function latestContractVersion(contractId: string) {
  const [v] = await getDb().select().from(contractVersions).where(eq(contractVersions.contractId, contractId))
    .orderBy(desc(contractVersions.versionNumber)).limit(1);
  return v ?? null;
}

const RESET = {
  status: 'pending' as ContractFindingStatus, label: null, clauseText: null, explanation: null, suggestedRedline: null,
  citations: [] as Citation[], error: null, editedBy: null,
};

/**
 * Creates/resets the pending findings for the contract's current version: one per playbook rule
 * (full review), or just `findingIds`. Sets the contract to `reviewing`. Idempotent; used by the API
 * (so the UI shows pending rows at once) and by the orchestrator.
 */
export async function prepareContractReview(contractId: string, opts: { findingIds?: string[]; playbookId?: string } = {}): Promise<{ versionId: string; pending: number }> {
  const db = getDb();
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  if (!contract) throw new Error('Contract not found');
  const version = await latestContractVersion(contractId);
  if (!version) throw new Error('Contract has no version');
  const playbookId = opts.playbookId ?? contract.playbookId;
  if (!playbookId) throw new Error('Select a playbook before running the review');

  if (opts.findingIds?.length) {
    const rows = await db.update(contractFindings).set({ ...RESET, updatedAt: new Date() })
      .where(and(eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id), inArray(contractFindings.id, opts.findingIds)))
      .returning({ id: contractFindings.id });
    await db.update(contracts).set({ status: 'reviewing', error: null, updatedAt: new Date() }).where(eq(contracts.id, contractId));
    return { versionId: version.id, pending: rows.length };
  }

  const rules = await db.select().from(playbookRules).where(eq(playbookRules.playbookId, playbookId)).orderBy(asc(playbookRules.ordinal));
  if (!rules.length) throw new Error('The selected playbook has no rules');
  const existing = await db.select().from(contractFindings)
    .where(and(eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id)));
  const byRule = new Map(existing.filter((f) => f.ruleId).map((f) => [f.ruleId!, f]));
  const keep: string[] = [];
  for (const r of rules) {
    const metadata = { ordinal: r.ordinal, severity: r.severity };
    const prev = byRule.get(r.id);
    if (prev) {
      keep.push(prev.id);
      await db.update(contractFindings).set({ ...RESET, ruleTitle: r.title, metadata, updatedAt: new Date() }).where(eq(contractFindings.id, prev.id));
    } else {
      const [row] = await db.insert(contractFindings).values({
        contractId, versionId: version.id, ruleId: r.id, ruleTitle: r.title, status: 'pending', metadata,
      }).returning({ id: contractFindings.id });
      keep.push(row!.id);
    }
  }
  // Findings for rules that are no longer in the playbook.
  await db.delete(contractFindings).where(and(
    eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id), notInArray(contractFindings.id, keep),
  ));
  await db.update(contracts).set({
    status: 'reviewing', error: null, summary: null, playbookId, updatedAt: new Date(),
    metadata: sql`${contracts.metadata} - 'riskLevel' - 'summaryCitations'`,
  }).where(eq(contracts.id, contractId));
  return { versionId: version.id, pending: rules.length };
}

/** Polls until the file is ingested. Throws if ingestion failed or timed out. */
export async function waitForContractFile(fileId: string, timeoutMs = 10 * 60_000, intervalMs = 2000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const [f] = await getDb().select({ status: files.status, error: files.error }).from(files).where(eq(files.id, fileId));
    if (!f) throw new Error('The contract file no longer exists');
    if (f.status === 'ready') return;
    if (f.status === 'failed') throw new Error(`The contract file could not be processed${f.error ? `: ${f.error}` : ''}`);
    if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting for the contract file to be processed');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

async function setStatus(contractId: string, status: ContractStatus, emit?: Emit, error: string | null = null) {
  await getDb().update(contracts).set({ status, error, updatedAt: new Date() }).where(eq(contracts.id, contractId));
  await emit?.({ type: 'contract.status', contractId, status, error });
}

export interface ContractReviewOutcome { status: ContractStatus; done: number; failed: number; summarized: boolean }

/**
 * Orchestrator: waits for the file, ensures pending findings exist, runs the pending rules with bounded
 * concurrency, persists + emits each finding, then writes the summary and marks the contract reviewed.
 */
export async function runContractReview(contractId: string, opts: {
  findingIds?: string[]; emit?: Emit; waitTimeoutMs?: number; signal?: AbortSignal;
} = {}): Promise<ContractReviewOutcome> {
  const db = getDb();
  const emit = opts.emit;
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  if (!contract) throw new Error('Contract not found');
  const version = await latestContractVersion(contractId);
  if (!version) throw new Error('Contract has no version');
  try {
    await waitForContractFile(version.fileId, opts.waitTimeoutMs);
  } catch (e) {
    await setStatus(contractId, 'failed', emit, e instanceof Error ? e.message : String(e));
    return { status: 'failed', done: 0, failed: 0, summarized: false };
  }

  let pending = await db.select().from(contractFindings).where(and(
    eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id), eq(contractFindings.status, 'pending'),
    ...(opts.findingIds?.length ? [inArray(contractFindings.id, opts.findingIds)] : []),
  ));
  const anyForVersion = await db.select({ id: contractFindings.id }).from(contractFindings)
    .where(and(eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id))).limit(1);
  if (!anyForVersion.length) {
    try {
      await prepareContractReview(contractId);
    } catch (e) {
      await setStatus(contractId, 'failed', emit, e instanceof Error ? e.message : String(e));
      return { status: 'failed', done: 0, failed: 0, summarized: false };
    }
    pending = await db.select().from(contractFindings).where(and(
      eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id), eq(contractFindings.status, 'pending'),
    ));
  }
  if (contract.status !== 'reviewing') await setStatus(contractId, 'reviewing', emit);

  const [file] = await db.select({ name: files.name }).from(files).where(eq(files.id, version.fileId));
  const fullText = (await getFileText(version.fileId).catch(() => null))?.text ?? null;
  const settings = await loadSettings(contract.workspaceId);
  const ruleIds = pending.map((f) => f.ruleId).filter((x): x is string => !!x);
  const rules = ruleIds.length ? await db.select().from(playbookRules).where(inArray(playbookRules.id, ruleIds)) : [];
  const ruleById = new Map(rules.map((r) => [r.id, r]));
  // Phase 7 — D: review parameters and mode (contracts.metadata), and the changes already agreed in this version.
  const cmeta = (contract.metadata ?? {}) as Record<string, unknown>;
  const params = readReviewParams(cmeta.reviewParams);
  const mode = readReviewMode(cmeta.reviewMode);
  // Phase 14 — P1: the party we act for (contract → review parameter → matter → workspace); null = neutral review.
  const actingFor = await resolveContractParty(contract).catch(() => null);
  const accepted = await db.select({ id: contractFindings.id, ruleTitle: contractFindings.ruleTitle, redline: contractFindings.suggestedRedline })
    .from(contractFindings).where(and(
      eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id), eq(contractFindings.status, 'accepted'),
    ));

  let done = 0; let failed = 0;
  await mapLimit(pending, CONTRACT_RULE_CONCURRENCY, async (f) => {
    if (opts.signal?.aborted) return;
    const [claimed] = await db.update(contractFindings).set({ status: 'running', error: null, updatedAt: new Date() })
      .where(and(eq(contractFindings.id, f.id), eq(contractFindings.status, 'pending'))).returning();
    if (!claimed) return; // another orchestrator has it
    await emit?.(findingEvent(contractId, claimed));
    try {
      const rule = f.ruleId ? ruleById.get(f.ruleId) : undefined;
      if (!rule) throw new Error('The playbook rule for this finding was deleted');
      const detail = readFindingP7(f.id, claimed.metadata);
      const agreed = accepted.filter((x) => x.id !== f.id && x.redline?.trim()).map((x) => ({ ruleTitle: x.ruleTitle, text: x.redline! }));
      const r = await analyzeContractRuleP7({
        workspaceId: contract.workspaceId, userId: contract.ownerId, allowed: settings.allowedModelTiers, signal: opts.signal,
        fileId: version.fileId, fileName: file?.name ?? contract.title, fullText,
        rule: {
          title: rule.title, standardPosition: rule.standardPosition, fallbackPositions: rule.fallbackPositions ?? [], redFlags: rule.redFlags ?? [],
          guidance: rule.guidance, severity: rule.severity, ...ruleStructure(rule),
        },
        ctx: { params, mode, target: detail.target, instruction: detail.instruction, agreed, actingFor },
      });
      const [saved] = await db.update(contractFindings).set({
        status: 'done', label: r.label, clauseText: r.clauseText, explanation: r.explanation, suggestedRedline: r.suggestedRedline,
        citations: r.citations, error: null, editedBy: null, updatedAt: new Date(),
        metadata: {
          ...(claimed.metadata ?? {}), clauseExact: r.clauseExact, originalRedline: null,
          p7: { matched: r.matched, mode, agreedChanges: agreed.length },
          p14: { stance: r.stance, actingFor: actingFor?.name ?? null, role: actingFor?.role ?? null, source: actingFor?.source ?? null },
        },
      }).where(and(eq(contractFindings.id, f.id), eq(contractFindings.status, 'running'))).returning();
      done++;
      if (saved) await emit?.(findingEvent(contractId, saved));
    } catch (e) {
      failed++;
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
      const [saved] = await db.update(contractFindings).set({ status: 'error', error: msg, updatedAt: new Date() })
        .where(and(eq(contractFindings.id, f.id), eq(contractFindings.status, 'running'))).returning();
      if (saved) await emit?.(findingEvent(contractId, saved));
    }
  });

  // Only the orchestrator that sees the version complete writes the summary.
  const open = await db.select({ id: contractFindings.id }).from(contractFindings).where(and(
    eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id),
    inArray(contractFindings.status, ['pending', 'running']),
  )).limit(1);
  if (open.length || opts.signal?.aborted) return { status: 'reviewing', done, failed, summarized: false };
  const summarized = await finalizeContractReview(contractId, { emit });
  return { status: summarized ? 'reviewed' : 'reviewing', done, failed, summarized };
}

/** Summary (deep tier) over the current version's findings; sets status `reviewed` (or `negotiating` after v1). */
export async function finalizeContractReview(contractId: string, opts: { emit?: Emit; force?: boolean } = {}): Promise<boolean> {
  if (!opts.force) {
    try {
      if (!(await tryLock(`contract-summary:${contractId}`, 30))) return false;
    } catch { /* redis unavailable: proceed */ }
  }
  const db = getDb();
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  if (!contract) return false;
  const version = await latestContractVersion(contractId);
  if (!version) return false;
  const rows = await db.select().from(contractFindings)
    .where(and(eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id)));
  const findings = rows.map(toContractFindingDTO).sort((a, b) => a.ordinal - b.ordinal);
  const settings = await loadSettings(contract.workspaceId);
  const actingFor = await resolveContractParty(contract).catch(() => null); // Phase 14 — P1
  let summary: string | null = null;
  let meta: Record<string, unknown> = {};
  try {
    const s = await summarizeContractFindings({
      workspaceId: contract.workspaceId, userId: contract.ownerId, allowed: settings.allowedModelTiers,
      title: contract.title, counterparty: contract.counterparty, actingFor,
      findings: findings.filter((f) => f.status !== 'error').map((f) => ({
        ruleTitle: f.ruleTitle, severity: f.severity, label: f.label, clauseText: f.clauseText, explanation: f.explanation, citations: f.citations,
      })),
    });
    summary = s.markdown;
    meta = { riskLevel: s.riskLevel, summaryCitations: s.citations, summaryActingFor: actingFor?.name ?? null };
  } catch (e) {
    meta = { summaryError: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
  }
  const status: ContractStatus = version.versionNumber > 1 ? 'negotiating' : 'reviewed';
  await db.update(contracts).set({
    status, summary, error: null, updatedAt: new Date(),
    metadata: { ...(contract.metadata ?? {}), ...meta, reviewedAt: new Date().toISOString(), reviewedVersion: version.versionNumber },
  }).where(eq(contracts.id, contractId));
  await emitDomainEvent(contract.workspaceId, 'contract.review_completed', { type: 'contract', id: contractId }, {
    title: contract.title, status, version: version.versionNumber, findings: findings.length,
    riskLevel: (meta.riskLevel as string | undefined) ?? null, summaryFailed: 'summaryError' in meta,
  });
  await opts.emit?.({ type: 'contract.summary', contractId });
  await opts.emit?.({ type: 'contract.status', contractId, status, error: null });
  return true;
}

/** Re-extracts the contract's obligations (keeps reviewer status for obligations that are unchanged). */
export async function runContractObligations(contractId: string, opts: { emit?: Emit; signal?: AbortSignal } = {}): Promise<number> {
  const db = getDb();
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, contractId));
  if (!contract) throw new Error('Contract not found');
  const version = await latestContractVersion(contractId);
  const fileId = version?.fileId ?? contract.fileId;
  await waitForContractFile(fileId);
  const [file] = await db.select({ name: files.name }).from(files).where(eq(files.id, fileId));
  const text = (await getFileText(fileId).catch(() => null))?.text ?? '';
  const settings = await loadSettings(contract.workspaceId);
  const parties = [contract.counterparty, ...detectParties(text)].filter(Boolean);
  const list = await extractContractObligations({
    workspaceId: contract.workspaceId, userId: contract.ownerId, allowed: settings.allowedModelTiers, signal: opts.signal,
    fileId, fileName: file?.name ?? contract.title, parties: [...new Set(parties)],
  });
  const previous = await db.select().from(obligations).where(eq(obligations.contractId, contractId));
  const keyOf = (party: string, d: string) => `${party.toLowerCase()}|${d.replace(/\s?\[\[c:\d+\]\]/g, '').toLowerCase().slice(0, 160)}`;
  const prevStatus = new Map(previous.map((o) => [keyOf(o.party, o.description), o.status]));
  await db.transaction(async (tx) => {
    await tx.delete(obligations).where(eq(obligations.contractId, contractId));
    if (list.length) {
      await tx.insert(obligations).values(list.map((o) => ({
        workspaceId: contract.workspaceId, contractId, party: o.party, description: o.description, category: o.category,
        dueDate: o.dueDate, timing: o.timing, citations: o.citations, status: prevStatus.get(keyOf(o.party, o.description)) ?? 'open',
        metadata: { versionNumber: version?.versionNumber ?? 1 },
      })));
    }
  });
  await db.update(contracts).set({
    metadata: { ...(contract.metadata ?? {}), obligationsExtractedAt: new Date().toISOString() }, updatedAt: new Date(),
  }).where(eq(contracts.id, contractId));
  await opts.emit?.({ type: 'contract.obligations', contractId, count: list.length });
  return list.length;
}

/** Labels of a rule's findings across versions, keyed by rule id (or title when the rule was deleted). */
export function contractRuleKey(f: { ruleId: string | null; ruleTitle: string }): string {
  return f.ruleId ?? `title:${f.ruleTitle.toLowerCase()}`;
}

