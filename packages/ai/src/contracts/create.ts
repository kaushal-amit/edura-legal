/**
 * The one place a contract and its version 1 are created from an already stored file. Used by the API
 * (ContractsService.createFromUpload: multipart upload, Word add-in) and by the intake worker (a contract
 * review route), so both write the same rows. Access checks and audit stay with the caller.
 */
import { contracts, contractVersions, getDb } from '@edura/db';
import type { ContractStatus } from '@edura/shared';

export interface CreateContractFromFileInput {
  workspaceId: string;
  ownerId: string;
  /** A stored, workspace-scoped file (the caller has checked the caller may use it). */
  fileId: string;
  projectId?: string | null;
  matterId?: string | null;
  playbookId?: string | null;
  title: string;
  counterparty?: string;
  contractType?: string;
  status?: ContractStatus;
  /** Merged into contracts.metadata (e.g. suggestedPlaybookId, detectedBy, source, intakeRequestId). */
  metadata?: Record<string, unknown>;
  /** Note on version 1 (e.g. "Sent from the Word add-in"). */
  versionNote?: string;
  createdBy: string;
}

export type ContractRecord = typeof contracts.$inferSelect;

/** Inserts the contract and its version 1 in one transaction. Does not start a review. */
export async function createContractFromFile(input: CreateContractFromFileInput): Promise<ContractRecord> {
  return getDb().transaction(async (tx) => {
    const [c] = await tx.insert(contracts).values({
      workspaceId: input.workspaceId,
      ownerId: input.ownerId,
      fileId: input.fileId,
      projectId: input.projectId ?? null,
      matterId: input.matterId ?? null,
      playbookId: input.playbookId ?? null,
      title: input.title.slice(0, 300),
      counterparty: input.counterparty ?? '',
      contractType: input.contractType ?? '',
      status: input.status ?? 'intake',
      metadata: input.metadata ?? {},
    }).returning();
    await tx.insert(contractVersions).values({
      contractId: c!.id, fileId: input.fileId, versionNumber: 1, note: input.versionNote ?? 'Initial upload', createdBy: input.createdBy,
    });
    return c!;
  });
}
