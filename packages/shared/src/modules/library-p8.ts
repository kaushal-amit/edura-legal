// Phase 8 — G (G15): the unified Library — prompts, examples, workflows, custom agents, playbooks and templates, with
// practice-area tags and an "All" view. The template store is shared with agent F (exports use uploaded templates).
import { z } from 'zod';

export const LIBRARY_KINDS = ['prompt', 'example', 'workflow', 'agent', 'playbook', 'template'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];
/** Kinds stored in library_items. */
export const LIBRARY_ITEM_KINDS = ['prompt', 'example'] as const;
export type LibraryItemKind = (typeof LIBRARY_ITEM_KINDS)[number];
/** Kinds owned by other modules whose practice areas are kept in library_resource_tags. */
export const LIBRARY_TAGGABLE_KINDS = ['workflow', 'agent', 'playbook'] as const;
export type LibraryTaggableKind = (typeof LIBRARY_TAGGABLE_KINDS)[number];

/** Suggested practice areas (free text is allowed too). */
export const PRACTICE_AREAS = [
  'Corporate / M&A', 'Commercial contracts', 'Finance', 'Litigation', 'Employment', 'Real estate', 'Intellectual property',
  'Privacy and data', 'Regulatory', 'Tax', 'Competition', 'Restructuring', 'Funds', 'Capital markets', 'Disputes / arbitration',
] as const;

const area = z.string().trim().min(1).max(60);
export const PracticeAreasSchema = z.array(area).max(10);

export const LibraryAllQuerySchema = z.object({
  kind: z.enum(['all', ...LIBRARY_KINDS]).default('all'),
  q: z.string().trim().max(200).optional(),
  practiceArea: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type LibraryAllQuery = z.infer<typeof LibraryAllQuerySchema>;

export interface LibraryEntryDTO {
  kind: LibraryKind;
  id: string;
  title: string;
  description: string;
  practiceAreas: string[];
  tags: string[];
  ownerName: string | null;
  /** Where to open / use it in the app. */
  href: string;
  /** Prompts and examples: the text inserted into Assist. */
  body?: string;
  /** Templates: file format. */
  format?: 'docx' | 'xlsx' | 'pptx';
  shared: boolean;
  useCount: number;
  updatedAt: string;
  /** The caller can change tags / delete. */
  canEdit: boolean;
}
export interface LibraryAllDTO {
  entries: LibraryEntryDTO[];
  counts: Record<LibraryKind, number>;
  practiceAreas: string[];
}

export const UpdateLibraryItemSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().min(1).max(20_000).optional(),
  kind: z.enum(LIBRARY_ITEM_KINDS).optional(),
  practiceAreas: PracticeAreasSchema.optional(),
  published: z.boolean().optional(),
});

export const LibraryTagSchema = z.object({ practiceAreas: PracticeAreasSchema });

// ───────────── templates (shared with F) ─────────────

export const LIBRARY_TEMPLATE_FORMATS = ['docx', 'xlsx', 'pptx'] as const;
export type LibraryTemplateFormat = (typeof LIBRARY_TEMPLATE_FORMATS)[number];
export const LIBRARY_TEMPLATE_MAX_BYTES = 20 * 1024 * 1024;

/** Multipart fields that go with the `file` part of POST /library/templates. */
export const LibraryTemplateFieldsSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).default(''),
  /** JSON array or comma-separated list. */
  practiceAreas: z.string().max(1000).optional(),
  published: z.enum(['true', 'false']).optional(),
});

export interface LibraryTemplateDTO {
  id: string;
  name: string;
  description: string;
  format: LibraryTemplateFormat;
  fileName: string;
  sizeBytes: number;
  practiceAreas: string[];
  published: boolean;
  ownerId: string;
  ownerName: string;
  useCount: number;
  createdAt: string;
  updatedAt: string;
}
