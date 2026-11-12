// Phase 8 — G: Assist typing suggestions, web domain preferences, agentic DMS search and the Vault organise agent.
import { z } from 'zod';
import type { DmsProviderName } from './dms.js';
import type { DmsSearchResultDTO } from './live-sync.js';

// ───────────── G16 typing suggestions ─────────────

export const ASSIST_SUGGESTION_KINDS = ['source', 'project', 'grid', 'workflow', 'agent'] as const;
export type AssistSuggestionKind = (typeof ASSIST_SUGGESTION_KINDS)[number];

export const AssistSuggestSchema = z.object({
  prompt: z.string().max(4000).default(''),
  /** Items already in the prompt's context, so they are not suggested again. */
  exclude: z.array(z.string().max(80)).max(50).default([]),
  limit: z.number().int().min(1).max(12).default(6),
});
export type AssistSuggestInput = z.infer<typeof AssistSuggestSchema>;

export interface AssistSuggestionDTO {
  kind: AssistSuggestionKind;
  /** Source id, project / grid / workflow / agent uuid. */
  id: string;
  title: string;
  subtitle: string | null;
  /** Agents only: the @handle to insert. */
  handle?: string;
  /** Workflows: where to open it. */
  href?: string;
  score: number;
  /** Why it was suggested: matching words and / or recent use. */
  reason: 'match' | 'recent' | 'match+recent';
}
export interface AssistSuggestionsDTO { suggestions: AssistSuggestionDTO[] }

export const AssistSuggestUseSchema = z.object({ kind: z.enum(ASSIST_SUGGESTION_KINDS), id: z.string().min(1).max(80) });

/** Client debounce for /assist/suggest (no model call per keystroke). */
export const ASSIST_SUGGEST_DEBOUNCE_MS = 600;
export const ASSIST_SUGGEST_MIN_CHARS = 12;

// ───────────── G16 web domain preferences ─────────────

const domain = z.string().trim().min(1).max(200);
export const DomainPrefsSchema = z.object({
  preferredDomains: z.array(domain).max(30).default([]),
  blockedDomains: z.array(domain).max(50).default([]),
});
export type DomainPrefsInput = z.infer<typeof DomainPrefsSchema>;
export interface DomainPrefsDTO {
  /** Workspace (admin) preferences. */
  workspace: { preferredDomains: string[]; blockedDomains: string[]; updatedAt: string | null };
  /** The caller's default saved web filter's preferences (Assist → Sources → saved filters). */
  user: { filterId: string | null; filterName: string | null; preferredDomains: string[]; blockedDomains: string[] };
  /** What a web search applies now: blocked = union, preferred = user's first then the workspace's. */
  effective: { preferredDomains: string[]; blockedDomains: string[] };
}

/** "https://www.Example.com/path" → "example.com"; invalid → null. */
export function cleanDomain(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : null;
}

// ───────────── G6 agentic DMS search ─────────────

/** Above this many narrowed results the agent stops and asks the user to choose. */
export const DMS_AGENT_AUTO_IMPORT_MAX = 5;
export const DMS_AGENT_MAX_QUERIES = 4;
export const DMS_AGENT_MAX_RESULTS = 100;

export const DmsAgentFiltersSchema = z.object({
  modifiedAfter: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  modifiedBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Case-insensitive part of the folder path or site name. */
  folder: z.string().trim().max(200).optional(),
  /** File extensions without the dot, e.g. ["pdf", "docx"]. */
  fileTypes: z.array(z.string().trim().min(1).max(10)).max(10).optional(),
  /** Case-insensitive part of the file name. */
  nameContains: z.string().trim().max(200).optional(),
}).strict();
export type DmsAgentFilters = z.infer<typeof DmsAgentFiltersSchema>;

export type DmsAgentSearchStatus = 'review' | 'imported' | 'dismissed' | 'empty';
export interface DmsAgentSearchDTO {
  id: string;
  threadId: string | null;
  connectionId: string;
  provider: DmsProviderName;
  accountEmail: string | null;
  queries: string[];
  filters: DmsAgentFilters;
  results: DmsSearchResultDTO[];
  status: DmsAgentSearchStatus;
  importedFileIds: string[];
  createdAt: string;
}

export const DmsAgentImportSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(600)).min(1).max(10),
});

// ───────────── G6 Vault organise agent ─────────────

export const OrganisePlanRequestSchema = z.object({
  instruction: z.string().trim().min(3).max(2000),
  /** Limit the plan to one folder (and its subfolders). */
  folderId: z.string().uuid().nullable().optional(),
});

export type OrganiseOperation =
  | { id: string; op: 'create_folder'; ref: string; name: string; parentId: string | null; parentRef?: string | null }
  | { id: string; op: 'move_file'; fileId: string; fileName: string; folderId: string | null; folderRef?: string | null; fromFolderId: string | null }
  | { id: string; op: 'rename_file'; fileId: string; fileName: string; name: string }
  | { id: string; op: 'rename_folder'; folderId: string; folderName: string; name: string }
  | { id: string; op: 'move_folder'; folderId: string; folderName: string; parentId: string | null; parentRef?: string | null };

export interface OrganisePlanDTO {
  id: string;
  projectId: string;
  instruction: string;
  summary: string;
  operations: (OrganiseOperation & { reason?: string })[];
  status: 'proposed' | 'applied' | 'discarded';
  result: OrganiseApplyResultDTO | null;
  createdAt: string;
}

export const OrganiseApplySchema = z.object({
  /** Only these operations are applied (the user's confirmation). Folders they need are created as well. */
  operationIds: z.array(z.string().min(1).max(40)).min(1).max(1000),
});
export interface OrganiseApplyResultDTO {
  applied: string[];
  skipped: { id: string; reason: string }[];
  createdFolders: { ref: string; id: string; name: string }[];
}
