/**
 * Positions of an executed contract: one row in precedent_positions per reviewed clause of its current
 * version, with the comparable value read from the signed text and the label the playbook gave it.
 * Idempotent: a re-run replaces the contract's positions. The contract row is locked for the transaction, so two
 * runs for one contract take turns instead of duplicating rows.
 */
import { and, contractFindings, contracts, eq, inArray, precedentPositions, getDb } from '@edura/db';
import type { Citation } from '@edura/shared';
import { latestContractVersion } from '../contracts/review.js';
import { normalizeTerm, positionSummary, ruleSlug, topicForRuleTitle } from './terms.js';

export interface ExtractResult { positions: number; contractId: string }

export async function extractPrecedents(contractId: string): Promise<ExtractResult> {
  return getDb().transaction(async (tx) => {
    const [contract] = await tx.select().from(contracts).where(eq(contracts.id, contractId)).for('update');
    if (!contract) throw new Error('Contract not found');
    const version = await latestContractVersion(contractId);
    const findings = version ? await tx.select().from(contractFindings).where(and(
      eq(contractFindings.contractId, contractId), eq(contractFindings.versionId, version.id),
      inArray(contractFindings.status, ['done', 'accepted', 'rejected']),
    )) : [];
    const meta = (contract.metadata ?? {}) as Record<string, unknown>;
    const executedAt = typeof meta.executedAt === 'string' && !Number.isNaN(Date.parse(meta.executedAt))
      ? new Date(meta.executedAt) : contract.updatedAt;

    const rows = findings.filter((f) => f.clauseText?.trim()).map((f) => {
      const topic = topicForRuleTitle(f.ruleTitle);
      const term = topic ? normalizeTerm(topic, f.clauseText!) : null;
      return {
        workspaceId: contract.workspaceId,
        contractId,
        playbookRuleId: f.ruleId ?? null,
        topic: topic ?? ruleSlug(f.ruleTitle),
        positionSummary: positionSummary(f.ruleTitle, term, f.clauseText!),
        normalized: term?.fields ?? {},
        clauseText: f.clauseText!,
        counterparty: contract.counterparty,
        executedAt,
        sourceFileId: version?.fileId ?? contract.fileId,
        citations: (f.citations ?? []) as Citation[],
        metadata: {
          valueKey: term?.key ?? null,
          valueLabel: term?.label ?? null,
          numeric: term?.numeric ?? null,
          label: f.label,
          ruleTitle: f.ruleTitle,
          contractTitle: contract.title,
          playbookId: contract.playbookId,
          findingId: f.id,
          versionNumber: version?.versionNumber ?? 1,
        },
      };
    });

    await tx.delete(precedentPositions).where(eq(precedentPositions.contractId, contractId));
    if (rows.length) await tx.insert(precedentPositions).values(rows);
    return { positions: rows.length, contractId };
  });
}
