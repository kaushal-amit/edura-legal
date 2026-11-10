# Edura Legal: Build Contracts (Phase 1)

Every build agent codes against this document. **Do not change the files listed under "Frozen" below.** If one of them truly needs to change, finish your work and report the change you need. The lead integrates it.

## Repo layout and ownership

| Path | Owner | Notes |
|---|---|---|
| `packages/shared` | lead (frozen) | Enums, zod request schemas (`api.ts`), response DTOs (`dto.ts`), `StreamEvent` (`stream.ts`), `Citation` |
| `packages/db` | lead (frozen schema) | Drizzle `schema.ts`, `getDb()`, envelope crypto (`encryptBytes`/`decryptBytes`/`newWrappedDataKey`/`unwrapDataKey`), `loadEnv()`. Migration in `drizzle/0000_init.sql`. |
| `packages/queue` | lead (frozen) | BullMQ queues `ingest`/`grid`/`agent`, `enqueue*`, pub/sub `publish`/`subscribe`, `channel.*`, `cancelKey` |
| `packages/retrieval` + `apps/worker` | Agent R | |
| `packages/ai` + `packages/sources` | Agent A | |
| `apps/api` | Agent P | |
| `apps/web`: shell, auth, Assist, Library, Memory, Settings/Admin | Agent W1 | Owns `src/app/(app)/layout.tsx`, the sidebar, `components/ui/*` additions, `components/assist/*`, `components/doc-viewer/*` |
| `apps/web`: Vault, Review grid, Workflows, Agents | Agent W2 | Owns `src/app/(app)/vault/**`, `src/app/(app)/workflows/**`, `src/app/(app)/agents/**`, `components/vault/*`, `components/grid/*`, `components/workflows/*`, `components/agents/*` |

### Conventions

- **TypeScript:** strict, Node 24. Backend packages compile with `module: nodenext` to CommonJS, so **relative imports must end in `.js`**. Import ESM-only dependencies normally; Node 24 `require(esm)` handles them, and dynamic `await import()` is fine.
- **Dependencies:** already installed (see each `package.json`). If you truly need a new one, add it to your own package's `package.json` only, then run `pnpm install` from the repo root. Retry if the lockfile is busy. Never edit another agent's `package.json`.
- **Environment:** `.env` at repo root (see `.env.example`). Call `loadEnv()` from `@edura/db`.
- **Infrastructure:** `docker compose up -d` from the repo root gives Postgres+pgvector on **5433** and Redis on 6379. Then run `pnpm --filter @edura/db build && pnpm --filter @edura/db migrate`. Docker may still be starting. If it is not available, write code and unit tests that don't need it, and say so in your report.
- **Builds:** run `pnpm --filter <pkg> build` (dependencies build first: `pnpm --filter <pkg>... build`).
- **No Claude key yet:** `ANTHROPIC_API_KEY` may be empty. The AI package then uses a deterministic **mock provider**, so every flow must work end to end without a key.

## Model routing (packages/ai)

The tier for each kind of work, and the env var that holds the concrete model ID:

| Tier | Env var (default ID) | Used for |
|---|---|---|
| `deep` | `MODEL_DEEP` (`claude-opus-5-5`) | planning, drafting, deep analysis, agent orchestration |
| `standard` | `MODEL_STANDARD` (`claude-sonnet-5-5`) | Assist answers, grid cells, workflow LLM steps |
| `fast` | `MODEL_FAST` (`claude-haiku-5-5`) | column proposals, citation verification, titles, improve-prompt, file summaries, classification |

Workspace setting `allowedModelTiers` caps what may be used. If a tier is not allowed, fall back to the closest allowed tier.

---

## packages/retrieval (Agent R): public API

