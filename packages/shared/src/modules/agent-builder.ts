// Phase 4 — Agent Builder: zod schemas and DTOs (agent B, see docs/05-phase4-contracts.md §3 "B").
import { z } from 'zod';
import { KNOWLEDGE_SOURCE_IDS } from '../enums.js';
import { ContextSchema, type QueryContext } from '../api.js';
import { IntakeFieldSchema, type IntakeFieldDTO } from './intake.js';

// ---------- Enums ----------
/** Sharing levels: run (use it), view (see its configuration), edit (change it), full (edit, share, publish, archive). */
export const CUSTOM_AGENT_SHARE_LEVELS = ['run', 'view', 'edit', 'full'] as const;
export type CustomAgentShareLevel = (typeof CUSTOM_AGENT_SHARE_LEVELS)[number];
/** The caller's effective level on an agent ('owner' is the creator). */
export type CustomAgentLevel = 'owner' | CustomAgentShareLevel;

export const CUSTOM_AGENT_VISIBILITIES = ['private', 'shared', 'published'] as const;
export type CustomAgentVisibility = (typeof CUSTOM_AGENT_VISIBILITIES)[number];
export const CUSTOM_AGENT_PUBLISH_STATUSES = ['draft', 'pending', 'approved', 'rejected'] as const;
export type CustomAgentPublishStatus = (typeof CUSTOM_AGENT_PUBLISH_STATUSES)[number];

/**
 * Actions an agent can be told to confirm before taking (nudges):
 * - connector_calls: every call to a connector (MCP) tool waits for Allow / Deny.
 * - document_review: before the parallel per-document review starts.
 * - final_draft: before the deliverable is written.
 */
export const CUSTOM_AGENT_CONFIRM_ACTIONS = ['connector_calls', 'document_review', 'final_draft'] as const;
export type CustomAgentConfirmAction = (typeof CUSTOM_AGENT_CONFIRM_ACTIONS)[number];
export const CUSTOM_AGENT_CONFIRM_LABELS: Record<CustomAgentConfirmAction, string> = {
  connector_calls: 'Each connector tool call',
  document_review: 'Starting the per-document review',
  final_draft: 'Writing the final deliverable',
};

/** Ceiling on parallel workers (the shared rule: at most 4 LLM calls in parallel per job). */
export const CUSTOM_AGENT_MAX_WORKERS = 4;
/** Documents a parallel map step covers at most. */
export const CUSTOM_AGENT_MAX_MAP_DOCS = 40;
/** Earlier versions kept per agent. */
export const CUSTOM_AGENT_HISTORY_LIMIT = 50;

/** The @-mention handle: lowercase letters, digits and hyphens. */
export const CUSTOM_AGENT_HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** Finds the first @handle mention in a prompt (start of text or after whitespace). */
export const CUSTOM_AGENT_MENTION_RE = /(?:^|\s)@([a-z0-9][a-z0-9-]{1,39})(?![a-z0-9-])/;

// ---------- Definition ----------
export const CustomAgentInputFieldSchema = IntakeFieldSchema;
export type CustomAgentInputField = IntakeFieldDTO;

export const CustomAgentKnowledgeSchema = z.object({
  projectIds: z.array(z.string().uuid()).max(10).default([]),
  fileIds: z.array(z.string().uuid()).max(100).default([]),
  sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).max(6).default([]),
  playbookIds: z.array(z.string().uuid()).max(5).default([]),
});
export type CustomAgentKnowledge = z.infer<typeof CustomAgentKnowledgeSchema>;

export const CustomAgentNudgesSchema = z.object({
  /** Input keys that must be answered before the agent proceeds (asked through the pending-question card). */
  requiredInputs: z.array(z.string().max(40)).max(40).default([]),
  confirmBefore: z.array(z.enum(CUSTOM_AGENT_CONFIRM_ACTIONS)).max(3).default([]),
});
export type CustomAgentNudges = z.infer<typeof CustomAgentNudgesSchema>;

export const CustomAgentParallelSchema = z.object({
  enabled: z.boolean().default(false),
  maxWorkers: z.number().int().min(1).max(CUSTOM_AGENT_MAX_WORKERS).default(3),
  splitBy: z.enum(['document', 'none']).default('document'),
});
export type CustomAgentParallel = z.infer<typeof CustomAgentParallelSchema>;

const handle = z.string().trim().toLowerCase().regex(CUSTOM_AGENT_HANDLE_RE, 'Handles use 2-40 lowercase letters, digits and hyphens');

export const CustomAgentConfigSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  instructions: z.string().trim().max(20_000).default(''),
  inputs: z.array(CustomAgentInputFieldSchema).max(30).default([]),
  knowledge: CustomAgentKnowledgeSchema.default({}),
  outputTemplate: z.string().max(20_000).default(''),
  nudges: CustomAgentNudgesSchema.default({}),
  parallel: CustomAgentParallelSchema.default({}),
});
export type CustomAgentConfig = z.infer<typeof CustomAgentConfigSchema>;

