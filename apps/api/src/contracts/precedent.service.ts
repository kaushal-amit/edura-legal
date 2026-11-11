import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  and, contractFindings, contractVersions, contracts, eq, getDb, inArray, obligations, playbookRecommendations, playbookRules, playbooks,
  precedentPositions, desc,
} from '@edura/db';
import {
  AI_ASSESSED_NOTE, type BenchmarkDTO, type ContractBenchmarksDTO, type ContractFindingLabel, type PlaybookRecommendationDTO,
  type PortfolioDTO, type RecommendationEvidenceExample, type RecommendationKind, type RecommendationStatus,
} from '@edura/shared';
import type { PortfolioContract } from '@edura/ai';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import type { AuthContext } from '../common/types.js';
import { ContractsService, type ContractRow } from './contracts.service.js';

type PositionRow = typeof precedentPositions.$inferSelect;

const MAX_POSITIONS = 20_000;
const MAX_CONTRACTS = 5_000;

/** Precedent bank reads: positions the caller can see, benchmarks, recommendations and the portfolio. */
@Injectable()
export class PrecedentService {
  constructor(private readonly svc: ContractsService, private readonly audit: AuditService) {}

  /** Executed-deal positions in the workspace whose contract the caller can access (walls and shares applied). */
  async visiblePositions(auth: AuthContext): Promise<{ positions: PositionRow[]; contracts: Map<string, ContractRow> }> {
    const db = getDb();
    const rows = await db.select().from(precedentPositions)
      .where(eq(precedentPositions.workspaceId, auth.workspace.id))
      .orderBy(desc(precedentPositions.executedAt)).limit(MAX_POSITIONS);
    if (!rows.length) return { positions: [], contracts: new Map() };
    const cs = await db.select().from(contracts).where(inArray(contracts.id, [...new Set(rows.map((r) => r.contractId))]));
    const visible = new Map((await this.svc.visibleContracts(auth, cs)).map((v) => [v.contract.id, v.contract]));
    return {
      positions: rows.filter((r) => visible.has(r.contractId)),
      contracts: visible,
    };
  }

  /** Benchmarks for every reviewed finding of a contract's current version. */
  async benchmarks(auth: AuthContext, contractId: string): Promise<ContractBenchmarksDTO> {
    assertUuid(contractId, 'Contract');
    const { contract } = await this.svc.contract(auth, contractId, 'view');
    const [version] = await getDb().select().from(contractVersions).where(eq(contractVersions.contractId, contract.id))
      .orderBy(desc(contractVersions.versionNumber)).limit(1);
    const findings = version ? await getDb().select().from(contractFindings).where(and(
      eq(contractFindings.contractId, contract.id), eq(contractFindings.versionId, version.id),
    )) : [];
    const { positions, contracts: visible } = await this.visiblePositions(auth);
    const rows = positions.map((p) => this.positionRow(p, visible));
    const now = new Date();
    const benchmarks: BenchmarkDTO[] = findings
      .filter((f) => f.status !== 'pending' && f.status !== 'running')
      .map((f) => {
        const topic = ai().topicForRuleTitle(f.ruleTitle);
        return ai().benchmarkFinding({
          finding: { id: f.id, ruleTitle: f.ruleTitle, label: (f.label ?? null) as ContractFindingLabel | null, clauseText: f.clauseText },
          topic,
          contractId: contract.id,
          positions: topic ? rows.filter((r) => r.topic === topic) : [],
          now,
        });
      })
      .sort((a, b) => a.ruleTitle.localeCompare(b.ruleTitle));
    return { contractId: contract.id, benchmarks, note: AI_ASSESSED_NOTE };
  }

  private positionRow(p: PositionRow, visible: Map<string, ContractRow>) {
    const m = (p.metadata ?? {}) as Record<string, unknown>;
    const c = visible.get(p.contractId);
    return {
      id: p.id,
      contractId: p.contractId,
      contractTitle: c?.title ?? String(m.contractTitle ?? ''),
      counterparty: p.counterparty,
      topic: p.topic,
      valueKey: typeof m.valueKey === 'string' ? m.valueKey : null,
      valueLabel: typeof m.valueLabel === 'string' ? m.valueLabel : null,
      label: (m.label ?? null) as ContractFindingLabel | null,
      executedAt: p.executedAt ?? new Date(0),
      clauseText: p.clauseText,
      citations: p.citations ?? [],
    };
  }