```ts
// storage: encrypts with the workspace DEK (unwrapDataKey(workspace.wrappedDataKey)) before writing
export interface Storage { put(key: string, data: Buffer): Promise<void>; get(key: string): Promise<Buffer>; delete(key: string): Promise<void> }
export function getStorage(): Storage;                       // STORAGE_DRIVER=local|s3
export function saveUpload(input: {
  workspaceId: string; userId: string; projectId?: string | null; folderId?: string | null; threadId?: string | null;
  name: string; mimeType: string; buffer: Buffer;
}): Promise<typeof files.$inferSelect>;                      // validates ext/size, encrypts, inserts files row (status 'uploaded'). Caller enqueues ingest.
export function readFileContent(fileId: string): Promise<{ name: string; mimeType: string; buffer: Buffer }>; // decrypts
export function deleteFile(fileId: string): Promise<void>;

export function parseDocument(buffer: Buffer, ext: string): Promise<{ text: string; pages: { page: number; charStart: number; charEnd: number }[]; metadata: Record<string, unknown> }>;
export function chunkText(text: string, pages: ParsedPage[], opts?: { targetTokens?: number; overlapTokens?: number }): ChunkDraft[]; // section-aware (headings, numbered clauses)
export function ingestFile(fileId: string, onStatus?: (s: FileStatus) => void): Promise<void>; // parse → file_texts → chunk → embed → chunks(+tsv); sets status; on error status 'failed' + error

export function embedTexts(texts: string[], kind: 'document' | 'query'): Promise<number[][]>; // always 1024 dims
export interface RetrievedChunk { chunkId: string; fileId: string; fileName: string; projectId: string | null; page: number | null; section: string | null; text: string; score: number }
export function hybridSearch(q: { workspaceId: string; query: string; projectIds?: string[]; fileIds?: string[]; k?: number }): Promise<RetrievedChunk[]>; // vector + FTS fused with RRF, optional rerank (Voyage if key)
export function getFileChunks(fileId: string, opts?: { limit?: number }): Promise<RetrievedChunk[]>;  // in order
export function getFileText(fileId: string): Promise<{ text: string; pages: ParsedPage[] } | null>;
```

Supported parse types: pdf (unpdf, page-aware), docx (mammoth), txt/md/html/json/xml, csv/xls/xlsx (SheetJS → markdown tables per sheet), eml (mailparser), msg (msgreader), pptx (jszip slide XML), images (tesseract OCR, optional; on failure set a clear error).

## apps/worker (Agent R)

BullMQ workers for the three queues.
- **`ingest`:** `ingestFile`, then `ai.summarizeFile(fileId)` (best-effort). Publish `{type:'file.status', fileId, status, error?}` to `channel.files(projectId)`.
- **`grid`:** for each target cell (bounded concurrency, about 4), call `ai.runGridCell`. Persist the cell, then `publish(channel.grid(gridId), {type:'grid.cell', ...})`.
- **`agent`:** `ai.planAgentRun(runId, emit)` / `ai.executeAgentRun(runId, emit)`, where `emit` publishes to `channel.agent(runId)`.

The worker also runs a retention sweeper hourly: delete threads/files older than `settings.retentionDays` when that value is greater than 0. Graceful shutdown.

## packages/sources (Agent A): public API

```ts
export interface SourceResult { title: string; url: string; text: string; citation?: string; date?: string; metadata?: Record<string, unknown> }
export interface KnowledgeSource { id: KnowledgeSourceId; name: string; description: string; jurisdiction: string; configured(): boolean; search(query: string, opts?: { limit?: number }): Promise<SourceResult[]> }
export function listSources(): KnowledgeSource[];
export function getSource(id: KnowledgeSourceId): KnowledgeSource;
```

| ID | Source | Endpoint and auth |
|---|---|---|
| `edgar` | SEC EDGAR | full-text search `efts.sec.gov/LATEST/search-index?q=` + filing fetch; `SEC_USER_AGENT` header required |
| `eurlex` | EUR-Lex | CELLAR SPARQL or the EUR-Lex search; return CELEX links |
| `courtlistener` | CourtListener | v4 search API; `COURTLISTENER_TOKEN` optional (lower rate without) |
| `ecfr` | eCFR | `ecfr.gov/api/search/v1/results` |
| `uk_legislation` | legislation.gov.uk | Atom search feed |
| `web` | Web search | Brave or Tavily when `WEB_SEARCH_API_KEY` is set; otherwise `configured()` returns false |

