import type {
  agentRuns, agentSteps, files, folders, gridCells, gridColumns, memories, messages, workflows,
} from '@edura/db';
import type {
  AgentRunDTO, AgentStepDTO, FileDTO, FolderDTO, GridCellDTO, GridColumnDTO, MemoryDTO, MessageDTO, WorkflowDTO,
  LlmProviderName, ModelTier, WorkspaceSettings,
} from '@edura/shared';
import { DEFAULT_WORKSPACE_SETTINGS, MODEL_TIERS } from '@edura/shared';

export const iso = (d: Date | string): string => (d instanceof Date ? d : new Date(d)).toISOString();

export function toFileDTO(f: typeof files.$inferSelect): FileDTO {
  return {
    id: f.id, projectId: f.projectId, folderId: f.folderId, name: f.name, ext: f.ext, mimeType: f.mimeType,
    sizeBytes: f.sizeBytes, status: f.status, error: f.error, pageCount: f.pageCount,
    summary: f.summary, docType: f.docType, createdAt: iso(f.createdAt),
  };
}

export function toFolderDTO(f: typeof folders.$inferSelect): FolderDTO {
  return { id: f.id, projectId: f.projectId, parentId: f.parentId, name: f.name };
}

export function toMessageDTO(m: typeof messages.$inferSelect): MessageDTO {
  return {
    id: m.id, role: m.role, content: m.content, outputKind: m.outputKind, draft: m.draft, draftTitle: m.draftTitle,
    citations: m.citations ?? [], steps: m.steps ?? [], context: m.context ?? null, model: m.model,
    agentRunId: m.agentRunId, createdAt: iso(m.createdAt),
  };
}

export function toColumnDTO(c: typeof gridColumns.$inferSelect): GridColumnDTO {
  return {
    id: c.id, ordinal: c.ordinal, title: c.title, prompt: c.prompt, type: c.type,
    options: c.options ?? null, referenceFileId: c.referenceFileId,
  };
}

export function toCellDTO(c: typeof gridCells.$inferSelect): GridCellDTO {
  return {
    id: c.id, rowId: c.rowId, columnId: c.columnId, status: c.status, value: c.value, rationale: c.rationale,
    verdict: c.verdict, citations: c.citations ?? [], error: c.error,
  };
}

export function toWorkflowDTO(w: typeof workflows.$inferSelect): WorkflowDTO {
  return {
    id: w.id, name: w.name, description: w.description, category: w.category, definition: w.definition,
    version: w.version, published: w.published, system: w.workspaceId === null, ownerId: w.ownerId,
    updatedAt: iso(w.updatedAt),
  };
}

export function toAgentRunDTO(r: typeof agentRuns.$inferSelect): AgentRunDTO {
  return {
    id: r.id, task: r.task, status: r.status, plan: r.plan ?? [], context: r.context,
    workflowId: r.workflowId, threadId: r.threadId, pendingQuestion: r.pendingQuestion ?? null,
    output: r.output, outputCitations: r.outputCitations ?? [], error: r.error,
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}

export function toAgentStepDTO(s: typeof agentSteps.$inferSelect): AgentStepDTO {
  return {
    id: s.id, planStepId: s.planStepId, ordinal: s.ordinal, kind: s.kind, label: s.label, output: s.output ?? null,
    model: s.model, durationMs: s.durationMs, createdAt: iso(s.createdAt),
  };
}

export function toMemoryDTO(m: typeof memories.$inferSelect): MemoryDTO {
  return { id: m.id, category: m.category, content: m.content, source: m.source, createdAt: iso(m.createdAt) };
}

/** Settings stored before a field existed are completed with defaults. */
export function normalizeSettings(s: Partial<WorkspaceSettings> | null | undefined): WorkspaceSettings {
  return { ...DEFAULT_WORKSPACE_SETTINGS, ...(s ?? {}) };
}

const MODEL_ENV: Record<ModelTier, [string, string]> = {
  deep: ['MODEL_DEEP', 'claude-opus-5-5'],
  standard: ['MODEL_STANDARD', 'claude-sonnet-5-5'],
  fast: ['MODEL_FAST', 'claude-haiku-5-5'],
};

// LLM_PROVIDER=bedrock: Bedrock model ids per tier (same defaults as @edura/ai BEDROCK_DEFAULT_MODELS, bedrock-mantle ids).
const BEDROCK_MODEL_ENV: Record<ModelTier, [string, string]> = {
  deep: ['BEDROCK_MODEL_DEEP', 'anthropic.claude-opus-5-5'],
  standard: ['BEDROCK_MODEL_STANDARD', 'anthropic.claude-sonnet-5-5'],
  fast: ['BEDROCK_MODEL_FAST', 'anthropic.claude-haiku-5-5'],
};

/** Concrete model id per tier; a tier the workspace does not allow falls back to the closest allowed one. */
export function modelsFor(allowed: ModelTier[]): Record<ModelTier, string> {
  const env = llmProvider() === 'bedrock' ? BEDROCK_MODEL_ENV : MODEL_ENV;
  const idOf = (t: ModelTier): string => process.env[env[t][0]] || env[t][1];
  const resolve = (t: ModelTier): ModelTier => {
    if (allowed.length === 0 || allowed.includes(t)) return t;
    const at = MODEL_TIERS.indexOf(t);
    return [...allowed].sort((a, b) =>
      Math.abs(MODEL_TIERS.indexOf(a) - at) - Math.abs(MODEL_TIERS.indexOf(b) - at))[0] as ModelTier;
  };
  return { deep: idOf(resolve('deep')), standard: idOf(resolve('standard')), fast: idOf(resolve('fast')) };
}

/**
 * What serves model calls (mirrors @edura/ai activeLlmProvider without loading the AI package): Amazon Bedrock when
 * LLM_PROVIDER=bedrock (AWS credentials, no Anthropic key), else Anthropic with ANTHROPIC_API_KEY, else the mock.
 */
export const llmProvider = (): LlmProviderName =>
  (process.env.LLM_PROVIDER ?? '').trim().toLowerCase() === 'bedrock' ? 'bedrock' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'mock';

export const usingMockLlm = (): boolean => llmProvider() === 'mock';

/** Safe filename for a Content-Disposition header. */
export function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function slugify(s: string, fallback = 'export'): string {
  const out = s.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return out || fallback;
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
