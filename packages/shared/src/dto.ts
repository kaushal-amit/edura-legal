/**
 * JSON response shapes returned by apps/api and consumed by apps/web.
 * Dates are ISO strings. IDs are UUIDs.
 */
import type { Citation } from './citations.js';
import type {
  AgentRunStatus, AuditAction, CellStatus, FileStatus, GridColumnType, KnowledgeSourceId, Locale, ModelTier,
  OutputKind, SharePermission, Verdict, WorkspaceRole,
} from './enums.js';
import type { QueryContext, WorkflowDefinition, WorkspaceSettings } from './api.js';
import type { PlanStep } from './stream.js';

export interface UserDTO {
  id: string; email: string; name: string;
  /** Phase 6: the user's own UI and answer language; null = the workspace default. */
  locale?: Locale | null;
}
/** The model provider serving Claude in this deployment. */
export type LlmProviderName = 'anthropic' | 'bedrock' | 'mock';

export interface MeDTO {
  user: UserDTO;
  workspace: { id: string; name: string; region: string };
  role: WorkspaceRole;
  settings: WorkspaceSettings;
  models: Record<ModelTier, string>;
  /** true when the mock LLM is active (Anthropic provider without ANTHROPIC_API_KEY; never with LLM_PROVIDER=bedrock) */
  mockLlm: boolean;
  /** What serves model calls: the Anthropic API, Amazon Bedrock (LLM_PROVIDER=bedrock) or the built-in mock. */
  llmProvider?: LlmProviderName;
  /** Phase 11 — S1: false while a password signup has not confirmed its email address (/auth/me and signup only). */
  emailVerified?: boolean;
}

export interface ThreadSummaryDTO { id: string; title: string; updatedAt: string; ownerId: string; shared: boolean }
export interface MessageDTO {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  outputKind: OutputKind | null;
  draft: string | null;
  draftTitle: string | null;
  citations: Citation[];
  steps: { tool: string; label: string; summary?: string }[];
  context: QueryContext | null;
  model: string | null;
  agentRunId: string | null;
  createdAt: string;
}
export interface ThreadDetailDTO extends ThreadSummaryDTO {
  context: QueryContext | null;
  messages: MessageDTO[];
  files: FileDTO[]; // loose files attached to this thread
  permission: 'owner' | SharePermission;
  /** Phase 14 — F1: a turn still generating on the server (resume it with GET /threads/:id/live). */
  activeTurn?: { messageId: string; userMessageId: string; startedAt: string } | null;
}

export interface ProjectDTO {
  id: string; name: string; description: string; isKnowledgeBase: boolean;
  ownerId: string; fileCount: number; readyCount: number; sizeBytes: number;
  createdAt: string; updatedAt: string; permission: 'owner' | SharePermission | 'admin';
}
export interface FolderDTO { id: string; projectId: string; parentId: string | null; name: string }
export interface FileDTO {
  id: string; projectId: string | null; folderId: string | null; name: string; ext: string; mimeType: string;
  sizeBytes: number; status: FileStatus; error: string | null; pageCount: number | null;
  summary: string | null; docType: string | null; createdAt: string;
}
export interface FileTextDTO { fileId: string; name: string; text: string; pages: { page: number; charStart: number; charEnd: number }[] }
export interface ChunkDTO { id: string; fileId: string; text: string; page: number | null; section: string | null; charStart: number; charEnd: number }

export interface GridColumnDTO { id: string; ordinal: number; title: string; prompt: string; type: GridColumnType; options: string[] | null; referenceFileId: string | null }
export interface GridRowDTO { id: string; ordinal: number; fileId: string; fileName: string }
export interface GridCellDTO {
  id: string; rowId: string; columnId: string; status: CellStatus; value: string | null; rationale: string | null;
  verdict: Verdict | null; citations: Citation[]; error: string | null;
}
export interface GridSummaryDTO { id: string; /** Phase 8 — G: null for a standalone table */ projectId: string | null; name: string; rowCount: number; columnCount: number; updatedAt: string }
export interface GridDetailDTO extends GridSummaryDTO {
  columns: GridColumnDTO[]; rows: GridRowDTO[]; cells: GridCellDTO[];
  /** files in the project not yet in the grid (for "Sync") */
  newFileCount: number;
  /** Phase 8 — G: set when only the first page of rows (and their cells) is included; load more with GET /grids/:id/rows. */
  paged?: { pageSize: number; nextCursor: string | null; totalRows: number };
}

export interface WorkflowDTO {
  id: string; name: string; description: string; category: string; definition: WorkflowDefinition;
  version: number; published: boolean; system: boolean; ownerId: string | null; updatedAt: string;
}

export interface AgentStepDTO { id: string; planStepId: string | null; ordinal: number; kind: string; label: string; output: unknown; model: string | null; durationMs: number | null; createdAt: string }
export interface AgentRunDTO {
  id: string; task: string; status: AgentRunStatus; plan: PlanStep[]; context: QueryContext;
  workflowId: string | null; threadId: string | null;
  pendingQuestion: { questionId: string; question: string; options?: string[] } | null;
  output: string | null; outputCitations: Citation[]; error: string | null;
  createdAt: string; updatedAt: string;
}
export interface AgentRunDetailDTO extends AgentRunDTO { steps: AgentStepDTO[] }

export interface SourceDTO {
  id: KnowledgeSourceId; name: string; description: string; jurisdiction: string; enabled: boolean; configured: boolean;
  /** Phase 8 — S: false when the reachability check failed (the source is then shown as unavailable). */
  reachable?: boolean; issue?: string | null;
}

export interface LibraryItemDTO { id: string; title: string; body: string; tags: string[]; published: boolean; ownerId: string; ownerName: string; useCount: number; createdAt: string; /** Phase 8 — G */ kind?: 'prompt' | 'example'; practiceAreas?: string[] }
export interface MemoryDTO { id: string; category: string; content: string; source: 'user' | 'suggested'; createdAt: string }

export interface MemberDTO { userId: string; email: string; name: string; role: WorkspaceRole; joinedAt: string }
export interface InvitationDTO { id: string; email: string; role: WorkspaceRole; createdAt: string }
export interface AuditEventDTO { id: string; action: AuditAction; userId: string | null; userEmail: string | null; resourceType: string | null; resourceId: string | null; metadata: Record<string, unknown>; ip: string | null; createdAt: string }
export interface UsageReportDTO {
  days: number;
  totals: { queries: number; inputTokens: number; outputTokens: number; activeUsers: number };
  byFeature: { feature: string; count: number }[];
  byDay: { day: string; count: number }[];
  byUser: { userId: string; email: string; count: number }[];
}

export interface Paginated<T> { items: T[]; nextCursor: string | null }
export interface ApiError { statusCode: number; message: string; details?: unknown }
