// Phase 8 — W (Word and Outlook add-ins): context, preset actions, templates, memory feedback, Outlook agents and
// draft review. Schemas and DTOs shared by the API, the AI package and the task panes.
import { z } from 'zod';
import { KNOWLEDGE_SOURCE_IDS, MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY } from '../enums.js';
import {
  ADDIN_EDIT_SCOPES, ADDIN_MAX_ATTACHMENTS, ADDIN_MAX_TEXT_CHARS, AddinDraftReplySchema, AddinEmailSchema, AddinSuggestionsSchema,
  type AddinSuggestionDTO, type AddinSuggestionsDTO,
} from './addin.js';
import { AddinAlternativesSchema } from './playbook-p7.js';

// ───────────────────────── Context (projects, sources, style, model) ─────────────────────────

/** Fields every add-in prompt can carry: the Vault projects and knowledge sources to ground it in, a writing style and a model. */
export const AddinContextFields = {
  projectIds: z.array(z.string().uuid()).max(MAX_PROJECTS_PER_QUERY).default([]),
  sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).max(MAX_KNOWLEDGE_SOURCES_PER_QUERY).default([]),
  styleId: z.string().uuid().nullish(),
  /** A model id from /assist-p7/config, or omitted / 'auto'. */
  model: z.string().trim().min(1).max(120).nullish(),
};

export const AddinSuggestionsP8Schema = AddinSuggestionsSchema.extend(AddinContextFields);
export type AddinSuggestionsP8Input = z.infer<typeof AddinSuggestionsP8Schema>;
export const AddinAlternativesP8Schema = AddinAlternativesSchema.extend(AddinContextFields);
export const AddinDraftReplyP8Schema = AddinDraftReplySchema.extend({
  sources: AddinContextFields.sources, styleId: AddinContextFields.styleId, model: AddinContextFields.model,
});

/** What was actually applied to a request (so the pane can say "style X, model Y, 2 memories"). */
export interface AddinAppliedContextDTO {
  style: string | null;
  model: string | null;
  projects: number;
  sources: string[];
  /** Remembered preferences included in the prompt. */
  memories: number;
  /** Whether the workspace's organisation context was included. */
  organisation: boolean;
  /** Titles of the Vault passages and source results the model was given. */
  passages: string[];
}

export interface AddinSuggestionsP8DTO extends AddinSuggestionsDTO { applied: AddinAppliedContextDTO }

// ───────────────────────── Preset actions ─────────────────────────

export const ADDIN_PRESETS = ['proofread', 'translate', 'redact', 'to_template', 'fill_template'] as const;
export type AddinPreset = (typeof ADDIN_PRESETS)[number];

/** Languages offered by the translate preset (same list as Assist's translate). */
export const ADDIN_TRANSLATE_LANGUAGES = [
  'English', 'French', 'German', 'Spanish', 'Italian', 'Portuguese', 'Dutch', 'Polish', 'Swedish', 'Danish',
] as const;

export const AddinPresetSchema = z.object({
  preset: z.enum(ADDIN_PRESETS),
  text: z.string().min(1, 'The document is empty').max(ADDIN_MAX_TEXT_CHARS, 'The document is too long for one request; select a part of it'),
  scope: z.enum(ADDIN_EDIT_SCOPES).default('selection'),
  /** translate: the target language. */
  language: z.string().trim().min(2).max(60).optional(),
  /** redact: detector ids to look for (default: all DLP detectors). */
  entityTypes: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  /** redact: extra terms to redact (client names, matter numbers). */
  terms: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  /** fill_template: values by placeholder label. */
  answers: z.record(z.string().max(200), z.string().max(2000)).default({}),
  /** Optional free-text instruction added to the preset. */
  instruction: z.string().trim().max(2000).nullish(),
  ...AddinContextFields,
});
export type AddinPresetInput = z.infer<typeof AddinPresetSchema>;

/** A suggestion that may replace every occurrence of `original` (redactions and placeholder fills). */
export interface AddinPresetSuggestionDTO extends AddinSuggestionDTO {
  all?: boolean;
  /** Occurrences covered when `all` is set. */
  count?: number;
  /** Short tag shown on the card (entity type, placeholder). */
  label?: string;
}

export interface AddinRedactEntityDTO { detector: string; label: string; count: number }
export interface AddinPlaceholderDTO { key: string; label: string; count: number; value: string | null }

export interface AddinPresetResultDTO {
  preset: AddinPreset;
  suggestions: AddinPresetSuggestionDTO[];
  dropped: number;
  /** redact: what was found, by type. */
  entities?: AddinRedactEntityDTO[];
  /** to_template / fill_template: the placeholders in the output (or still unfilled). */
  placeholders?: AddinPlaceholderDTO[];
  applied: AddinAppliedContextDTO;
}

export const AddinTemplateScanSchema = z.object({ text: z.string().min(1).max(ADDIN_MAX_TEXT_CHARS) });
export interface AddinTemplateScanDTO { placeholders: AddinPlaceholderDTO[] }

