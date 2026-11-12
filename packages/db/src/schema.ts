import { sql } from 'drizzle-orm';
import {
  boolean, customType, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid, vector,
} from 'drizzle-orm/pg-core';
import type {
  AgentRunStatus, AuditAction, CellStatus, Citation, FileStatus, GridColumnType, ModelTier, OutputKind,
  PlanStep, SharePermission, Verdict, WorkflowDefinition, WorkspaceRole, WorkspaceSettings, QueryContext,
} from '@edura/shared';

/** All embeddings are stored at 1024 dims (voyage-law-2). Smaller local embeddings are zero-padded (cosine-preserving). */
export const EMBEDDING_DIMS = 1024;

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

// ───────────────────────── Identity & tenancy ─────────────────────────

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  /** false => deactivated (SCIM / admin); sessions are refused. */
  active: boolean('active').notNull().default(true),
  /** Phase 6: UI and answer language (en | de | fr | es); null = the workspace default. */
  locale: text('locale'),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('users_email_uq').on(sql`lower(${t.email})`)]);

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  region: text('region').notNull().default('us'),
  settings: jsonb('settings').$type<WorkspaceSettings>().notNull(),
  /** Per-workspace AES-256 data key, wrapped (AES-256-GCM) with MASTER_KEY_HEX. */
  wrappedDataKey: bytea('wrapped_data_key').notNull(),
  createdAt: createdAt(),
});

export const memberships = pgTable('memberships', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<WorkspaceRole>().notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })]);

/** Pending invitations (accepted on signup/login with matching email). */
export const invitations = pgTable('invitations', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role').$type<WorkspaceRole>().notNull(),
  invitedBy: uuid('invited_by').references(() => users.id),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const sessions = pgTable('sessions', {
  /** sha256 of the opaque cookie token */
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ip: text('ip'),
  userAgent: text('user_agent'),
  /** 'web' (cookie) or 'addin' (bearer token for the Word/Outlook add-ins). */
  client: text('client').$type<'web' | 'addin'>().notNull().default('web'),
  /** OIDC sign-ins only: the ID token, sent as id_token_hint when signing out at the identity provider. */
  oidcIdToken: text('oidc_id_token'),
  createdAt: createdAt(),
});

// ───────────────────────── Vault ─────────────────────────

export const projects = pgTable('projects', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Knowledge-base projects can be used as a firm source by everyone in the workspace. */
  isKnowledgeBase: boolean('is_knowledge_base').notNull().default(false),
  // Phase 7 — C: recycle bin (soft delete). Null = live.
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('projects_ws_idx').on(t.workspaceId)]);

