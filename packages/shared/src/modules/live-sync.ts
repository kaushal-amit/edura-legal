// Phase 5 — Live sync: DMS push watches (Drive changes.watch channels, Graph subscriptions) and live DMS search for
// Assist. Owned by agent L (docs/06-phase5-contracts.md).
import { z } from 'zod';
import type { FileDTO } from '../dto.js';
import type { DmsProviderName } from './dms.js';

export const DMS_WATCH_STATUSES = ['active', 'expired', 'stopped', 'error'] as const;
export type DmsWatchStatus = (typeof DMS_WATCH_STATUSES)[number];

/** Drive channels last at most a week; Graph driveItem subscriptions at most 42,300 minutes. */
export const DMS_DRIVE_WATCH_MAX_MS = 7 * 24 * 3600_000;
export const DMS_GRAPH_WATCH_MAX_MINUTES = 42_300;

/** Push state of one sync. Push is optional: scheduled syncs keep running as the fallback. */
export interface DmsWatchDTO {
  id: string;
  syncId: string;
  provider: DmsProviderName;
  status: DmsWatchStatus;
  expiresAt: string;
  lastNotificationAt: string | null;
  notifications: number;
  /** Last lifecycle event from Graph (reauthorizationRequired, subscriptionRemoved, missed). */
  lastLifecycleEvent: string | null;
  error: string | null;
  createdAt: string;
}

export interface DmsLiveStatusDTO {
  /** True when the server can receive provider webhooks (a public HTTPS API URL, or DMS_PUSH=on). */
  pushEnabled: boolean;
  /** Why push is off, for the settings page. */
  reason: string | null;
  /** Webhook URLs to allow-list at the provider (Drive needs the domain verified in Google Search Console). */
  notifyUrls: Record<DmsProviderName, string>;
  watches: DmsWatchDTO[];
}

// ───────────── live search (Assist "Search DMS") ─────────────

export const DmsSearchQuerySchema = z.object({
  q: z.string().trim().min(1, 'Type something to search for').max(200),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export type DmsSearchQuery = z.infer<typeof DmsSearchQuerySchema>;

export interface DmsSearchResultDTO {
  /** Opaque reference passed back to the import endpoint (Drive file id, or `<driveId>|<itemId>` for Graph). */
  id: string;
  name: string;
  mimeType: string;
  webUrl: string | null;
  modifiedAt: string | null;
  size: number | null;
  /** Folder path or site name when the provider reports it. */
  location: string | null;
  /** False for files Edura cannot ingest (unsupported type, too large). */
  importable: boolean;
  reason: string | null;
}

export const DMS_IMPORT_MAX_FILES = 10;

export const DmsImportSchema = z.object({
  connectionId: z.string().uuid(),
  threadId: z.string().uuid(),
  ids: z.array(z.string().trim().min(1).max(600)).min(1).max(DMS_IMPORT_MAX_FILES),
});
export type DmsImportInput = z.infer<typeof DmsImportSchema>;

export interface DmsImportResultDTO {
  /** The imported Vault files (attached to the thread; ingestion is queued). */
  files: FileDTO[];
  skipped: Array<{ id: string; name: string; reason: string }>;
}

/** Shape of `files.metadata.dmsImport` on files imported through live search. */
export interface DmsImportFileMetadata {
  provider: DmsProviderName;
  connectionId: string;
  remoteId: string;
  webUrl: string | null;
  importedAt: string;
}
