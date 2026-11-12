// Phase 3 — Facts & Chronologies: zod schemas and DTOs. Owned by the Facts & Chronologies agent (see docs/04-phase3-contracts.md).
import { z } from 'zod';
import type { Citation } from '../citations.js';

// ───────────────────────── Enums ─────────────────────────

export const CHRONOLOGY_STATUSES = ['idle', 'extracting', 'analyzing', 'ready', 'failed'] as const;
export type ChronologyStatusValue = (typeof CHRONOLOGY_STATUSES)[number];

export const CHRONOLOGY_DATE_PRECISIONS = ['day', 'month', 'year', 'unknown'] as const;
export type ChronologyDatePrecision = (typeof CHRONOLOGY_DATE_PRECISIONS)[number];

export const CHRONOLOGY_SIGNIFICANCE = ['key', 'relevant', 'background'] as const;
export type ChronologySignificance = (typeof CHRONOLOGY_SIGNIFICANCE)[number];

export const CHRONOLOGY_FACT_STATUSES = ['proposed', 'accepted', 'rejected'] as const;
export type ChronologyFactStatus = (typeof CHRONOLOGY_FACT_STATUSES)[number];

export const CHRONOLOGY_ENTITY_KINDS = ['person', 'organization', 'place', 'document', 'other'] as const;
export type ChronologyEntityKind = (typeof CHRONOLOGY_ENTITY_KINDS)[number];

export const CHRONOLOGY_INCONSISTENCY_KINDS = ['conflict', 'date_mismatch', 'gap', 'challenge'] as const;
export type ChronologyInconsistencyKind = (typeof CHRONOLOGY_INCONSISTENCY_KINDS)[number];

export const CHRONOLOGY_INCONSISTENCY_STATUSES = ['open', 'resolved', 'dismissed'] as const;
export type ChronologyInconsistencyStatus = (typeof CHRONOLOGY_INCONSISTENCY_STATUSES)[number];

export const CHRONOLOGY_SOURCE_STATUSES = ['pending', 'extracting', 'done', 'failed'] as const;
export type ChronologySourceStatus = (typeof CHRONOLOGY_SOURCE_STATUSES)[number];

export const CHRONOLOGY_DRAFT_KINDS = ['chronology_memo', 'witness_outline', 'issue_summary'] as const;
export type ChronologyDraftKind = (typeof CHRONOLOGY_DRAFT_KINDS)[number];

export const CHRONOLOGY_DRAFT_LABELS: Record<ChronologyDraftKind, string> = {
  chronology_memo: 'Chronology memo',
  witness_outline: 'Witness interview outline',
  issue_summary: 'Issue summary',
};

/** 'YYYY-MM-DD', 'YYYY-MM' or 'YYYY'. */
export const CHRONOLOGY_DATE_ISO_RE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;

// ───────────────────────── Requests ─────────────────────────

const uuidList = (max: number) => z.array(z.string().uuid()).max(max);

export const CreateChronologySchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(''),
  perspective: z.string().max(4000).default(''),
  matterId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  fileIds: uuidList(500).optional(),
  /** Start extraction right away when files are added (default true). */
  extract: z.boolean().optional(),
});
export type CreateChronologyInput = z.infer<typeof CreateChronologySchema>;

export const UpdateChronologySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  perspective: z.string().max(4000).optional(),
  matterId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
});

export const AddChronologySourcesSchema = z.object({
  fileIds: uuidList(500).optional(),
  projectId: z.string().uuid().optional(),
  /** Start extraction of the new files at once (default false: call POST :id/extract). */
  extract: z.boolean().optional(),
}).refine((v) => !!v.fileIds?.length || !!v.projectId, { message: 'Give fileIds or a projectId' });

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const ChronologyFactsQuerySchema = z.object({
  status: z.enum(CHRONOLOGY_FACT_STATUSES).optional(),
  significance: z.enum(CHRONOLOGY_SIGNIFICANCE).optional(),
  entityId: z.string().uuid().optional(),
  issueId: z.string().uuid().optional(),
  sourceFileId: z.string().uuid().optional(),
  q: z.string().max(200).optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
});
export type ChronologyFactsQuery = z.infer<typeof ChronologyFactsQuerySchema>;

