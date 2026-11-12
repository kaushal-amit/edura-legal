// Phase 7 — F: file outputs (.xlsx / .pptx / .pdf), spreadsheet cell citations, Outlook inbox triage, memory confirmation. Owned by agent F.
import { z } from 'zod';
import { DocxFormattingPatchSchema } from './office-p8.js'; // Phase 8 — F

// ───────────────────────── Generated files ─────────────────────────

export const EXPORT_FORMATS = ['xlsx', 'pptx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_MIME: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
};

export const EXPORT_LABELS: Record<ExportFormat, string> = { xlsx: 'Excel (.xlsx)', pptx: 'PowerPoint (.pptx)', pdf: 'PDF (.pdf)' };

export const EXPORT_MAX_ROWS = 5000;
export const EXPORT_MAX_COLS = 60;

/** A plain table: the shape every generator accepts for spreadsheets. */
export const ExportTableSchema = z.object({
  title: z.string().trim().max(200).default('Table'),
  columns: z.array(z.string().max(300)).min(1).max(EXPORT_MAX_COLS),
  rows: z.array(z.array(z.string().max(32_000).nullable())).max(EXPORT_MAX_ROWS),
});
export type ExportTable = z.infer<typeof ExportTableSchema>;

export const ExportSourceSchema = z.discriminatedUnion('kind', [
  /** An Assist message: its answer or its draft. */
  z.object({ kind: z.literal('message'), threadId: z.string().uuid(), messageId: z.string().uuid(), part: z.enum(['answer', 'draft']).default('answer') }),
  /** A review grid (one row per file, one column per question). */
  z.object({ kind: z.literal('grid'), gridId: z.string().uuid() }),
  /** A finished custom or built-in agent run's output. */
  z.object({ kind: z.literal('agent_run'), runId: z.string().uuid() }),
  /** Text the client already holds (a draft in the editor, a table block). */
  z.object({ kind: z.literal('content'), title: z.string().trim().max(200).default('Export'), markdown: z.string().max(400_000).default(''), table: ExportTableSchema.nullish() }),
]);
export type ExportSource = z.infer<typeof ExportSourceSchema>;

/** Phase 8 — F: formats the export endpoint accepts (Word included; EXPORT_FORMATS stays the generated-file menu). */
export const DOCUMENT_EXPORT_FORMATS = ['docx', ...EXPORT_FORMATS] as const;
export type DocumentExportFormat = (typeof DOCUMENT_EXPORT_FORMATS)[number];
export const DOCX_EXPORT_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const ExportGenerateSchema = z.object({
  format: z.enum(DOCUMENT_EXPORT_FORMATS),
  /** Phase 8 — F (.docx only): overrides of the saved formatting, and a Word template (null: none; omitted: the saved default). */
  formatting: DocxFormattingPatchSchema.optional(),
  templateId: z.string().uuid().nullish(),
  source: ExportSourceSchema,
  /** Include citations as notes / footnotes / a sources sheet. */
  includeCitations: z.boolean().default(true),
  /** `download` streams the file; `vault` stores it in a project and returns the file. */
  deliver: z.enum(['download', 'vault']).default('download'),
  projectId: z.string().uuid().nullish(),
}).refine((b) => b.deliver !== 'vault' || !!b.projectId, { message: 'Choose a Vault project to save to', path: ['projectId'] });
export type ExportGenerateInput = z.infer<typeof ExportGenerateSchema>;

// ───────────────────────── Spreadsheet cell citations ─────────────────────────

/** Matches `Sheet1!B12`, `'Q3 Totals'!C5` or a range `Sheet1!A2:D2` inside parsed spreadsheet text. */
export const CELL_REF_RE = /('(?:[^']|'')+'|[A-Za-z0-9_.]+)!([A-Z]{1,3}[0-9]{1,7}(?::[A-Z]{1,3}[0-9]{1,7})?)/;

/** The first `sheet!cell` reference in a citation quote, or null when the quote is not from a spreadsheet. */
export function cellRefFromQuote(quote: string | null | undefined): { sheet: string; cell: string; ref: string } | null {
  if (!quote) return null;
  const m = CELL_REF_RE.exec(quote);
  if (!m) return null;
  const sheet = m[1]!.startsWith("'") ? m[1]!.slice(1, -1).replace(/''/g, "'") : m[1]!;
  return { sheet, cell: m[2]!, ref: `${m[1]}!${m[2]}` };
}

