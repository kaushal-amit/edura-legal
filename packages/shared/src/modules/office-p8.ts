// Phase 8 — F: in-place editing of Vault Office files (new versions), export formatting, Word templates. Owned by agent F.
import { z } from 'zod';

// ───────────────────────── Office files edited in place ─────────────────────────

export const OFFICE_EDIT_FORMATS = ['docx', 'xlsx', 'pptx'] as const;
export type OfficeEditFormat = (typeof OFFICE_EDIT_FORMATS)[number];
export const isOfficeEditFormat = (ext: string | null | undefined): ext is OfficeEditFormat =>
  (OFFICE_EDIT_FORMATS as readonly string[]).includes(String(ext ?? '').toLowerCase());

/** At most this many changes are applied in one edit (the model is asked for fewer). */
export const OFFICE_EDIT_MAX_CHANGES = 400;
/** Office files larger than this are not edited in place. */
export const OFFICE_EDIT_MAX_BYTES = 25 * 1024 * 1024;

/**
 * One change to an Office file. `target` addresses a unit of the file:
 *  - docx: `p:<part>:<n>`  (the n-th paragraph of word/document.xml, a header, footer or notes part)
 *  - pptx: `s<slide>:<n>`  (the n-th paragraph of a slide)
 *  - xlsx: `<Sheet>!<A1>`  (a cell; quoted like `'Q3 Totals'!B4` when the sheet name has spaces)
 * `before` is the unit's text when the change was proposed; applying fails when it no longer matches.
 */
export const OfficeChangeSchema = z.object({
  target: z.string().min(1).max(300),
  op: z.enum(['replace', 'delete', 'insert_after']),
  before: z.string().max(40_000).default(''),
  after: z.string().max(40_000).default(''),
  reason: z.string().max(500).default(''),
});
export type OfficeChange = z.infer<typeof OfficeChangeSchema>;

export const OfficeEditRequestSchema = z.object({
  instructions: z.string().trim().min(3).max(8000),
  /** true: apply at once and write the new version (no review step). */
  apply: z.boolean().default(false),
});
export type OfficeEditRequest = z.infer<typeof OfficeEditRequestSchema>;

/** Apply a proposal, optionally only some of its changes (by index). */
export const OfficeEditApplySchema = z.object({ changes: z.array(z.number().int().min(0)).max(OFFICE_EDIT_MAX_CHANGES).optional() });

export type OfficeEditStatus = 'proposed' | 'applied' | 'discarded' | 'failed';

export interface OfficeEditDTO {
  id: string;
  fileId: string;
  fileName: string;
  format: OfficeEditFormat;
  instructions: string;
  status: OfficeEditStatus;
  summary: string;
  changes: OfficeChange[];
  /** The new version created when the edit was applied. */
  resultFileId: string | null;
  error: string | null;
  createdAt: string;
}

export interface FileVersionDTO {
  fileId: string;
  version: number;
  name: string;
  sizeBytes: number;
  status: string;
  operation: 'original' | 'edit' | 'restore';
  summary: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  /** The file this response was asked for. */
  current: boolean;
  /** The newest version of the lineage. */
  latest: boolean;
}

// ───────────────────────── Export formatting ─────────────────────────

export const DOCX_FONTS = ['Calibri', 'Arial', 'Times New Roman', 'Georgia', 'Garamond', 'Cambria', 'Helvetica', 'Book Antiqua', 'Century Gothic', 'Verdana'] as const;
export const DOCX_ALIGNMENTS = ['left', 'justify', 'center', 'right'] as const;
export type DocxAlignment = (typeof DOCX_ALIGNMENTS)[number];

