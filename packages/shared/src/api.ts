import { z } from 'zod';
import {
  GRID_COLUMN_TYPES, KNOWLEDGE_SOURCE_IDS, MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  MODEL_TIERS, SHARE_PERMISSIONS, WORKSPACE_ROLES,
} from './enums.js';
import { BranchConditionSchema, FILE_OUTPUT_FORMATS, RetryPolicySchema } from './modules/workflows-p8.js'; // Phase 8 — F

// ---------- Auth ----------
export const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(120),
  /** Required unless the person was invited (Phase 13 — A1: invited people get no workspace of their own). */
  workspaceName: z.string().trim().max(120).optional(),
  /** Phase 13 — A1: the token of a copied invite link (/signup?invite=…). */
  inviteToken: z.string().min(20).max(200).optional(),
});
export const LoginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

// ---------- Context selection (Sources picker) ----------
/** Phase 8 — G */
export const MAX_GRIDS_PER_QUERY = 5;
export const ContextSchema = z.object({
  sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).max(MAX_KNOWLEDGE_SOURCES_PER_QUERY).default([]),
  projectIds: z.array(z.string().uuid()).max(MAX_PROJECTS_PER_QUERY).default([]),
  fileIds: z.array(z.string().uuid()).default([]),
  /** Phase 8 — G: review tables in scope (searched with the search_grid tool). */
  gridIds: z.array(z.string().uuid()).max(MAX_GRIDS_PER_QUERY).optional(),
});
export type QueryContext = z.infer<typeof ContextSchema>;
const EMPTY_CONTEXT = { sources: [], projectIds: [], fileIds: [] };

// ---------- Threads ----------
export const CreateThreadSchema = z.object({ title: z.string().max(200).optional() });
export const SendMessageSchema = z.object({
  content: z.string().min(1).max(100_000),
  context: ContextSchema.default(EMPTY_CONTEXT),
  modelTier: z.enum(MODEL_TIERS).optional(),
  /** Force an output style; otherwise the assistant decides. */
  mode: z.enum(['auto', 'answer', 'draft', 'plan']).default('auto'),
});
export type SendMessageInput = z.infer<typeof SendMessageSchema>;
export const ImprovePromptSchema = z.object({ content: z.string().min(1).max(20_000) });

// ---------- Vault ----------
export const CreateProjectSchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).optional() });
export const CreateFolderSchema = z.object({ name: z.string().min(1).max(200), parentId: z.string().uuid().nullable().optional() });
export const ProjectQuerySchema = z.object({ query: z.string().min(1), fileIds: z.array(z.string().uuid()).optional() });

// ---------- Review grid ----------
export const GridColumnInputSchema = z.object({
  title: z.string().min(1).max(120),
  prompt: z.string().min(1).max(4000),
  type: z.enum(GRID_COLUMN_TYPES),
  options: z.array(z.string()).optional(), // for classification
});
export type GridColumnInput = z.infer<typeof GridColumnInputSchema>;
export const CreateGridSchema = z.object({
  /** Phase 8 — G: omit for a standalone review table over loose files (then `fileIds` is required). */
  projectId: z.string().uuid().optional(),
  name: z.string().min(1).max(200),
  fileIds: z.array(z.string().uuid()).optional(), // default: all ready files in project
  columns: z.array(GridColumnInputSchema).optional(), // default: agent-proposed
});
export const AddColumnSchema = GridColumnInputSchema;
export const ProposeColumnsSchema = z.object({ projectId: z.string().uuid().optional() /* Phase 8 — G */, goal: z.string().max(2000).optional(), fileIds: z.array(z.string().uuid()).optional() });
export const EditCellSchema = z.object({ value: z.string().max(10_000) });
export const GridAskSchema = z.object({ question: z.string().min(1).max(4000) });

