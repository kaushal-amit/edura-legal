// Phase 7 — agent A (Assist upgrades): global search, @-mention sources, saved source filters, writing styles,
// model picker, web-search notice, translate, help guide and the drafts workspace.
import { z } from 'zod';
import { SendMessageSchema } from '../api.js';
import { KNOWLEDGE_SOURCE_IDS, type KnowledgeSourceId, type ModelTier } from '../enums.js';

// ───────────────────────── A1 Global search ─────────────────────────

export const SEARCH_RESULT_TYPES = [
  'thread', 'project', 'file', 'grid', 'workflow', 'agent', 'matter', 'contract', 'document', 'chronology', 'research',
] as const;
export type SearchResultType = (typeof SEARCH_RESULT_TYPES)[number];

export const GlobalSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  /** Optional comma-separated subset of SEARCH_RESULT_TYPES. */
  types: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(6),
});
export type GlobalSearchQuery = z.infer<typeof GlobalSearchQuerySchema>;

export interface SearchResultDTO {
  type: SearchResultType;
  id: string;
  title: string;
  subtitle: string | null;
  /** App route that opens the item. */
  href: string;
  updatedAt: string | null;
}
export interface SearchGroupDTO { type: SearchResultType; items: SearchResultDTO[] }
export interface GlobalSearchDTO { query: string; groups: SearchGroupDTO[] }

// ───────────────────────── A3 Saved knowledge-source filters ─────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/** Filter values a source understands (each source uses the subset that applies to it). */
export const SourceFilterValuesSchema = z.object({
  /** CourtListener court id(s), e.g. "scotus" or "ca9 cand". */
  court: z.string().trim().max(200).optional(),
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  /** EDGAR form types, e.g. ["10-K", "8-K"]. */
  forms: z.array(z.string().trim().min(1).max(20)).max(20).optional(),
  /** Web search: restrict to these domains. */
  domains: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  /** Phase 8 — G: web search ranks results from these domains first. */
  preferredDomains: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  /** Phase 8 — G: web search never returns results from these domains. */
  blockedDomains: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
}).strict();
export type SourceFilterValues = z.infer<typeof SourceFilterValuesSchema>;

/** Which filter fields each knowledge source supports (drives the editor UI). */
export const SOURCE_FILTER_FIELDS: Record<KnowledgeSourceId, (keyof SourceFilterValues)[]> = {
  courtlistener: ['court', 'dateFrom', 'dateTo'],
  edgar: ['forms', 'dateFrom', 'dateTo'],
  web: ['domains', 'dateFrom', 'dateTo', 'preferredDomains', 'blockedDomains'], // Phase 8 — G: domain preferences
  eurlex: ['dateFrom', 'dateTo'],
  ecfr: ['dateFrom', 'dateTo'],
  uk_legislation: ['dateFrom', 'dateTo'],
};

export const CreateSourceFilterSchema = z.object({
  sourceId: z.enum(KNOWLEDGE_SOURCE_IDS),
  name: z.string().trim().min(1).max(120),
  filters: SourceFilterValuesSchema,
  isDefault: z.boolean().default(false),
});
export const UpdateSourceFilterSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  filters: SourceFilterValuesSchema.optional(),
  isDefault: z.boolean().optional(),
});
export interface SourceFilterDTO {
  id: string; sourceId: KnowledgeSourceId; name: string; filters: SourceFilterValues; isDefault: boolean;
  createdAt: string; updatedAt: string;
}

// ───────────────────────── A4 Writing styles ─────────────────────────

export const WRITING_STYLE_SCOPES = ['personal', 'workspace'] as const;
export type WritingStyleScope = (typeof WRITING_STYLE_SCOPES)[number];

export const CreateWritingStyleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(4000),
  exampleText: z.string().max(12_000).optional().nullable(),
  /** Workspace styles are shared with every member (admins only). */
  scope: z.enum(WRITING_STYLE_SCOPES).default('personal'),
});
export const UpdateWritingStyleSchema = CreateWritingStyleSchema.partial();
export interface WritingStyleDTO {
  id: string; name: string; instructions: string; exampleText: string | null; scope: WritingStyleScope;
  ownerId: string; ownerName: string | null; canEdit: boolean; createdAt: string; updatedAt: string;
}

// ───────────────────────── A5 Model picker / A6 web notice (workspace settings) ─────────────────────────

/**
 * Assist settings kept in their own table (not in WorkspaceSettings).
 * `allowedModels` empty = every model of an allowed tier may be picked.
 */
export const AssistSettingsSchema = z.object({
  allowedModels: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  /** Show the one-time "do not include confidential data" notice when web search is selected. */
  webSearchNotice: z.boolean().default(true),
});
export type AssistSettings = z.infer<typeof AssistSettingsSchema>;
export const DEFAULT_ASSIST_SETTINGS: AssistSettings = { allowedModels: [], webSearchNotice: true };

export interface AssistModelDTO { id: string; tier: ModelTier; label: string; allowed: boolean }
export interface AssistConfigDTO {
  settings: AssistSettings;
  models: AssistModelDTO[];
  features: Record<AssistFeatureKey, boolean>;
  /** Whether the collaborative documents API is available (Drafts → "Open as document"). */
  documentsAvailable: boolean;
}