All sources: 10s timeout, polite rate limit, and graceful empty results on failure.

## packages/ai (Agent A): public API

```ts
export function getLLM(): LLMProvider;         // Anthropic when ANTHROPIC_API_KEY set, else MockProvider (deterministic, cites real retrieved chunks)
export function modelFor(tier: ModelTier, allowed?: ModelTier[]): string;

// Assist turn: agentic retrieval loop (tools: search_documents, search_source, read_file, propose_plan),
// streams events, persists the assistant message, verifies citations. Returns the final message id.
export function runAssistTurn(args: {
  workspaceId: string; userId: string; threadId: string; userMessageId: string; input: SendMessageInput;
  emit: (e: StreamEvent) => void; signal?: AbortSignal;
}): Promise<{ messageId: string }>;
export function improvePrompt(workspaceId: string, text: string): Promise<string>;
export function generateThreadTitle(firstMessage: string): Promise<string>;
export function summarizeFile(fileId: string): Promise<void>;     // fills files.summary + files.docType

// Review grid
export function proposeGridColumns(a: { workspaceId: string; projectId: string; fileIds?: string[]; goal?: string }): Promise<GridColumnInput[]>;
export function runGridCell(cellId: string): Promise<{ value: string | null; verdict: Verdict | null; rationale: string; citations: Citation[] }>; // loads row file + column; persists result
export function askGrid(a: { gridId: string; question: string; emit: (e: StreamEvent) => void }): Promise<void>;

// Agents & workflows
export function planAgentRun(runId: string, emit: (e: StreamEvent) => void): Promise<void>;   // sets plan + status awaiting_approval (or uses workflow steps)
export function executeAgentRun(runId: string, emit: (e: StreamEvent) => void): Promise<void>; // orchestrator-worker; parallel independent steps; may pause awaiting_input; writes agent_steps + output
export function draftWorkflow(description: string): Promise<WorkflowDefinition>;
export const SYSTEM_WORKFLOWS: Array<{ name: string; description: string; category: string; definition: WorkflowDefinition }>; // ≥8 legal workflows (NDA review, MSA issues list, due-diligence grid, contract summary, memo drafting, deposition outline, regulatory change memo, client alert)

// Export
export function markdownToDocx(a: { title: string; markdown: string; citations: Citation[]; includeCitations: boolean }): Promise<Buffer>;
```

**Citation rules:**
- The model may cite only items returned by tools in the current run. Each tool result carries citable IDs, and the model writes `[[c:n]]` markers.
- After generation, the post-processor maps the markers to `Citation` objects and strips markers that point to nothing.
- A `fast`-tier check marks each citation `verified`, `partial`, or `unsupported`.
- Source snippets are persisted in `source_snippets` so their citations can still be resolved later.

**Memory:** inject the user's `memories` into system prompts when `settings.memoryEnabled` is true.
**Usage:** log every LLM call to `usage_events`.
**Audit:** API owns user actions; AI writes `agent.step` events.

---

## apps/api (Agent P): HTTP contract

- **Framework:** NestJS 11 on Express. Global prefix `/api`, port `API_PORT` (4000). CORS for `WEB_ORIGIN` with credentials.
- **Validation:** request bodies validated with the zod schemas from `@edura/shared` (a ZodValidationPipe).
- **Responses:** shapes from `@edura/shared` `dto.ts`.
- **Errors:** `{statusCode, message}`.
- **Auth:** an opaque session token in an httpOnly cookie `edura_session` (SameSite=Lax, 30-day expiry). The DB stores sha256(token) in `sessions`. Passwords are hashed with bcryptjs. Every route except the auth routes needs a session.
- **RBAC:**
  - viewer: read-only
  - member: create own resources
  - admin and owner: the admin routes and full access to all workspace resources