const dateIso = z.string().regex(CHRONOLOGY_DATE_ISO_RE, 'Use YYYY-MM-DD, YYYY-MM or YYYY').nullable();

export const CreateChronologyFactSchema = z.object({
  description: z.string().trim().min(1).max(4000),
  dateIso: dateIso.optional(),
  dateText: z.string().max(200).optional(),
  significance: z.enum(CHRONOLOGY_SIGNIFICANCE).default('relevant'),
  /** Manual facts are accepted by default. */
  status: z.enum(CHRONOLOGY_FACT_STATUSES).default('accepted'),
  sourceFileId: z.string().uuid().nullable().optional(),
  /** Optional exact passage from the source file; checked against the file text. */
  quote: z.string().max(4000).optional(),
  entityIds: uuidList(50).optional(),
  issueIds: uuidList(50).optional(),
});

export const UpdateChronologyFactSchema = z.object({
  description: z.string().trim().min(1).max(4000).optional(),
  dateIso: dateIso.optional(),
  dateText: z.string().max(200).optional(),
  significance: z.enum(CHRONOLOGY_SIGNIFICANCE).optional(),
  status: z.enum(CHRONOLOGY_FACT_STATUSES).optional(),
  entityIds: uuidList(50).optional(),
  issueIds: uuidList(50).optional(),
});

export const BulkChronologyFactsSchema = z.object({
  factIds: uuidList(2000).min(1),
  status: z.enum(CHRONOLOGY_FACT_STATUSES),
});

export const UpdateChronologyEntitySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(CHRONOLOGY_ENTITY_KINDS).optional(),
  description: z.string().max(2000).optional(),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
});

export const CreateChronologyEntitySchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(CHRONOLOGY_ENTITY_KINDS).default('person'),
  description: z.string().max(2000).default(''),
  aliases: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
});

export const MergeChronologyEntitiesSchema = z.object({
  fromId: z.string().uuid(),
  intoId: z.string().uuid(),
}).refine((v) => v.fromId !== v.intoId, { message: 'Pick two different entities' });

export const CreateChronologyIssueSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(''),
});

export const UpdateChronologyIssueSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
});

export const UpdateChronologyInconsistencySchema = z.object({
  status: z.enum(CHRONOLOGY_INCONSISTENCY_STATUSES),
});

export const CreateChronologyDraftSchema = z.object({
  kind: z.enum(CHRONOLOGY_DRAFT_KINDS),
  entityId: z.string().uuid().optional(),
  issueId: z.string().uuid().optional(),
  instructions: z.string().max(4000).optional(),
});
export type CreateChronologyDraftInput = z.infer<typeof CreateChronologyDraftSchema>;

// ───────────────────────── DTOs ─────────────────────────

export interface ChronologySourceProgress {
  total: number;
  pending: number;
  extracting: number;
  done: number;
  failed: number;
}

export interface ChronologySummaryDTO {
  id: string;
  name: string;
  description: string;
  status: ChronologyStatusValue;
  error: string | null;
  ownerId: string;
  ownerName: string;
  matterId: string | null;
  matterName: string | null;
  projectId: string | null;
  projectName: string | null;
  sourceCount: number;
  factCount: number;
  openInconsistencies: number;
  permission: 'owner' | 'admin' | 'edit' | 'view';
  createdAt: string;
  updatedAt: string;
}

export interface ChronologyDetailDTO extends ChronologySummaryDTO {
  perspective: string;
  factsVersion: number;
  progress: ChronologySourceProgress;
  byStatus: Record<ChronologyFactStatus, number>;
  bySignificance: Record<ChronologySignificance, number>;
  entityCount: number;
  issueCount: number;
  /** Top entities by number of facts. */
  topEntities: { id: string; name: string; kind: ChronologyEntityKind; factCount: number }[];
  draftCount: number;
  lastExtractedAt: string | null;
  lastAnalyzedAt: string | null;
}