export const AddinTemplatePrefillSchema = z.object({
  placeholders: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
  fileId: z.string().uuid(),
  styleId: AddinContextFields.styleId,
  model: AddinContextFields.model,
});
export interface AddinTemplatePrefillDTO {
  fileName: string;
  /** Values found in the file, by placeholder label. Missing = not found. */
  values: Record<string, string>;
  found: number;
}

// ───────────────────────── Memory feedback ─────────────────────────

/** Edits the user accepted from the add-in; feeds a "Remember this?" suggestion (never a memory on its own). */
export const AddinEditFeedbackSchema = z.object({
  host: z.enum(['word', 'outlook']).default('word'),
  instruction: z.string().trim().min(1).max(4000),
  preset: z.enum(ADDIN_PRESETS).nullish(),
  edits: z.array(z.object({ original: z.string().max(4000), replacement: z.string().max(4000) })).min(1).max(50),
});
export type AddinEditFeedbackInput = z.infer<typeof AddinEditFeedbackSchema>;

// ───────────────────────── Outlook: agents, draft review, draft creation ─────────────────────────

export const ADDIN_OUTLOOK_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Characters of attachment text given to an agent. */
export const ADDIN_OUTLOOK_ATTACHMENT_CHARS = 60_000;

/** `payload` of POST /addin/outlook/agents/:id/run (attachments travel as multipart `files`). */
export const AddinOutlookAgentRunSchema = z.object({
  email: AddinEmailSchema,
  task: z.string().trim().max(4000).default(''),
  inputs: z.record(z.string(), z.union([z.string(), z.boolean()])).default({}),
});
export type AddinOutlookAgentRunInput = z.infer<typeof AddinOutlookAgentRunSchema>;

export interface AddinOutlookAgentRunDTO {
  agentId: string;
  agentName: string;
  version: number;
  markdown: string;
  /** Passages of the email and attachments that were cited as [[p:n]]. */
  passages: { index: number; text: string; source: string }[];
  /** Attachments whose text was read, and ones that could not be. */
  attachmentsRead: string[];
  attachmentsSkipped: { name: string; reason: string }[];
}

export const AddinReviewDraftSchema = z.object({
  email: AddinEmailSchema,
  /** Attachments on the draft (names only; their content is not sent). */
  attachmentNames: z.array(z.string().max(255)).max(ADDIN_MAX_ATTACHMENTS * 5).default([]),
  instruction: z.string().trim().max(2000).nullish(),
  ...AddinContextFields,
});
export type AddinReviewDraftInput = z.infer<typeof AddinReviewDraftSchema>;

export const ADDIN_REVIEW_CATEGORIES = ['placeholder', 'attachment', 'recipient', 'sensitive', 'commitment', 'tone', 'clarity', 'other'] as const;
export type AddinReviewCategory = (typeof ADDIN_REVIEW_CATEGORIES)[number];
export const ADDIN_REVIEW_SEVERITIES = ['high', 'medium', 'low'] as const;

export interface AddinReviewIssueDTO {
  severity: (typeof ADDIN_REVIEW_SEVERITIES)[number];
  category: AddinReviewCategory;
  /** Exact text of the draft the issue is about (null for draft-level issues). */
  quote: string | null;
  message: string;
  suggestion: string | null;
}

export interface AddinReviewDraftDTO {
  /** true when nothing high-severity was found. */
  readyToSend: boolean;
  summary: string;
  issues: AddinReviewIssueDTO[];
  /** A tidied version of the body the user may choose to use (null when no rewrite is proposed). */
  revisedBody: string | null;
  applied: AddinAppliedContextDTO;
}

// ───────────────────────── Pure helpers ─────────────────────────

/** Placeholders in square brackets (`[Party A]`) or double braces (`{{Effective Date}}`). */
const PLACEHOLDER_RE = /\[([A-Za-z][A-Za-z0-9 _/&'.,-]{1,58})\]|\{\{\s*([A-Za-z][A-Za-z0-9 _/&'.,-]{1,58}?)\s*\}\}/g;

/** Citation markers like [1] or [c:2] are not placeholders. */
const NOT_PLACEHOLDER = /^(?:c:\d+|\d+|sic|note|redacted?[ :_-]?[a-z_]*|emphasis added)$/i;

export function templateKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Distinct placeholders in `text`, in order of first appearance, with how often each occurs. */
export function findTemplatePlaceholders(text: string): AddinPlaceholderDTO[] {
  const seen = new Map<string, AddinPlaceholderDTO>();
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const label = (m[1] ?? m[2] ?? '').trim();
    if (!label || NOT_PLACEHOLDER.test(label)) continue;
    const key = templateKey(label);
    const hit = seen.get(key);
    if (hit) hit.count++;
    else seen.set(key, { key, label, count: 1, value: null });
  }
  return [...seen.values()];
}

/** The literal strings (as written in the text) that stand for one placeholder: `[Party A]` and `{{Party A}}`. */
export function placeholderLiterals(text: string, key: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const label = (m[1] ?? m[2] ?? '').trim();
    if (label && templateKey(label) === key) out.add(m[0]);
  }
  return [...out];
}

/** Turns a heading such as "Effective date" into a placeholder `[Effective date]`. */
export const toPlaceholder = (label: string): string => `[${label.replace(/[\[\]{}]/g, '').trim()}]`;
