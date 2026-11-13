import { z } from 'zod';

// Phase 7 — C (Vault and governance): recycle bin, project controls, retention, client-matter numbers, admin exports.

/** Days the recycle bin keeps an item unless the workspace sets another value. */
export const RECYCLE_DEFAULT_DAYS = 30;

export const RecycleItemKindSchema = z.enum(['project', 'file']);
export type RecycleItemKind = z.infer<typeof RecycleItemKindSchema>;

export interface RecycleItemDTO {
  kind: RecycleItemKind;
  id: string;
  name: string;
  /** For a file: the project it belonged to (null for loose files). */
  projectId: string | null;
  projectName: string | null;
  /** For a project: how many files went with it. */
  fileCount: number;
  sizeBytes: number;
  deletedAt: string;
  deletedBy: string | null;
  /** When the sweep will purge it. */
  purgeAt: string;
  /** The caller may restore or purge it (owner of the project, uploader of the file, or admin). */
  canManage: boolean;
}

export interface ProjectControlsDTO {
  projectId: string;
  restrictViewers: boolean;
  retentionDays: number | null;
  ownerId: string;
  ownerName: string | null;
  isKnowledgeBase: boolean;
  clientMatter: ClientMatterDTO | null;
}

export const UpdateProjectControlsSchema = z.object({
  restrictViewers: z.boolean().optional(),
  /** null clears the project-level retention. */
  retentionDays: z.number().int().min(1).max(36500).nullable().optional(),
});
export type UpdateProjectControlsInput = z.infer<typeof UpdateProjectControlsSchema>;

export const TransferOwnershipSchema = z.object({ email: z.string().trim().email().max(320) });
export const ConvertProjectSchema = z.object({ isKnowledgeBase: z.boolean() });

export interface FolderUploadResultDTO {
  files: number;
  foldersCreated: number;
  skipped: { path: string; reason: string }[];
}

export interface RetentionPreviewDTO {
  /** Items that the next sweep would remove right now. */
  threads: number;
  threadFiles: number;
  projectFiles: number;
  recycleBinItems: number;
  assistRetentionDays: number;
  recycleDays: number;
  projects: { projectId: string; name: string; retentionDays: number; files: number }[];
}

export const RetentionSettingsSchema = z.object({
  /** Assist conversation retention (0 = keep forever). */
  assistRetentionDays: z.number().int().min(0).max(3650),
  recycleDays: z.number().int().min(1).max(365),
});
export type RetentionSettingsInput = z.infer<typeof RetentionSettingsSchema>;

export interface ClientMatterDTO {
  id: string;
  clientNumber: string;
  matterNumber: string;
  clientName: string;
  matterName: string;
  active: boolean;
  policyText: string | null;
}

export const ClientMatterInputSchema = z.object({
  clientNumber: z.string().trim().min(1).max(64),
  matterNumber: z.string().trim().min(1).max(64),
  clientName: z.string().trim().max(200).optional(),
  matterName: z.string().trim().max(200).optional(),
  policyText: z.string().trim().max(20_000).nullable().optional(),
  active: z.boolean().optional(),
});
export type ClientMatterInput = z.infer<typeof ClientMatterInputSchema>;

/** CSV text with a header row: client_number, matter_number, client_name, matter_name, policy (the last three optional). */
export const ClientMatterImportSchema = z.object({ csv: z.string().min(1).max(5_000_000) });
export interface ClientMatterImportResultDTO { created: number; updated: number; skipped: { line: number; reason: string }[] }

export const TagClientMatterSchema = z.object({
  resourceType: z.enum(['thread', 'project', 'grid']),
  resourceId: z.string().uuid(),
  /** null removes the tag. */
  clientMatterId: z.string().uuid().nullable(),
});

export interface GovernanceSettingsDTO {
  requireClientMatter: boolean;
  requireAck: boolean;
  policyText: string;
  policyVersion: number;
}
export const UpdateGovernanceSchema = z.object({
  requireClientMatter: z.boolean().optional(),
  requireAck: z.boolean().optional(),
  policyText: z.string().max(20_000).optional(),
});

/** What a client needs before the first Assist query in a thread. */
export interface ClientMatterGateDTO {
  required: boolean;
  tagged: ClientMatterDTO | null;
  ackRequired: boolean;
  acknowledged: boolean;
  policyText: string | null;
  /** 'ok' when the first query may proceed. */
  state: 'ok' | 'client_matter_required' | 'ack_required';
}

/** Error codes returned (HTTP 409, body.code) by the first-query gate. */
export const CLIENT_MATTER_REQUIRED = 'CLIENT_MATTER_REQUIRED';
export const CLIENT_POLICY_ACK_REQUIRED = 'CLIENT_POLICY_ACK_REQUIRED';

export const AdminExportKindSchema = z.enum(['audit', 'usage', 'queries', 'feedback']); // Phase 13 — V: feedback
export const CreateAdminExportSchema = z.object({
  kind: AdminExportKindSchema,
  /** Report window in days (audit, usage, queries). */
  days: z.number().int().min(1).max(365).default(30),
  /** Audit only: restrict to one action. */
  action: z.string().max(100).optional(),
});
export type CreateAdminExportInput = z.infer<typeof CreateAdminExportSchema>;

export interface AdminExportDTO {
  id: string;
  kind: 'audit' | 'usage' | 'queries' | 'feedback';
  status: 'pending' | 'running' | 'ready' | 'failed' | 'expired';
  days: number;
  rowCount: number | null;
  sizeBytes: number | null;
  error: string | null;
  requestedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string;
}

export interface FileAuditEntryDTO {
  id: string;
  action: string;
  userId: string | null;
  userEmail: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}