/** Formatting applied to every generated .docx. Sizes in points, margins in centimetres. */
export const DocxFormattingSchema = z.object({
  font: z.string().trim().min(1).max(60).default('Calibri'),
  fontSize: z.number().min(7).max(28).default(11),
  headingFont: z.string().trim().max(60).default(''),
  /** Line spacing multiple (1 = single, 1.15, 1.5, 2 = double). */
  lineSpacing: z.number().min(0.8).max(3).default(1.15),
  /** Space after each paragraph, in points. */
  paragraphSpacing: z.number().min(0).max(48).default(6),
  alignment: z.enum(DOCX_ALIGNMENTS).default('left'),
  margins: z.object({
    top: z.number().min(0.5).max(6).default(2.54),
    bottom: z.number().min(0.5).max(6).default(2.54),
    left: z.number().min(0.5).max(6).default(2.54),
    right: z.number().min(0.5).max(6).default(2.54),
  }).default({}),
  pageSize: z.enum(['a4', 'letter']).default('a4'),
  /** Page numbers in the footer. */
  pageNumbers: z.boolean().default(false),
});
export type DocxFormatting = z.infer<typeof DocxFormattingSchema>;
export const DEFAULT_DOCX_FORMATTING: DocxFormatting = DocxFormattingSchema.parse({});

/** Partial formatting (an export request may override some fields only). */
export const DocxFormattingPatchSchema = z.object({
  font: z.string().trim().min(1).max(60).optional(),
  fontSize: z.number().min(7).max(28).optional(),
  headingFont: z.string().trim().max(60).optional(),
  lineSpacing: z.number().min(0.8).max(3).optional(),
  paragraphSpacing: z.number().min(0).max(48).optional(),
  alignment: z.enum(DOCX_ALIGNMENTS).optional(),
  margins: z.object({
    top: z.number().min(0.5).max(6).optional(), bottom: z.number().min(0.5).max(6).optional(),
    left: z.number().min(0.5).max(6).optional(), right: z.number().min(0.5).max(6).optional(),
  }).optional(),
  pageSize: z.enum(['a4', 'letter']).optional(),
  pageNumbers: z.boolean().optional(),
});
export type DocxFormattingPatch = z.infer<typeof DocxFormattingPatchSchema>;

export function mergeDocxFormatting(base: DocxFormatting, ...patches: (DocxFormattingPatch | null | undefined)[]): DocxFormatting {
  let out: DocxFormatting = { ...base, margins: { ...base.margins } };
  for (const p of patches) {
    if (!p) continue;
    const { margins, ...rest } = p;
    out = { ...out, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)), margins: { ...out.margins, ...Object.fromEntries(Object.entries(margins ?? {}).filter(([, v]) => v !== undefined)) } };
  }
  return DocxFormattingSchema.parse(out);
}

/** Saved defaults: the caller's own, or the workspace's (admins). */
export const ExportSettingsSchema = z.object({
  scope: z.enum(['user', 'workspace']).default('user'),
  formatting: DocxFormattingPatchSchema.default({}),
  /** Default Word template for exports (null: none). */
  templateId: z.string().uuid().nullable().default(null),
});
export type ExportSettingsInput = z.infer<typeof ExportSettingsSchema>;

export interface ExportSettingsDTO {
  /** The caller's effective formatting (workspace defaults, then their own). */
  effective: DocxFormatting;
  effectiveTemplateId: string | null;
  user: { formatting: DocxFormattingPatch; templateId: string | null } | null;
  workspace: { formatting: DocxFormattingPatch; templateId: string | null } | null;
  canEditWorkspace: boolean;
}

// ───────────────────────── Word templates ─────────────────────────

export const EXPORT_TEMPLATE_MAX_BYTES = 10 * 1024 * 1024;

export const UpdateExportTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  shared: z.boolean().optional(),
});

export interface ExportTemplateDTO {
  id: string;
  name: string;
  description: string;
  fileName: string;
  /** Workspace-wide (true) or the uploader's own. */
  shared: boolean;
  ownerId: string;
  ownerName: string | null;
  /** What the template contributes to exports. */
  features: { styles: boolean; headers: number; footers: number; margins: boolean };
  /** Where the template lives: this module's store, or the Library's template store when present. */
  store: 'office' | 'library';
  createdAt: string;
}