  // ── Recommendations ──

  async recommendations(auth: AuthContext, filter: { playbookId?: string; status?: string }): Promise<PlaybookRecommendationDTO[]> {
    if (filter.playbookId) assertUuid(filter.playbookId, 'Playbook');
    const conds = [eq(playbookRecommendations.workspaceId, auth.workspace.id)];
    if (filter.playbookId) conds.push(eq(playbookRecommendations.playbookId, filter.playbookId));
    if (filter.status) conds.push(eq(playbookRecommendations.status, filter.status as RecommendationStatus));
    const rows = await getDb().select().from(playbookRecommendations).where(and(...conds)).orderBy(desc(playbookRecommendations.createdAt)).limit(200);
    if (!rows.length) return [];
    const pbs = await getDb().select().from(playbooks).where(inArray(playbooks.id, [...new Set(rows.map((r) => r.playbookId))]));
    const pbById = new Map(pbs.map((p) => [p.id, p]));
    const ruleIds = [...new Set(rows.map((r) => r.ruleId).filter((x): x is string => !!x))];
    const rules = ruleIds.length ? await getDb().select().from(playbookRules).where(inArray(playbookRules.id, ruleIds)) : [];
    const ruleById = new Map(rules.map((r) => [r.id, r]));
    // Examples are shown only for deals the caller can access.
    const exampleIds = [...new Set(rows.flatMap((r) => ((r.metadata?.examples as Array<{ contractId?: string }>) ?? []).map((e) => e.contractId).filter((x): x is string => !!x)))];
    const exampleContracts = exampleIds.length ? await getDb().select().from(contracts).where(inArray(contracts.id, exampleIds)) : [];
    const visibleExamples = new Set((await this.svc.visibleContracts(auth, exampleContracts)).map((v) => v.contract.id));

    const out: PlaybookRecommendationDTO[] = [];
    for (const r of rows) {
      const pb = pbById.get(r.playbookId);
      // Proposals are for the people who can change the playbook; their counts cover the whole workspace.
      if (!pb || !this.svc.canEditPlaybook(auth, pb)) continue;
      const m = (r.metadata ?? {}) as Record<string, unknown>;
      const rule = r.ruleId ? ruleById.get(r.ruleId) : undefined;
      const examples = ((m.examples as RecommendationEvidenceExample[] | undefined) ?? [])
        .filter((e) => visibleExamples.has(e.contractId))
        .slice(0, 5)
        .map((e) => ({ contractId: e.contractId, contractTitle: e.contractTitle, executedAt: e.executedAt, valueLabel: e.valueLabel }));
      out.push({
        id: r.id, playbookId: r.playbookId, playbookName: pb.name, ruleId: r.ruleId,
        ruleTitle: rule?.title ?? String(m.ruleTitle ?? r.title),
        currentStandard: rule?.standardPosition ?? String(m.currentStandard ?? ''),
        kind: r.kind as RecommendationKind, title: r.title, rationale: r.rationale, proposal: r.proposal,
        evidence: { count: Number(m.count ?? r.evidence.length), examples },
        status: r.status, decidedBy: r.decidedBy, decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(), canDecide: this.svc.canEditPlaybook(auth, pb), note: AI_ASSESSED_NOTE,
      });
    }
    return out;
  }