export const CreateCustomAgentSchema = CustomAgentConfigSchema.extend({ handle: handle.optional() });
export type CreateCustomAgentInput = z.infer<typeof CreateCustomAgentSchema>;

/** Each save with changes becomes a new version; `note` describes it in the history. */
export const UpdateCustomAgentSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  handle: handle.optional(),
  description: z.string().trim().max(2000).optional(),
  instructions: z.string().trim().max(20_000).optional(),
  inputs: z.array(CustomAgentInputFieldSchema).max(30).optional(),
  knowledge: CustomAgentKnowledgeSchema.optional(),
  outputTemplate: z.string().max(20_000).optional(),
  nudges: CustomAgentNudgesSchema.optional(),
  parallel: CustomAgentParallelSchema.optional(),
  note: z.string().trim().max(300).optional(),
});
export type UpdateCustomAgentInput = z.infer<typeof UpdateCustomAgentSchema>;

export const ShareCustomAgentSchema = z.object({ email: z.string().email(), level: z.enum(CUSTOM_AGENT_SHARE_LEVELS) });
export const ReviewCustomAgentSchema = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() });
export const ArchiveCustomAgentSchema = z.object({ archived: z.boolean() });

export const RunCustomAgentSchema = z.object({
  /** What to do this time; the agent's description is used when empty. */
  task: z.string().trim().max(20_000).default(''),
  inputs: z.record(z.string(), z.union([z.string().max(5000), z.boolean()])).default({}),
  context: ContextSchema.default({ sources: [], projectIds: [], fileIds: [] }),
  threadId: z.string().uuid().optional(),
  /** Run the version under test instead of the published one (owner / editors only; the builder's test panel). */
  test: z.boolean().default(false),
});
export type RunCustomAgentInput = z.infer<typeof RunCustomAgentSchema>;

export const SuggestCustomAgentSchema = z.object({ prompt: z.string().trim().min(1).max(4000) });

// ---------- DTOs ----------
export interface CustomAgentSummaryDTO {
  id: string;
  name: string;
  handle: string;
  description: string;
  ownerId: string;
  ownerName: string;
  version: number;
  visibility: CustomAgentVisibility;
  publishStatus: CustomAgentPublishStatus;
  archived: boolean;
  myLevel: CustomAgentLevel;
  /** Input fields are always visible to runners (they fill them in). */
  inputs: CustomAgentInputField[];
  parallel: boolean;
  updatedAt: string;
}

export interface CustomAgentDTO extends CustomAgentSummaryDTO {
  /** The configuration is hidden (null) from run-only users. */
  config: CustomAgentConfig | null;
  canEdit: boolean;
  canManage: boolean;
  canRun: boolean;
  /** The version workspace members run once published (null before approval). */
  approvedVersion: number | null;
  createdAt: string;
}

export interface CustomAgentVersionDTO {
  version: number;
  savedAt: string;
  savedBy: string | null;
  savedByName: string | null;
  note: string | null;
  current: boolean;
}

export interface CustomAgentShareDTO { userId: string; email: string; name: string; level: CustomAgentShareLevel; createdAt: string }

export interface CustomAgentRunSummaryDTO {
  id: string;
  task: string;
  status: string;
  version: number | null;
  userId: string;
  userName: string;
  threadId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Settings → Agent approvals: queue and oversight rows. */
export interface CustomAgentOversightDTO {
  id: string;
  name: string;
  handle: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  visibility: CustomAgentVisibility;
  publishStatus: CustomAgentPublishStatus;
  version: number;
  approvedVersion: number | null;
  archived: boolean;
  shares: number;
  runs: number;
  lastRunAt: string | null;
  requestedAt: string | null;
  updatedAt: string;
}

export interface CustomAgentSuggestionDTO {
  agent: Pick<CustomAgentSummaryDTO, 'id' | 'name' | 'handle' | 'description'> | null;
  reason: string | null;
}

/** Extra keys a custom-agent run keeps in `agent_runs.context` (agent_runs has no metadata column). */
export interface CustomAgentRunLink { customAgentId: string; customAgentVersion: number; customAgentName: string }
export type CustomAgentRunContext = QueryContext & Partial<CustomAgentRunLink>;

/** Reads the custom-agent link from a run's context (null for ordinary runs). */
export function customAgentLinkOf(context: unknown): CustomAgentRunLink | null {
  const c = (context ?? {}) as Record<string, unknown>;
  if (typeof c.customAgentId !== 'string' || !c.customAgentId) return null;
  return {
    customAgentId: c.customAgentId,
    customAgentVersion: typeof c.customAgentVersion === 'number' ? c.customAgentVersion : 0,
    customAgentName: typeof c.customAgentName === 'string' ? c.customAgentName : 'Custom agent',
  };
}

/** A handle from a name: "NDA Review (EU)" → "nda-review-eu". */
export function customAgentHandleFrom(name: string): string {
  const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
  return base.length >= 2 ? base : `agent-${base || 'x'}`.slice(0, 36);
}