export const ASSIST_FEATURE_KEYS = [
  'global_search', 'mentions', 'source_filters', 'writing_styles', 'model_picker', 'web_search',
  'translate', 'help', 'drafts', 'documents',
] as const;
export type AssistFeatureKey = (typeof ASSIST_FEATURE_KEYS)[number];

// ───────────────────────── Assist turn options (sent with each message) ─────────────────────────

export const AssistTurnOptionsSchema = z.object({
  /** A writing style applied to drafting. */
  styleId: z.string().uuid().optional(),
  /** A specific model id, or omitted / 'auto' to route by tier. */
  model: z.string().trim().min(1).max(120).optional(),
  /** Per-source saved filter to apply (null = none, even when a default exists). Missing = the default. */
  sourceFilters: z.record(z.enum(KNOWLEDGE_SOURCE_IDS), z.string().uuid().nullable()).optional(),
  /** "Ask how to use Edura": answer from the in-app help articles only. */
  help: z.boolean().optional(),
});
export type AssistTurnOptions = z.infer<typeof AssistTurnOptionsSchema>;

/** SendMessageSchema plus the Phase 7 Assist options under `assist`. */
export const SendMessageP7Schema = SendMessageSchema.extend({ assist: AssistTurnOptionsSchema.optional() });
export type SendMessageP7Input = z.infer<typeof SendMessageP7Schema>;

// ───────────────────────── A7 Translate ─────────────────────────

export const TRANSLATE_LANGUAGES = [
  'English', 'French', 'German', 'Spanish', 'Italian', 'Portuguese', 'Dutch', 'Polish', 'Swedish', 'Danish',
  'Norwegian', 'Finnish', 'Czech', 'Greek', 'Romanian', 'Hungarian', 'Turkish', 'Arabic', 'Hebrew',
  'Chinese (Simplified)', 'Chinese (Traditional)', 'Japanese', 'Korean', 'Russian', 'Ukrainian', 'Hindi',
] as const;
export type TranslateLanguage = (typeof TRANSLATE_LANGUAGES)[number];

/** The user must confirm that a machine translation is a working aid needing review (never silent). */
export const TranslateTextSchema = z.object({
  text: z.string().min(1).max(60_000),
  targetLanguage: z.enum(TRANSLATE_LANGUAGES),
  sourceLanguage: z.enum(TRANSLATE_LANGUAGES).optional(),
  acknowledged: z.literal(true, { errorMap: () => ({ message: 'Confirm that the translation will be reviewed before use' }) }),
});
export const TranslateFileSchema = z.object({
  /** An existing file the caller can read (otherwise upload multipart `file`). */
  fileId: z.string().uuid().optional(),
  targetLanguage: z.enum(TRANSLATE_LANGUAGES),
  sourceLanguage: z.enum(TRANSLATE_LANGUAGES).optional(),
  acknowledged: z.union([z.literal(true), z.literal('true')]),
});
export const SaveTranslationSchema = z.object({
  projectId: z.string().uuid(),
  folderId: z.string().uuid().nullable().optional(),
});
export const TRANSLATION_NOTICE = 'Machine translation produced with AI. It is a working aid only and must be reviewed by a qualified translator or lawyer before it is relied on.';

export interface TranslationDTO {
  id: string;
  kind: 'text' | 'docx' | 'plain';
  sourceName: string;
  sourceFileId: string | null;
  sourceLanguage: string | null;
  targetLanguage: string;
  /** Translated text (text translations, or the extracted text of a file translation). */
  text: string | null;
  /** The translated file (download via /files/:id/content). Never the original. */
  outputFileId: string | null;
  outputFileName: string | null;
  paragraphs: number;
  notice: string;
  savedFileId: string | null;
  createdAt: string;
}

// ───────────────────────── A8 Help guide ─────────────────────────

export interface HelpArticleDTO { slug: string; title: string; summary: string; body?: string }

// ───────────────────────── A9 Drafts workspace ─────────────────────────

export const DRAFT_LAYOUTS = ['document', 'email'] as const;
export type DraftLayout = (typeof DRAFT_LAYOUTS)[number];

export const DraftEmailSchema = z.object({
  to: z.string().max(1000).default(''),
  cc: z.string().max(1000).default(''),
  subject: z.string().max(400).default(''),
});
export type DraftEmail = z.infer<typeof DraftEmailSchema>;

export const CreateThreadDraftSchema = z.object({
  name: z.string().trim().min(1).max(200),
  layout: z.enum(DRAFT_LAYOUTS).default('document'),
  body: z.string().max(500_000).default(''),
  email: DraftEmailSchema.optional(),
  /** Seed from an assistant message's draft (or answer). */
  fromMessageId: z.string().uuid().optional(),
});
export const UpdateThreadDraftSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  layout: z.enum(DRAFT_LAYOUTS).optional(),
  body: z.string().max(500_000).optional(),
  email: DraftEmailSchema.optional(),
});
export const SaveDraftToVaultSchema = z.object({
  projectId: z.string().uuid(),
  folderId: z.string().uuid().nullable().optional(),
});
export interface ThreadDraftDTO {
  id: string; threadId: string; name: string; layout: DraftLayout; body: string; email: DraftEmail;
  sourceMessageId: string | null; ownerId: string; savedFileIds: string[]; createdAt: string; updatedAt: string;
}

