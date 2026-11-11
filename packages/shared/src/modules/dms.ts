// Phase 4 — DMS sync (Google Drive, SharePoint/OneDrive): zod schemas and DTOs. Owned by agent X (docs/05-phase4-contracts.md).
import { z } from 'zod';

export const DMS_PROVIDERS = ['google_drive', 'sharepoint'] as const;
export type DmsProviderName = (typeof DMS_PROVIDERS)[number];

export const DMS_SCHEDULES = ['hourly', 'daily', 'manual'] as const;
export type DmsSchedule = (typeof DMS_SCHEDULES)[number];

export const DMS_CONNECTION_STATUSES = ['active', 'expired', 'revoked', 'error'] as const;
export type DmsConnectionStatus = (typeof DMS_CONNECTION_STATUSES)[number];

export const DMS_SYNC_STATUSES = ['idle', 'syncing', 'error'] as const;
export type DmsSyncStatus = (typeof DMS_SYNC_STATUSES)[number];

export const DMS_PROVIDER_LABELS: Record<DmsProviderName, string> = {
  google_drive: 'Google Drive',
  sharepoint: 'SharePoint / OneDrive',
};

export interface DmsProviderDTO {
  provider: DmsProviderName;
  label: string;
  /** False when the OAuth client id/secret are not set on the server. */
  configured: boolean;
  scopes: string[];
}

export interface DmsConnectionDTO {
  id: string;
  provider: DmsProviderName;
  accountEmail: string;
  status: DmsConnectionStatus;
  error: string | null;
  owner: { id: string; name: string };
  mine: boolean;
  syncCount: number;
  createdAt: string;
}

export interface DmsFolderDTO {
  id: string;
  name: string;
  /** Path from the account root, e.g. "/Clients/Acme". */
  path: string;
  webUrl: string | null;
}

export const DmsFolderQuerySchema = z.object({
  /** Parent folder id; omitted for the root ("My Drive" / the user's OneDrive root). */
  parentId: z.string().trim().min(1).max(512).optional(),
  parentPath: z.string().max(2000).optional(),
});

export const CreateDmsSyncSchema = z.object({
  connectionId: z.string().uuid(),
  projectId: z.string().uuid(),
  remoteFolderId: z.string().trim().min(1).max(512),
  remotePath: z.string().trim().max(2000).default(''),
  schedule: z.enum(DMS_SCHEDULES).default('daily'),
});
export type CreateDmsSyncInput = z.infer<typeof CreateDmsSyncSchema>;

export const UpdateDmsSyncSchema = z.object({
  schedule: z.enum(DMS_SCHEDULES).optional(),
});

export const DeleteDmsSyncSchema = z.object({
  /** Also delete the Vault files this sync created. Default false (files stay in the project). */
  removeFiles: z.coerce.boolean().default(false),
});

export interface DmsSyncDTO {
  id: string;
  connectionId: string;
  provider: DmsProviderName;
  accountEmail: string;
  project: { id: string; name: string };
  remoteFolderId: string;
  remotePath: string;
  schedule: DmsSchedule;
  status: DmsSyncStatus;
  lastSyncAt: string | null;
  error: string | null;
  itemCount: number;
  /** Result of the last run: files added, updated, removed and skipped. */
  lastRun: { added: number; updated: number; removed: number; skipped: number; at: string } | null;
  mine: boolean;
  createdAt: string;
}

export interface DmsItemDTO {
  remoteId: string;
  remotePath: string;
  webUrl: string;
  fileId: string | null;
  removedAt: string | null;
  updatedAt: string;
}

/** Shape of `files.metadata.dms` on synced Vault files. */
export interface DmsFileMetadata {
  provider: DmsProviderName;
  syncId: string;
  remoteId: string;
  remotePath: string;
  webUrl: string;
}
