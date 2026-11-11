// Phase 3 — Mobile scan: zod schemas and DTOs. Owned by the Mobile scan agent (see docs/04-phase3-contracts.md).
import { z } from 'zod';
import type { FileDTO } from '../dto.js';

/** Pages per scan (one page per photo). */
export const SCAN_MAX_PAGES = 20;
/** Bytes per page image after the client has downsized it (the browser sends about 2000px JPEG). */
export const SCAN_MAX_PAGE_BYTES = 10 * 1024 * 1024;
/** Image types the server accepts (the page builder embeds JPEG and PNG). */
export const SCAN_IMAGE_TYPES = ['image/jpeg', 'image/png'] as const;
export type ScanImageType = (typeof SCAN_IMAGE_TYPES)[number];

const optionalUuid = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined),
  z.string().uuid().optional(),
);

/** Multipart fields of POST /api/scans (the pages themselves travel in the `pages` field). */
export const ScanCreateSchema = z.object({
  title: z.string().trim().min(1, 'A title is required').max(200),
  projectId: optionalUuid,
  threadId: optionalUuid,
}).refine((b) => Boolean(b.projectId) !== Boolean(b.threadId), {
  message: 'Choose one destination: a Vault project or an Assist thread',
});
export type ScanCreateInput = z.infer<typeof ScanCreateSchema>;

/** POST /api/scans returns the stored PDF as a regular file (ingest runs in the background). */
export type ScanResultDTO = FileDTO;