export interface ChronologySourceDTO {
  fileId: string;
  name: string;
  ext: string;
  projectId: string | null;
  /** Ingestion state of the file itself (must be 'ready' before extraction). */
  fileStatus: string;
  status: ChronologySourceStatus;
  factCount: number;
  error: string | null;
  processedAt: string | null;
  createdAt: string;
}

export interface ChronologyFactDTO {
  id: string;
  dateStart: string | null;
  datePrecision: ChronologyDatePrecision;
  dateText: string;
  /** Normalised date as 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY' (null when undated). */
  dateIso: string | null;
  description: string;
  significance: ChronologySignificance;
  status: ChronologyFactStatus;
  origin: 'ai' | 'manual';
  sourceFileId: string | null;
  sourceFileName: string | null;
  citations: Citation[];
  entityIds: string[];
  issueIds: string[];
  editedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChronologyEntityDTO {
  id: string;
  name: string;
  kind: ChronologyEntityKind;
  description: string;
  aliases: string[];
  factCount: number;
}

export interface ChronologyIssueDTO {
  id: string;
  name: string;
  description: string;
  origin: 'ai' | 'manual';
  factCount: number;
}

export interface ChronologyInconsistencyDTO {
  id: string;
  kind: ChronologyInconsistencyKind;
  factIds: string[];
  explanation: string;
  status: ChronologyInconsistencyStatus;
  resolvedBy: string | null;
  origin: 'ai' | 'rule';
  createdAt: string;
  updatedAt: string;
}

export interface ChronologyDraftDTO {
  id: string;
  kind: ChronologyDraftKind;
  title: string;
  markdown: string;
  citations: Citation[];
  entityId: string | null;
  issueId: string | null;
  instructions: string;
  factCount: number;
  createdAt: string;
  createdBy: string | null;
  factsVersion: number;
  /** Facts changed after the draft was generated. */
  outdated: boolean;
  /** Phase 8 - H: which accepted fact changed or was rejected (from the matter fact record), when known. */
  outdatedReason?: string | null;
}

/** Events on channel.chronology(id) (GET /chronologies/:id/events). */
export type ChronologyStreamEvent =
  | { type: 'chronology.status'; chronologyId: string; status: ChronologyStatusValue; error?: string | null }
  | { type: 'chronology.progress'; chronologyId: string; fileId: string; status: ChronologySourceStatus; factCount: number; done: number; total: number; error?: string | null }
  | { type: 'chronology.fact'; chronologyId: string; count: number }
  | { type: 'chronology.analysis'; chronologyId: string; entities: number; issues: number; inconsistencies: number };

// ───────────────────────── Pure helpers (web + server) ─────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Human date from a normalised ISO date and its precision ("12 March 2024", "March 2024", "2024", "Undated"). */
export function formatChronologyDate(dateIso: string | null, precision: ChronologyDatePrecision): string {
  if (!dateIso || precision === 'unknown') return 'Undated';
  const [y, m, d] = dateIso.split('-');
  if (precision === 'year' || !m) return y ?? 'Undated';
  const month = MONTHS[Number(m) - 1] ?? m;
  if (precision === 'month' || !d) return `${month} ${y}`;
  return `${Number(d)} ${month} ${y}`;
}

/** Normalised ISO date of a stored dateStart, cut to the precision. */
export function chronologyDateIso(dateStart: string | Date | null, precision: ChronologyDatePrecision): string | null {
  if (!dateStart || precision === 'unknown') return null;
  const iso = (dateStart instanceof Date ? dateStart : new Date(dateStart)).toISOString().slice(0, 10);
  return precision === 'year' ? iso.slice(0, 4) : precision === 'month' ? iso.slice(0, 7) : iso;
}