// ---------- Workflows ----------
// Phase 8 — F: every step can be optional (skippable at approval and at run time); new step types branch,
// file_output, deep_analysis, connector and office_edit; a per-workflow retry policy. Older definitions parse unchanged.
const stepBase = { id: z.string(), title: z.string(), optional: z.boolean().optional() };
export const WorkflowStepSchema = z.discriminatedUnion('type', [
  z.object({ ...stepBase, type: z.literal('input'), prompt: z.string(), accept: z.enum(['text', 'files']).default('text') }),
  z.object({ ...stepBase, type: z.literal('retrieve'), query: z.string(), sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).default([]) }),
  z.object({ ...stepBase, type: z.literal('llm'), prompt: z.string(), modelTier: z.enum(MODEL_TIERS).default('standard') }),
  z.object({ ...stepBase, type: z.literal('grid'), columns: z.array(GridColumnInputSchema) }),
  z.object({ ...stepBase, type: z.literal('checkpoint'), instructions: z.string() }),
  z.object({ ...stepBase, type: z.literal('draft'), prompt: z.string(), template: z.string().optional() }),
  // Phase 8 — F
  z.object({
    ...stepBase, type: z.literal('branch'), condition: BranchConditionSchema,
    /** Later steps run only when the answer is yes / no; a step in neither list always runs. */
    ifTrue: z.array(z.string()).max(50).default([]), ifFalse: z.array(z.string()).max(50).default([]),
  }),
  z.object({
    ...stepBase, type: z.literal('file_output'), format: z.enum(FILE_OUTPUT_FORMATS).default('docx'),
    /** The step whose output becomes the file (default: the latest draft or analysis before this step). */
    fromStepId: z.string().optional(), fileName: z.string().max(200).optional(),
    saveTo: z.enum(['project', 'none']).default('project'), includeCitations: z.boolean().default(true),
  }),
  z.object({
    ...stepBase, type: z.literal('deep_analysis'), question: z.string(), sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).default([]),
    jurisdictions: z.array(z.string().max(80)).max(10).default([]), maxSearches: z.number().int().min(1).max(30).default(8),
  }),
  z.object({
    ...stepBase, type: z.literal('connector'), connectorId: z.string().uuid(), tool: z.string().min(1).max(200),
    /** Fixed arguments (values may use {{inputs.x}} and {{steps.<id>}}); when omitted the model chooses them from `instructions`. */
    arguments: z.record(z.string(), z.string().max(4000)).optional(), instructions: z.string().max(4000).default(''),
  }),
  z.object({
    ...stepBase, type: z.literal('office_edit'), instructions: z.string(),
    fileTypes: z.array(z.enum(['docx', 'xlsx', 'pptx'])).default(['docx', 'xlsx', 'pptx']), maxFiles: z.number().int().min(1).max(10).default(3),
  }),
]);
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export const WorkflowDefinitionSchema = z.object({
  steps: z.array(WorkflowStepSchema).min(1),
  modelTier: z.enum(MODEL_TIERS).default('standard'),
  acceptedFileTypes: z.array(z.string()).default([]),
  maxFiles: z.number().int().positive().optional(),
  /** Phase 8 — F: retries for transient model / connector errors (the default policy applies when omitted). */
  retry: RetryPolicySchema.optional(),
});
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;
export const CreateWorkflowSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(''),
  category: z.string().max(80).default('General'),
  definition: WorkflowDefinitionSchema,
});
export const DraftWorkflowSchema = z.object({ description: z.string().min(10).max(4000) });
export const RunWorkflowSchema = z.object({
  inputs: z.record(z.string(), z.string()).default({}),
  fileIds: z.array(z.string().uuid()).default([]),
  projectId: z.string().uuid().optional(),
});

// ---------- Agents ----------
export const StartAgentSchema = z.object({
  task: z.string().min(1).max(20_000),
  context: ContextSchema.default(EMPTY_CONTEXT),
  threadId: z.string().uuid().optional(),
  workflowId: z.string().uuid().optional(),
});
export const ApprovePlanSchema = z.object({
  // Phase 8 — F: `skip` marks an optional step as skipped at approval.
  steps: z.array(z.object({ id: z.string(), title: z.string(), detail: z.string().optional(), kind: z.string(), skip: z.boolean().optional() })).min(1),
});
export const AnswerQuestionSchema = z.object({ questionId: z.string(), answer: z.string().min(1).max(10_000) });

// ---------- Library & Memory ----------
export const CreateLibraryItemSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(20_000),
  tags: z.array(z.string().max(40)).max(20).default([]),
  /** Phase 8 — G: 'prompt' (default) or 'example', and practice-area tags. */
  kind: z.enum(['prompt', 'example']).default('prompt'),
  practiceAreas: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  published: z.boolean().default(false),
});
export const UpsertMemorySchema = z.object({
  content: z.string().min(1).max(2000),
  category: z.enum(['drafting', 'style', 'jurisdiction', 'output', 'other']).default('other'),
});

// ---------- Sharing ----------
export const ShareSchema = z.object({ email: z.string().email(), permission: z.enum(SHARE_PERMISSIONS) });

// ---------- Admin ----------
export const InviteMemberSchema = z.object({ email: z.string().email(), role: z.enum(WORKSPACE_ROLES) });
export const UpdateMemberSchema = z.object({ role: z.enum(WORKSPACE_ROLES) });
export const WorkspaceSettingsSchema = z.object({
  sharingEnabled: z.boolean(),
  allowedModelTiers: z.array(z.enum(MODEL_TIERS)).min(1),
  enabledSources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)),
  retentionDays: z.number().int().min(0).max(3650), // 0 = keep forever
  blockDownloadsForViewers: z.boolean(),
  ipAllowlist: z.array(z.string()).default([]),
  memoryEnabled: z.boolean(),
  /** Phase 6: default UI and answer language for members without their own choice. */
  defaultLocale: z.enum(['en', 'de', 'fr', 'es', 'it', 'pt']).default('en'),
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettingsSchema>;
export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  sharingEnabled: true,
  allowedModelTiers: ['deep', 'standard', 'fast'],
  enabledSources: ['edgar', 'eurlex', 'courtlistener', 'ecfr', 'uk_legislation'],
  retentionDays: 0,
  blockDownloadsForViewers: false,
  ipAllowlist: [],
  memoryEnabled: true,
  defaultLocale: 'en',
};