/** Where a citation points: "contract.xlsx, Sheet1!B12" for spreadsheets, "contract.pdf, p. 3" for paged files. */
export function citationLocation(c: { target: { kind: string; fileName?: string; page?: number | null; title?: string }; quote?: string | null }): string {
  const t = c.target;
  if (t.kind !== 'file') return t.title ?? '';
  const cell = /\.(xlsx|xls|xlsm|csv)$/i.test(t.fileName ?? '') ? cellRefFromQuote(c.quote) : null;
  if (cell) return `${t.fileName}, ${cell.ref}`;
  return (t.fileName ?? '') + (t.page ? `, p. ${t.page}` : '');
}

// ───────────────────────── Memory ─────────────────────────

export const MEMORY_CATEGORIES = ['drafting', 'style', 'jurisdiction', 'output', 'other'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export interface MemorySuggestionDTO {
  id: string;
  messageId: string | null;
  threadId: string | null;
  category: MemoryCategory;
  content: string;
  reason: string;
  status: 'pending' | 'accepted' | 'dismissed';
  createdAt: string;
}

/** A memory that shaped an answer. `memoryId` is null once the memory has been deleted. */
export interface MemoryCitationDTO { memoryId: string | null; category: string; content: string }

export interface MessageMemoryDTO {
  messageId: string;
  applied: MemoryCitationDTO[];
  suggestion: MemorySuggestionDTO | null;
}

export const MemorySuggestionAcceptSchema = z.object({
  /** The user may edit the wording before accepting. */
  content: z.string().trim().min(1).max(2000).optional(),
  category: z.enum(MEMORY_CATEGORIES).optional(),
});
export type MemorySuggestionAcceptInput = z.infer<typeof MemorySuggestionAcceptSchema>;

export const AnalyzeTurnSchema = z.object({
  threadId: z.string().uuid(),
  messageId: z.string().uuid(),
});
export type AnalyzeTurnInput = z.infer<typeof AnalyzeTurnSchema>;

/** `enabled` null = no rule for this group (the workspace setting applies). */
export interface MemoryGroupPolicyDTO { groupId: string; groupName: string; enabled: boolean | null }
export interface MemoryPolicyDTO {
  /** The workspace-level switch (Settings → Memory). */
  workspaceEnabled: boolean;
  /** Every group in the workspace (admins only; empty for everyone else). */
  groups: MemoryGroupPolicyDTO[];
  /** Whether memory is on for the caller after applying group rules. */
  effectiveForMe: boolean;
}
export const MemoryPolicyUpdateSchema = z.object({
  /** `null` removes the group's rule (the workspace setting applies again). */
  groups: z.array(z.object({ groupId: z.string().uuid(), enabled: z.boolean().nullable() })).max(200),
});
export type MemoryPolicyUpdateInput = z.infer<typeof MemoryPolicyUpdateSchema>;

// ───────────────────────── Outlook inbox triage ─────────────────────────

export const TRIAGE_MAX_THREADS = 30;

export const TriageRunSchema = z.object({
  connectionId: z.string().uuid(),
  /** Free-text mailbox search (provider syntax), e.g. "is:unread". */
  q: z.string().trim().max(300).optional(),
  limit: z.number().int().min(1).max(TRIAGE_MAX_THREADS).default(15),
});
export type TriageRunInput = z.infer<typeof TriageRunSchema>;

export interface TriageItemDTO {
  id: string;
  runId: string;
  connectionId: string;
  threadId: string;
  subject: string;
  from: string;
  snippet: string;
  suggestion: { kind: 'matter' | 'project' | 'none'; id: string | null; name: string | null };
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  status: 'suggested' | 'applied' | 'dismissed';
  filingId: string | null;
}
export interface TriageResultDTO { runId: string; items: TriageItemDTO[]; scanned: number }

export const TriageApplySchema = z.object({
  /** Override the suggestion: file to this project or matter instead. */
  projectId: z.string().uuid().nullish(),
  matterId: z.string().uuid().nullish(),
  includeAttachments: z.boolean().default(true),
});
export type TriageApplyInput = z.infer<typeof TriageApplySchema>;