- **Resource access:** owner, or a `shares` row, or admin.
- **Ethics:** the IP allow-list in settings is enforced (when non-empty) by a global guard.
- **SSE:**
  - Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`.
  - Write `data: <json>\n\n` per event and a heartbeat comment every 15s.
  - On client close: abort the turn and unsubscribe from Redis.
- **Audit:** every mutating route writes an `audit_events` row (action names in `AUDIT_ACTIONS`).

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | /auth/signup | SignupSchema | MeDTO (+cookie). Creates the user, a workspace (owner role, `DEFAULT_WORKSPACE_SETTINGS`, `newWrappedDataKey()`), and seeds nothing else. If a pending invitation matches the email, the user joins that workspace instead (workspaceName is ignored). |
| POST | /auth/login | LoginSchema | MeDTO (+cookie) |
| POST | /auth/logout | | 204 |
| GET | /auth/me | | MeDTO |
| GET | /threads | `?q=` | ThreadSummaryDTO[] (own + shared, by updatedAt desc) |
| POST | /threads | CreateThreadSchema | ThreadDetailDTO |
| GET | /threads/:id | | ThreadDetailDTO |
| PATCH | /threads/:id | `{title}` | ThreadSummaryDTO |
| DELETE | /threads/:id | | 204 |
| POST | /threads/:id/messages | SendMessageSchema | **SSE** StreamEvents. Persists the user message, calls `ai.runAssistTurn`, sets the title on the first turn. |
| POST | /threads/:id/files | multipart `files` | FileDTO[] (loose thread files, enqueue ingest) |
| GET | /threads/:id/export | `?messageId=&citations=1` | .docx download (latest assistant message by default; uses the draft if present) |
| POST | /threads/:id/share | ShareSchema | 204 (403 if sharing is disabled) |
| POST | /assist/improve | ImprovePromptSchema | `{content}` |
| GET | /projects | | ProjectDTO[] |
| POST | /projects | CreateProjectSchema | ProjectDTO |
| GET/PATCH/DELETE | /projects/:id | | ProjectDTO / 204 |
| GET | /projects/:id/folders | | FolderDTO[] |
| POST | /projects/:id/folders | CreateFolderSchema | FolderDTO |
| GET | /projects/:id/files | `?folderId=&q=` | FileDTO[] |
| POST | /projects/:id/files | multipart `files` (+ optional `folderId`) | FileDTO[] (enqueue ingest each) |
| GET | /projects/:id/events | | **SSE** of `{type:'file.status',...}` from `channel.files` |
| POST | /projects/:id/share | ShareSchema | 204 |
| GET | /files/:id | | FileDTO |
| GET | /files/:id/text | | FileTextDTO |
| GET | /files/:id/chunks/:chunkId | | ChunkDTO |
| GET | /files/:id/content | | original bytes (download, audited; blocked for viewers if `blockDownloadsForViewers`) |
| DELETE | /files/:id | | 204 |
| GET | /projects/:id/grids | | GridSummaryDTO[] |
| POST | /grids/propose-columns | ProposeColumnsSchema | GridColumnInput[] |
| POST | /grids | CreateGridSchema | GridDetailDTO. Rows = files, columns = given or proposed. Creates pending cells and enqueues a grid run. |
| GET | /grids/:id | | GridDetailDTO |
| DELETE | /grids/:id | | 204 |
| POST | /grids/:id/columns | AddColumnSchema | GridDetailDTO (new pending cells + enqueue) |
| PATCH | /grids/:id/columns/:colId | partial GridColumnInput | GridDetailDTO (resets that column's cells to pending + enqueue) |
| DELETE | /grids/:id/columns/:colId | | GridDetailDTO |
| POST | /grids/:id/run | `{cellIds?}` | 202 |
| GET | /grids/:id/stream | | **SSE** of `grid.cell` events |
| PATCH | /grids/:id/cells/:cellId | EditCellSchema | GridCellDTO (status 'edited') |
| POST | /grids/:id/cells/:cellId/rerun | | 202 |
| POST | /grids/:id/sync | | GridDetailDTO (adds ready project files not yet in the grid as rows + enqueue) |
| POST | /grids/:id/ask | GridAskSchema | **SSE** |
| GET | /grids/:id/export | `?format=csv\|xlsx` | download |
| POST | /grids/:id/publish-workflow | `{name, description}` | WorkflowDTO (definition: a single grid step with these columns) |
| GET | /workflows | | WorkflowDTO[] (system + workspace; unpublished visible to owner/admin only) |
| POST | /workflows | CreateWorkflowSchema | WorkflowDTO |
| GET/PATCH/DELETE | /workflows/:id | | WorkflowDTO / 204 (system workflows are read-only) |
| POST | /workflows/draft | DraftWorkflowSchema | WorkflowDefinition |
| POST | /workflows/:id/publish | | WorkflowDTO |
| POST | /workflows/:id/run | RunWorkflowSchema | `{runId}` (creates an agent_run with workflowId and enqueues `plan`) |
| POST | /agents/runs | StartAgentSchema | `{runId}` (enqueue `plan`) |
| GET | /agents/runs | | AgentRunDTO[] (own, newest first) |
| GET | /agents/runs/:id | | AgentRunDetailDTO |
| GET | /agents/runs/:id/stream | | **SSE** from `channel.agent` |
| POST | /agents/runs/:id/approve | ApprovePlanSchema | 202 (saves the edited plan, status running, enqueue `execute`) |
| POST | /agents/runs/:id/answer | AnswerQuestionSchema | 202 (store the answer as an agent_step kind 'answer', clear pendingQuestion, enqueue `resume`) |
| POST | /agents/runs/:id/cancel | | 202 (set `cancelKey` in Redis + status cancelled) |
| GET | /agents/runs/:id/export | | .docx of the output |
| GET | /sources | | SourceDTO[] |
| POST | /sources/:id/search | `{query}` | SourceResult[] |
| GET | /library | `?q=&tag=` | LibraryItemDTO[] (own + published) |
| POST | /library | CreateLibraryItemSchema | LibraryItemDTO |
| DELETE | /library/:id | | 204 |
| POST | /library/import | multipart `file` (CSV: title,body,tags) | `{imported:number}` (max 500 rows) |
| POST | /library/:id/use | | 204 (useCount++) |
| GET | /memories | | MemoryDTO[] |
| POST | /memories | UpsertMemorySchema | MemoryDTO |
| PATCH | /memories/:id | UpsertMemorySchema | MemoryDTO |
| DELETE | /memories/:id | | 204 |
| GET | /admin/members | | `{members: MemberDTO[], invitations: InvitationDTO[]}` |
| POST | /admin/invitations | InviteMemberSchema | InvitationDTO |
| DELETE | /admin/invitations/:id | | 204 |
| PATCH | /admin/members/:userId | UpdateMemberSchema | MemberDTO (the last owner can't be demoted) |
| DELETE | /admin/members/:userId | | 204 |
| GET | /admin/settings | | WorkspaceSettings |
| PUT | /admin/settings | WorkspaceSettingsSchema | WorkspaceSettings |
| GET | /admin/audit | `?action=&userId=&cursor=&limit=50` | Paginated<AuditEventDTO> |
| GET | /admin/usage | `?days=30` | UsageReportDTO |
| GET | /health | | `{ok:true, db, redis, llm:'anthropic'\|'mock'}` |

On boot, the API upserts `ai.SYSTEM_WORKFLOWS` into `workflows` with `workspaceId=null`, matching on name.

---

## apps/web (W1, W2): UX contract

- **Stack:** Next.js 15 App Router. React Query for data. `lib/api.ts` (`api.get/post/...`, `streamEvents()` for SSE). Primitives in `@/components/ui`. Tokens in `globals.css`: Tailwind classes such as `bg-surface`, `text-fg-muted`, `border-border`, `bg-accent`, `font-display`.
- **Theme:** light and dark via `document.documentElement.dataset.theme` and localStorage `edura-theme`.
- **Routes:** `(auth)/login`, `(auth)/signup`, and the `(app)` group with a persistent layout:
  - **Left rail (W1), 240px, collapsible:** logo wordmark "Edura" in serif, **New thread** button, nav (Assist `/`, Vault `/vault`, Workflows `/workflows`, Agents `/agents`, Library `/library`), Recents (threads), and at the bottom Settings `/settings`, theme toggle, and user menu. A mock-LLM banner shows when `me.mockLlm` is true.
  - `/`: Assist home. Serif greeting, large prompt box (`components/assist/PromptBox`), suggested workflow cards.
  - `/t/[threadId]`: thread view. Messages; assistant markdown with citation chips (`[[c:n]]` rendered as superscript chips, coloured by verification); a collapsible "Work" disclosure of tool steps; plan cards; a draft card that opens the **DraftEditor** (Tiptap, right side, export .docx); and the **SourcePanel** (right drawer: file text with the cited quote highlighted and scrolled into view, or a source snippet with an external link; plus a list of all sources used).
  - **PromptBox (W1, reused by W2):** autosizing textarea; **Sources** popover (knowledge sources with checkboxes, max 5; Vault projects, max 2; specific files); Attach (upload loose files); Library insert; **Improve**; mode menu (Auto/Answer/Draft/Plan); model tier menu; Enter to send, Shift+Enter for a newline. Export it from `components/assist/PromptBox.tsx` with props `{ onSubmit(input: SendMessageInput), defaultContext?, placeholder?, compact? }`.
  - `/library`, `/settings` (Profile, Memory, and for admins Members, Workspace settings, Audit log, Usage).
  - **W2:**
    - `/vault` (project cards plus a create dialog)
    - `/vault/[projectId]`, with tabs:
      - **Files:** dropzone upload with live status from `/projects/:id/events`; folders; file detail drawer with summary and text viewer.
      - **Review grids:** list.
      - **Ask:** a PromptBox scoped to the project; on submit it creates a thread and navigates to `/t/:id`.
    - `/vault/[projectId]/grids/[gridId]`: virtualized review grid.
      - Sticky doc column; a column header menu for edit, rerun, or delete.
      - Add-column dialog, with "Suggest columns" calling propose-columns.
      - Cells show value plus a verdict chip, with live updates via `/grids/:id/stream`.
      - Clicking a cell opens a detail drawer: rationale, citations (opens the shared SourcePanel), edit, and rerun.
      - Toolbar: Sync (new files badge), Export CSV/XLSX, Ask the grid (SSE answer panel), Publish as workflow.
    - `/workflows`: gallery grouped by category, with search.
      - Workflow detail and run dialog: inputs, files, project.
      - Builder `/workflows/new` and `/workflows/[id]/edit`: describe → AI draft → step list editor (add, reorder, edit typed steps), model tier, publish.
    - `/agents`: run list, and a "New agent task" PromptBox.
    - `/agents/[runId]`, the three-pane run view:
      - **Centre:** task, the plan card (editable before approval, then Approve/Cancel), live step log, nudge question card with answer input, and the final output (markdown + citations, Export .docx).
      - **Right panel:** Progress checklist, Context (sources and files used), Properties (model, workflow).
- **Shared components:** W1 exports `components/doc-viewer/SourcePanel.tsx` with props `{ citation: Citation | null; citations?: Citation[]; onClose(): void }`, and `components/assist/Markdown.tsx` with props `{ content: string; citations: Citation[]; onCite(c: Citation): void }`. W2 imports both and may build them against these signatures before W1 finishes.

The UI must look polished: calm density, 13–14px UI text, serif page titles, skeleton loaders, empty states, keyboard focus states, responsive down to 1024px, and a usable mobile layout for the thread view.