  /** Accept (updates the rule) or dismiss a proposal. Only playbook editors decide; nothing is applied on its own. */
  async decide(auth: AuthContext, id: string, decision: 'accept' | 'dismiss'): Promise<PlaybookRecommendationDTO> {
    assertUuid(id, 'Recommendation');
    const db = getDb();
    const [r] = await db.select().from(playbookRecommendations)
      .where(and(eq(playbookRecommendations.id, id), eq(playbookRecommendations.workspaceId, auth.workspace.id))).limit(1);
    if (!r) throw new NotFoundException('Recommendation not found');
    const pb = await this.svc.playbook(auth, r.playbookId, 'edit');
    if (r.status !== 'open') throw new ConflictException('This recommendation has already been decided');
    if (decision === 'accept') {
      const proposal = r.proposal.trim();
      if (r.ruleId) {
        const [rule] = await db.select().from(playbookRules).where(eq(playbookRules.id, r.ruleId)).limit(1);
        if (rule) {
          if (r.kind === 'add_fallback') {
            const fallbacks = rule.fallbackPositions ?? [];
            if (proposal && !fallbacks.includes(proposal) && fallbacks.length < 10) {
              await db.update(playbookRules).set({ fallbackPositions: [...fallbacks, proposal] }).where(eq(playbookRules.id, rule.id));
            }
          } else if (proposal) {
            await db.update(playbookRules).set({ standardPosition: proposal }).where(eq(playbookRules.id, rule.id));
          }
        }
      }
      await db.update(playbooks).set({ updatedAt: new Date() }).where(eq(playbooks.id, pb.id));
    }
    const [saved] = await db.update(playbookRecommendations).set({
      status: decision === 'accept' ? 'accepted' : 'dismissed', decidedBy: auth.user.id, decidedAt: new Date(),
    }).where(eq(playbookRecommendations.id, id)).returning();
    await this.audit.log(auth, 'precedent.decide', { type: 'playbook_recommendation', id }, {
      decision, kind: r.kind, playbookId: pb.id, ruleId: r.ruleId,
    });
    const list = await this.recommendations(auth, { playbookId: pb.id });
    const dto = list.find((x) => x.id === id);
    if (!dto) throw new NotFoundException('Recommendation not found');
    return dto;
  }

  // ── Portfolio ──

  async portfolio(auth: AuthContext): Promise<PortfolioDTO> {
    const db = getDb();
    const rows = await db.select().from(contracts).where(eq(contracts.workspaceId, auth.workspace.id)).limit(MAX_CONTRACTS);
    const visible = await this.svc.visibleContracts(auth, rows);
    const ids = visible.map((v) => v.contract.id);
    const now = new Date();
    if (!ids.length) {
      return ai().buildPortfolio({ contracts: [], obligations: [], positions: [] }, now);
    }
    const [versions, findings, obs, positions] = await Promise.all([
      db.select().from(contractVersions).where(inArray(contractVersions.contractId, ids)),
      db.select().from(contractFindings).where(inArray(contractFindings.contractId, ids)),
      db.select().from(obligations).where(inArray(obligations.contractId, ids)),
      db.select().from(precedentPositions).where(inArray(precedentPositions.contractId, ids)).limit(MAX_POSITIONS),
    ]);
    const titleById = new Map(visible.map((v) => [v.contract.id, v.contract.title]));
    const byContract = new Map<string, PortfolioContract>();
    for (const v of visible) byContract.set(v.contract.id, this.portfolioContract(v.contract));
    for (const v of versions) byContract.get(v.contractId)?.versions.push({ id: v.id, versionNumber: v.versionNumber });
    for (const f of findings) {
      const m = (f.metadata ?? {}) as Record<string, unknown>;
      byContract.get(f.contractId)?.findings.push({
        id: f.id, versionId: f.versionId, ruleId: f.ruleId, ruleTitle: f.ruleTitle,
        severity: m.severity === 'low' || m.severity === 'high' ? m.severity : 'medium',
        label: f.label, status: f.status, edited: typeof m.originalRedline === 'string' || !!f.editedBy,
      });
    }
    return ai().buildPortfolio({
      contracts: [...byContract.values()],
      obligations: obs.filter((o) => o.status === 'open' && o.dueDate).map((o) => ({
        id: o.id, contractId: o.contractId, contractTitle: titleById.get(o.contractId) ?? '', party: o.party, description: o.description,
        category: o.category, dueDate: o.dueDate, status: o.status,
      })),
      positions: positions.map((p) => {
        const m = (p.metadata ?? {}) as Record<string, unknown>;
        return {
          contractId: p.contractId, topic: p.topic, valueKey: typeof m.valueKey === 'string' ? m.valueKey : null,
          numeric: typeof m.numeric === 'number' ? m.numeric : null, executedAt: p.executedAt ?? new Date(0),
        };
      }),
    }, now);
  }

  private portfolioContract(c: ContractRow): PortfolioContract {
    const m = (c.metadata ?? {}) as Record<string, unknown>;
    const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);
    const risk = m.riskLevel;
    return {
      id: c.id, title: c.title, counterparty: c.counterparty, status: c.status,
      riskLevel: risk === 'low' || risk === 'medium' || risk === 'high' ? risk : null,
      createdAt: c.createdAt, updatedAt: c.updatedAt, reviewedAt: date(m.reviewedAt), executedAt: date(m.executedAt),
      versions: [],
      findings: [],
    };
  }

}