export const folders = pgTable('folders', {
  id: id(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id'),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

export const files = pgTable('files', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** null => a loose file attached to a thread (not in a Vault project) */
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
  threadId: uuid('thread_id'),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull(),
  ext: text('ext').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  /** Storage key of the encrypted original. */
  storageKey: text('storage_key').notNull(),
  status: text('status').$type<FileStatus>().notNull().default('uploaded'),
  error: text('error'),
  pageCount: integer('page_count'),
  /** Short auto summary + detected doc type, filled after ingestion. */
  summary: text('summary'),
  docType: text('doc_type'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  // Phase 7 — C: recycle bin (soft delete). Null = live. A deleted project's files carry the project's timestamp.
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('files_project_idx').on(t.projectId), index('files_ws_idx').on(t.workspaceId)]);

export const chunks = pgTable('chunks', {
  id: id(),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id'),
  ordinal: integer('ordinal').notNull(),
  text: text('text').notNull(),
  /** Heading path / section label, e.g. "Article 12 > 12.3 Change of Control" */
  section: text('section'),
  page: integer('page'),
  charStart: integer('char_start').notNull(),
  charEnd: integer('char_end').notNull(),
  tokenCount: integer('token_count').notNull(),
  embedding: vector('embedding', { dimensions: EMBEDDING_DIMS }),
  tsv: tsvector('tsv'),
  /** Phase 6: detected language (ISO 639-1), null when unknown. */
  language: text('language'),
  /** Phase 6: the embedding model that produced `embedding`; search only compares vectors of one model. */
  embeddingModel: text('embedding_model'),
}, (t) => [
  index('chunks_file_idx').on(t.fileId),
  index('chunks_project_idx').on(t.projectId),
  index('chunks_tsv_idx').using('gin', t.tsv),
  index('chunks_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
]);

/** Full extracted text per file (for the document viewer & highlighting). */
export const fileTexts = pgTable('file_texts', {
  fileId: uuid('file_id').primaryKey().references(() => files.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  /** [{page, charStart, charEnd}] */
  pages: jsonb('pages').$type<{ page: number; charStart: number; charEnd: number }[]>().notNull().default([]),
});

// ───────────────────────── Assist (threads) ─────────────────────────

export const threads = pgTable('threads', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  title: text('title').notNull().default('New thread'),
  /** Last context used (restored in the Sources picker). */
  context: jsonb('context').$type<QueryContext>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index('threads_owner_idx').on(t.ownerId, t.updatedAt)]);

export const messages = pgTable('messages', {
  id: id(),
  threadId: uuid('thread_id').notNull().references(() => threads.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  /** Markdown with [[c:n]] citation markers (assistant) or raw prompt (user). */
  content: text('content').notNull(),
  outputKind: text('output_kind').$type<OutputKind>(),
  /** Long-form draft body (markdown) when outputKind = 'draft'. */
  draft: text('draft'),
  draftTitle: text('draft_title'),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  /** Tool calls / status steps shown in the "work" disclosure. */
  steps: jsonb('steps').$type<{ tool: string; label: string; summary?: string }[]>().notNull().default([]),
  context: jsonb('context').$type<QueryContext>(),
  model: text('model'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  agentRunId: uuid('agent_run_id'),
  createdAt: createdAt(),
}, (t) => [index('messages_thread_idx').on(t.threadId, t.createdAt)]);

// ───────────────────────── Review grids ─────────────────────────

export const grids = pgTable('grids', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** Phase 8 — G: null for a standalone review table over loose files (rows reference files directly). */
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  name: text('name').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const gridColumns = pgTable('grid_columns', {
  id: id(),
  gridId: uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  title: text('title').notNull(),
  prompt: text('prompt').notNull(),
  type: text('type').$type<GridColumnType>().notNull(),
  options: jsonb('options').$type<string[]>(),
  /** Optional reference file whose text is given as context for every row. */
  referenceFileId: uuid('reference_file_id'),
});

export const gridRows = pgTable('grid_rows', {
  id: id(),
  gridId: uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' }),
  fileId: uuid('file_id').notNull().references(() => files.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
}, (t) => [uniqueIndex('grid_rows_uq').on(t.gridId, t.fileId)]);

export const gridCells = pgTable('grid_cells', {
  id: id(),
  gridId: uuid('grid_id').notNull().references(() => grids.id, { onDelete: 'cascade' }),
  rowId: uuid('row_id').notNull().references(() => gridRows.id, { onDelete: 'cascade' }),
  columnId: uuid('column_id').notNull().references(() => gridColumns.id, { onDelete: 'cascade' }),
  status: text('status').$type<CellStatus>().notNull().default('pending'),
  value: text('value'),
  /** Short explanation / reasoning shown in the cell detail panel. */
  rationale: text('rationale'),
  verdict: text('verdict').$type<Verdict>(),
  citations: jsonb('citations').$type<Citation[]>().notNull().default([]),
  error: text('error'),
  editedBy: uuid('edited_by'),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex('grid_cells_uq').on(t.rowId, t.columnId), index('grid_cells_grid_idx').on(t.gridId)]);

// ───────────────────────── Workflows & agents ─────────────────────────

export const workflows = pgTable('workflows', {
  id: id(),
  /** null => built-in system workflow visible to all workspaces */
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').references(() => users.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default('General'),
  definition: jsonb('definition').$type<WorkflowDefinition>().notNull(),
  version: integer('version').notNull().default(1),
  published: boolean('published').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const agentRuns = pgTable('agent_runs', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id),
  threadId: uuid('thread_id').references(() => threads.id, { onDelete: 'set null' }),
  workflowId: uuid('workflow_id').references(() => workflows.id, { onDelete: 'set null' }),
  task: text('task').notNull(),
  context: jsonb('context').$type<QueryContext>().notNull(),
  inputs: jsonb('inputs').$type<Record<string, string>>().notNull().default({}),
  status: text('status').$type<AgentRunStatus>().notNull().default('planning'),
  plan: jsonb('plan').$type<PlanStep[]>().notNull().default([]),
  /** Pending question for the user (nudge). */
  pendingQuestion: jsonb('pending_question').$type<{ questionId: string; question: string; options?: string[] } | null>(),
  /** Final deliverable (markdown with [[c:n]] markers). */
  output: text('output'),
  outputCitations: jsonb('output_citations').$type<Citation[]>().notNull().default([]),
  error: text('error'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const agentSteps = pgTable('agent_steps', {
  id: id(),
  runId: uuid('run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' }),
  planStepId: text('plan_step_id'),
  ordinal: integer('ordinal').notNull(),
  kind: text('kind').notNull(), // tool | llm | question | answer | worker
  label: text('label').notNull(),
  input: jsonb('input'),
  output: jsonb('output'),
  model: text('model'),
  durationMs: integer('duration_ms'),
  createdAt: createdAt(),
}, (t) => [index('agent_steps_run_idx').on(t.runId, t.ordinal)]);

// ───────────────────────── Library, memory, sharing ─────────────────────────

export const libraryItems = pgTable('library_items', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  title: text('title').notNull(),
  body: text('body').notNull(),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  /** published => visible to the whole workspace */
  published: boolean('published').notNull().default(false),
  useCount: integer('use_count').notNull().default(0),
  /** Phase 8 — G: 'prompt' | 'example' (unified Library) and practice-area tags. */
  kind: text('kind').notNull().default('prompt'),
  practiceAreas: jsonb('practice_areas').$type<string[]>().notNull().default([]),
  createdAt: createdAt(),
});

export const memories = pgTable('memories', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  category: text('category').notNull().default('other'),
  content: text('content').notNull(),
  source: text('source').$type<'user' | 'suggested'>().notNull().default('user'),
  createdAt: createdAt(),
});

export const shares = pgTable('shares', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  // Phase 8 — P: 'custom_agent' / 'playbook' rows hold group and workspace grants (their user grants keep their own tables).
  resourceType: text('resource_type').$type<'thread' | 'project' | 'grid' | 'workflow' | 'matter' | 'contract' | 'space' | 'chronology' | 'intake_request' | 'document' | 'custom_agent' | 'playbook'>().notNull(),
  resourceId: uuid('resource_id').notNull(),
  /** Phase 8 — P: set for principal 'user' rows only; null for group / workspace grants. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  permission: text('permission').$type<SharePermission>().notNull(),
  grantedBy: uuid('granted_by').notNull().references(() => users.id),
  createdAt: createdAt(),
  // Phase 8 — P: the grantee. A trigger keeps principal_id = user_id on 'user' rows (migration 0008_phase8).
  principalType: text('principal_type').$type<'user' | 'group' | 'workspace'>().notNull().default('user'),
  principalId: uuid('principal_id'),
  /** Phase 8 — P: custom-agent level (run / view / edit / full) on 'custom_agent' rows. */
  level: text('level'),
}, (t) => [uniqueIndex('shares_uq').on(t.resourceType, t.resourceId, t.userId),
  uniqueIndex('shares_principal_uq').on(t.resourceType, t.resourceId, t.principalType, t.principalId)]); // Phase 8 — P

// ───────────────────────── Knowledge cache & audit ─────────────────────────

/** Snippets returned by public knowledge sources, persisted so citations stay resolvable. */
export const sourceSnippets = pgTable('source_snippets', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull(),
  sourceId: text('source_id').notNull(),
  title: text('title').notNull(),
  url: text('url').notNull(),
  text: text('text').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
});

export const auditEvents = pgTable('audit_events', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id'),
  action: text('action').$type<AuditAction>().notNull(),
  resourceType: text('resource_type'),
  resourceId: text('resource_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  ip: text('ip'),
  createdAt: createdAt(),
}, (t) => [index('audit_ws_time_idx').on(t.workspaceId, t.createdAt)]);

/** Per-call LLM usage for analytics & cost reporting. */
export const usageEvents = pgTable('usage_events', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id'),
  feature: text('feature').notNull(), // assist | grid | agent | workflow | improve | verify | title
  model: text('model').notNull(),
  tier: text('tier').$type<ModelTier>(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  latencyMs: real('latency_ms'),
  /** Phase 8 — M: cost attribution (null when the call had no matter context). */
  matterId: uuid('matter_id'),
  clientMatterId: uuid('client_matter_id'),
  createdAt: createdAt(),
}, (t) => [index('usage_ws_time_idx').on(t.workspaceId, t.createdAt)]);
