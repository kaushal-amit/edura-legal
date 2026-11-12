# Edura Legal: Feature Parity Audit

**Date:** 2026-11-12. **Method:** every row was checked against code (controllers under `apps/api/src`, pages and components under `apps/web/src`, logic in `packages/*` and `apps/worker`). The docs' own claims were not trusted. A feature counts as Implemented only when a route or page and the core logic both exist. No stub, "coming soon" or TODO marker was found in the source (`grep` over `apps` and `packages`; all hits were false positives such as `todo` task status or `markdownToDocx`). The gaps below are therefore missing code, not placeholders.

**Reference set:** `docs/research/01-product-inventory.md`, `08-harvey-refresh-platform.md`, `08-harvey-refresh-apps-premium.md`, `08-harvey-refresh-changelog.md`. Out of scope per `docs/08-phase7-gap-analysis.md` section 1: licensed partner content, proprietary models and benchmarks, vendor integrations that need vendor accounts (iManage, NetDocuments, PacerPro, Ansarada, Ironclad, Aderant, Box, Intapp, Microsoft 365 Copilot, Teams chat search), native mobile apps, audio transcription and DICOM, DeepL.

**Path shorthand:** `API` = `apps/api/src`, `WEB` = `apps/web/src`, `AI` = `packages/ai/src`, `SH` = `packages/shared/src`, `DB` = `packages/db/src`.

**Statuses:** Implemented = route/page and working logic exist. Partial = exists but narrower than the reference capability (the notes say how). Missing = no code. Out of scope = excluded by the gap analysis.

---

## 1. Capability table

### 1.1 Assistant

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Cited chat over files, Vault projects and public sources (agentic retrieval loop, streaming) | Implemented | `AI/assist/index.ts`, `assist/loop.ts`, `assist/tools.ts` (`search_documents`, `read_file`, `search_source`); `API/threads/threads.controller.ts`; `WEB/app/(app)/t/[threadId]` | Hybrid semantic + keyword search (`packages/retrieval/src/search.ts`). |
| Thread planning: plan preview, edit, approve, then run | Implemented | `AI/assist/loop.ts` (`propose_plan`), `AI/agents/plan.ts`, `API/agents/agents.controller.ts` (`runs/:id/approve`), `WEB/components/agents/PlanCard.tsx` | Adjacent independent steps run in parallel (`AI/agents/index.ts:154,725`), capped at 4 workers (`SH/modules/agent-builder.ts`, `CUSTOM_AGENT_MAX_WORKERS`). No tracking of several separate tasks inside one thread. |
| Nudges: agent asks the user mid-run, then continues | Implemented | `WEB/components/agents/QuestionCard.tsx`, `API/agents/agents.controller.ts` (`runs/:id/answer`), `SH/modules/agent-builder.ts` (`nudges.requiredInputs`, `confirmBefore`) | |
| Typing-time suggestion of a matching custom agent | Implemented | `WEB/components/assist/PromptBox.tsx:416-575`, `API/agent-builder/agent-builder.controller.ts` (`POST suggest`) | |
| Typing-time suggestion of sources to attach (Vaults, tables, connectors) and of existing workflows | Missing | n/a | Suggestions cover custom agents only. |
| Deep Analysis (planned multi-step research with report) | Implemented | `API/research/research.controller.ts` (plan, edit plan, approve, replan, cancel, export, to-thread), `AI/research/run.ts`, `WEB/app/(app)/research` | Uses public sources and Vault projects. Not available as a step inside Workflows (`SH/api.ts:62-69` step types are input, retrieve, llm, grid, checkpoint, draft). |
| Model selector (Auto default, admin-limited list, recorded per message) | Implemented | `AI/assist-p7/features.ts`, `AI/assist-p7/settings.ts` (`resolveAssistModel`), `WEB/components/assist-p7/PromptExtras.tsx`, `API/assist-p7/assist-p7.controller.ts` | Single vendor: Anthropic only (`AI/llm/index.ts:15-21`); fast / standard / deep tiers. Not exposed in the Word add-in. |
| Voice dictation | Partial | `WEB/components/pwa/useDictation.ts` (browser Web Speech API), used in `PromptBox.tsx` | Depends on browser support and sends audio to the browser vendor. Not in the add-ins. No server-side transcription (out of scope). |
| @-mention files, Vault projects, knowledge sources and custom agents | Implemented | `WEB/components/assist-p7/PromptExtras.tsx:184-196`, `PromptBox.tsx` (agent mention), `SH/modules/agent-builder.ts` (`CUSTOM_AGENT_MENTION_RE`) | |
| Multi-source queries (up to 5 sources) | Implemented | `SH/enums.ts:34-35` (`MAX_KNOWLEDGE_SOURCES_PER_QUERY = 5`, `MAX_PROJECTS_PER_QUERY = 2`) | |
| Saved per-source filters with a default | Implemented | `API/assist-p7/assist-p7.controller.ts` (`source-filters`), `AI/assist-p7/settings.ts` (`resolveSourceFilters`), `WEB/components/assist-p7/SourceFiltersDialog.tsx` | |
| Web search with confidentiality notice and admin toggle | Implemented | `WEB/components/assist-p7/PromptExtras.tsx:168-172`, `packages/sources/src/web.ts` (Brave or Tavily), `AI/assist/index.ts` (feature gate `web_search`) | Needs `WEB_SEARCH_API_KEY`. No "shaped" preferred-source controls and no alternative provider switch in the UI. |
| Improve-prompt button | Partial | `API/assist/assist.controller.ts` (`POST improve`) | Assist only. Not offered on review-table questions or in other surfaces. |
| Library of shared prompts; admin CSV bulk upload | Partial | `API/library/library.controller.ts` (`import` via papaparse), `WEB/app/(app)/library` | Text prompts only (`SH/api.ts:104-109`: title, body, tags, published). No unified library of workflows, agents, playbooks, examples; no practice-area taxonomy; no template upload for document generation. |
| Writing styles (personal and shared) applied to drafting | Implemented | `API/assist-p7/assist-p7.controller.ts` (`writing-styles`), `AI/assist-p7/settings.ts`, `WEB/app/(app)/assist/styles` | Not applied in Word add-in (no `styleId` anywhere under `WEB/components/addin`). |
| Drafts workspace with several named drafts, email layout, save to Vault, open as collaborative doc | Implemented | `API/assist-p7/drafts.controller.ts`, `WEB/components/assist-p7/DraftsPanel.tsx` | Opening as a collaborative document goes through `/documents/import`. |
| Generate .xlsx, .pptx, .pdf, .docx from an answer, draft, grid or agent run | Implemented | `API/files-p7/exports-p7.controller.ts`, `AI/files-p7.ts` (`generateXlsx`, `generatePptx`, `generatePdf`), `WEB/components/files-p7/ExportMenu.tsx` | Generated from markdown. PDF uses WinAnsi only (`AI/files-p7.ts:220`), so non-Latin text is degraded. |
| Edit existing .pptx, .xlsx, .pdf, or .docx keeping its formatting (outside Word add-in) | Missing | n/a | Only translation (`translateDocx`) and contract redlines (`AI/contracts/redline-docx.ts`) rewrite an existing .docx. |
| Read Excel with formulas and cell-level citations (`Sheet1!B12`) | Implemented | `packages/retrieval/src/parse-office.ts`, `parse.ts:175` | |
| Read Word tracked changes and comments | Implemented | `packages/retrieval/src/parse-office.ts` (`extractDocxAnnotated`) | |
| Detect tracked changes in uploaded PDFs | Missing | n/a | |
| Understand charts, diagrams and tables inside images | Missing | `packages/retrieval/src/parse.ts:249-267` | Images get Tesseract OCR (`eng` only), no vision model. |
| Scanned (image-only) PDFs | Partial | `API/scans/scans.controller.ts` (phone photos to searchable PDF), `packages/retrieval/src/ingest.ts:36-45` | An uploaded image-only PDF fails ingest with "OCR for PDFs is not supported yet". |
| Password-protected files; PST mailboxes; GIF; legacy .doc and .ppt | Missing | `SH/enums.ts:39-42` (`SUPPORTED_EXTENSIONS` has no `doc`, `ppt`, `pst`, `gif`) | Supported: pdf, docx, rtf, txt, md, html, json, xml, eml, msg, xlsx, xls, csv, pptx, png, jpg, jpeg, tiff. |
| Per-file 500 MB and 100,000 files per Vault | Implemented | `SH/enums.ts:36-37` | No 100 GB per-Vault cap. |
| Translate pasted text or a file, formatting kept for .docx, never silent | Implemented | `API/assist-p7/translate.controller.ts`, `AI/assist-p7`, `WEB/app/(app)/translate` | Uses Claude. Non-.docx inputs come back as a plain .docx. |
| UI localisation | Partial | `WEB/messages/{en,de,fr,es}.json` (973 keys each, in sync) | 4 languages (no Italian or Portuguese). Only 57 of 257 `.tsx` files use `useTranslations`; research, intake, chronologies, agents, watch, documents, insights, quality and others are English-only. |
| Global search (Ctrl/Cmd+K) | Implemented | `API/assist-p7/search.controller.ts`, `WEB/components/search/CommandPalette.tsx` | |
| In-app help guide that cites help articles | Implemented | `API/assist-p7/assist-p7.controller.ts` (`help`), `AI/assist-p7/help.ts`, `apps/web/help/*.md` (11 articles) | |
| Save answers to Vault, export threads, share threads | Implemented | `API/threads/threads.controller.ts` (`export`, `share`), `drafts/:id/save-to-vault` | |
| Export formatting controls (font, spacing, margins, alignment) | Missing | `AI/docx.ts:216` (fixed Calibri 11) | |
| Share with groups, whole workspace, or external parties | Missing | `DB/schema.ts:321-330` (`shares.userId` only), `SH/api.ts:116` (`ShareSchema` takes an email) | Per-user shares only. External access only via Space guests. |
| Agentic search across a DMS | Partial | `API/dms/dms-live.controller.ts:169` (search then import), `WEB/components/integrations/DmsSearchSource.tsx` | User-driven keyword search plus import. No model-planned search, no result narrowing loop. Google Drive and SharePoint only (`SH/modules/dms.ts:4`). |
| Review tables usable as a source in Assist | Partial | `API/grids/grids.controller.ts` (`grids/:id/ask`), `WEB/components/grid/AskGridPanel.tsx` | Ask works inside the grid. `QueryContext` has no grid ids (`SH/api.ts:16-20`), so a table cannot be attached to a thread. |
| Citations that show the passage beside the claim, with verification | Implemented | `AI/citations.ts`, `AI/verify.ts`, `WEB/components/doc-viewer/SourcePanel.tsx` | |
| Ask-by-email (send a question, get an in-thread reply) | Missing | `API/channels/email-inbound.controller.ts` | Inbound email creates intake requests or task comments only, never an Assist turn. Slack and Teams Q&A exist. |
| Usage and Query History APIs | Partial | `API/vault-p7/exports.controller.ts` (CSV audit, usage, query history), `API/public-api/v1-data.controller.ts` (`events`) | No dedicated usage or query-history API. |

### 1.2 Vault and review tables

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Projects, folders, upload, preview, extraction, hybrid search | Implemented | `API/projects/projects.controller.ts`, `API/files/files.controller.ts`, `WEB/app/(app)/vault`, `WEB/components/vault` | |
| Folder upload preserving structure | Implemented | `API/vault-p7/project-p7.controller.ts` (`upload-tree`) | |
| DMS sync (one-way, scheduled, live notifications) | Implemented | `API/dms/dms.controller.ts`, `dms-live.controller.ts`, `apps/worker/src/handlers/dms.ts` | Google Drive and SharePoint only. iManage, NetDocuments, Box, Ironclad, Ansarada, PacerPro are Out of scope. |
| Recycle bin (30-day restore, early purge) | Implemented | `API/vault-p7/recycle.controller.ts`, `WEB/app/(app)/vault/recycle`, `packages/retrieval/src/recycle.ts` | |
| File-log CSV export and per-file audit trail | Implemented | `API/vault-p7/project-p7.controller.ts` (`file-log.csv`, `file-audit.csv`, `files/:id/audit`) | |
| Retention per matter or project, admin retention page with deletion preview | Implemented | `API/vault-p7/governance.controller.ts` (`retention`), `apps/worker/src/retention.ts`, `vault-p7.ts` | |
| Email alerts for retention deadlines, sharing, row assignment | Partial | `apps/worker/src/handlers/channels.ts:244` (`sendTaskEmails`) | Email goes out for task notifications and intake updates only. In-app notifications for the rest. Default email transport is `log` (stores only) (`AI/modules/channels.ts:247-259`). |
| Vault to knowledge base conversion; transfer ownership | Implemented | `API/vault-p7/project-p7.controller.ts` (`convert`, `transfer`) | |
| View-only restrictions (no download, duplicate, or prompt visibility) | Implemented | `API/vault-p7/project-p7.controller.ts` (`controls`), `API/files/files.controller.ts:45-47` | |
| Agentic Vault search (attach a whole Vault, no file picking) | Implemented | `AI/assist/tools.ts` (`search_documents` over `projectIds`) | |
| Agentic Vault organisation (reorganise files by plain-language instruction) | Missing | n/a | |
| Review table column types (text, yes/no, date, number, currency, classify, list, duration, verbatim, manual) with type suggestion | Implemented | `SH/enums.ts:15`, `AI/grid-p7.ts:164` (`suggestColumnType`), `API/grids/grids-p7.controller.ts` (`suggest-type`) | No per-column answer language. |
| Conditional columns, table instructions, reference file per column, manual-input columns | Implemented | `AI/grid-p7-core.ts` (`columnLevels`, `p7CellContext`), `DB/schema-phase7-b.ts` (`gridSettings`, `gridColumnConfigs`), `WEB/components/grid-p7/ColumnContext.tsx` | Dependency cycles rejected (`DependencyCycleError`). |
| Cell reasoning and sentence citations, inline edit, single-cell re-run | Implemented | `API/grids/grids.controller.ts` (`cells/:cellId`, `rerun`), `WEB/components/grid/CellPanel.tsx`, `SourceOverlay.tsx` | |
| Cell verify, comments (threaded), colour flags, lock; verified/locked cells kept on re-run | Implemented | `API/grids/grids-p7.controller.ts` (`cells/:cellId/mark`, `comments`), `AI/grid-p7.ts:149` (`protectedCellIds`) | |
| Multi-select bulk verify, lock, flag, re-run | Implemented | `API/grids/grids-p7.controller.ts` (`cells/bulk`), `WEB/components/grid-p7/BulkBar.tsx` | |
| Rows: assign reviewer, star, filter; file groups (email + attachments) | Implemented | `DB/schema-phase7-b.ts` (`gridRowMeta`, `gridRowFiles`), `API/grids/grids-p7.controller.ts` (`rows/update`, `rows/:rowId/group`) | Folder-to-group auto-conversion not found. |
| Grids home with filters, starring, shared-with-me | Implemented | `API/grids/grids-p7.controller.ts` (`GET grids`, `star`), `WEB/app/(app)/grids` | |
| Guided creation: columns proposed from a plain-language goal | Implemented | `API/grids/grids.controller.ts` (`propose-columns`), `WEB/components/grid/NewGridDialog.tsx` | Assist does not nudge or pre-fill a table from a thread. |
| Tables built outside a Vault (loose files), from knowledge bases or sandbox vaults | Partial | `DB/schema.ts:202` (`grids.projectId` not null) | Grids require a project. A knowledge base is a project, so that case works; independent tables from loose files do not. |
| Review table sync (flag new files, add rows, run) | Implemented | `API/grids/grids.controller.ts` (`grids/:id/sync`) | |
| Natural-language agent actions on a table (plan, confirm, apply) | Partial | `API/grids/grids-p7.controller.ts` (`actions/plan`, `apply`, `discard`), `SH/modules/grid-p7.ts:178-191`, `WEB/components/grid-p7/TableActionsPanel.tsx` | Ops: add/remove/revise column, reclassify, bulk edit, add/remove rows by criteria, flag, assign. Missing: change a column's model, import columns or rows from CSV or load file, web search, group related docs. |
| Publish a table as a reusable workflow | Implemented | `API/grids/grids.controller.ts` (`publish-workflow`) | |
| Table export with source-snippet column; background export with notice | Implemented | `AI/exports-p7.ts`, `apps/worker/src/handlers/exports.ts`, `API/grids/grids-p7.controller.ts` (`exports`) | Notification is in-app (`grid.export_ready`). |
| Review table API (get, add row, run, poll) | Partial | `API/public-api/v1-review.controller.ts` (`GET projects/:id/grids`, `POST grids`, `GET grids/:id`) | No add-row, run, per-cell edit, or file-group endpoints. |
| Tables of 10,000+ files with paged loading | Partial | `SH/enums.ts:37` | Per-project cap 100,000 files. No documented per-table cap or paged grid loading (`API/grids/grids.controller.ts` returns whole grid detail). Not load-tested here. |
| Pre-built review workflows | Partial | `AI/workflows.ts` (9 system workflows: NDA review, MSA issues list, diligence grid, contract summary, research memo, deposition outline, regulatory memo, client alert, lease abstract) | Harvey lists a larger library. |

### 1.3 Workflows, Agents, Agent Builder

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Block-based workflow builder; draft from a description | Implemented | `API/workflows/workflows.controller.ts` (`draft`), `SH/api.ts:62-69`, `WEB/app/(app)/workflows` | Six step types. No logic or branching block, no file-output block, no optional/skippable steps. |
| Custom Agent Builder: instructions, input fields, embedded knowledge, output template, nudges, parallel per-document runs | Implemented | `API/agent-builder/agent-builder.controller.ts`, `SH/modules/agent-builder.ts`, `AI/agent-builder/plan.ts`, `WEB/app/(app)/agents/builder` | Embedded knowledge: Vault projects, files, public sources, playbooks. Not review tables, DMS files, or connectors by default. Max 40 docs per map step. |
| Conversational editing of an agent ("Magic Builder"); auto-recommendations to improve it | Partial | `API/agent-builder/agent-builder.controller.ts` (`POST suggest`), `AI/agent-builder/suggest.ts` | `suggest` matches an existing agent to a prompt; it does not edit one conversationally. No "improve this agent" action found. |
| Sharing levels Run / View / Edit / Full; versions, restore, duplicate, export | Implemented | `SH/modules/agent-builder.ts:8-9`, `API/agent-builder/agent-builder.controller.ts` (`shares`, `versions`, `export`) | Shares are by email only (`ShareCustomAgentSchema`), no group sharing. |
| Publish approval workflow with admin queue and CSV export | Implemented | `API/agent-builder/agent-builder.controller.ts` (`approvals`, `approvals/export.csv`), `WEB/components/settings/AgentApprovalsSection.tsx` | |
| Admin export of all agents (owner, sharing, last run, embedded files) | Implemented | `API/admin-p7/agents-export.controller.ts` | |
| Scheduled agents (cron, preview, run now, failure/success notices, auto-approve) | Implemented | `API/schedules/schedules.controller.ts`, `apps/worker/src/handlers/schedules.ts:49-92`, `WEB/app/(app)/agents/schedules` | Run retry policy not found. |
| Agent output as Word/Excel/PowerPoint/PDF | Partial | `API/agents/agents.controller.ts` (`export`), `API/files-p7/exports-p7.controller.ts` (`agent_run` source) | Final deliverable is markdown rendered to docx/xlsx/pptx/pdf. Agents cannot edit files in Vault in place. |
| Step-level audit log; every claim cited; step log UI | Implemented | `WEB/components/agents/StepLog.tsx`, `DB/schema-phase2.ts` (`agentSteps`) | |
| Agents in Word and Outlook | Partial | `API/addin/addin.controller.ts` (`word/agents`, `word/agents/:id/run`), `WEB/components/addin/WordAgentsTab.tsx` | Word runs custom agents. Outlook has summarise, draft reply, save, triage but cannot run custom agents. |
| Mobile Agents tab | Out of scope | | PWA covers the same pages. |

### 1.4 Knowledge and research

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Public sources: EDGAR, EUR-Lex, CourtListener (US case law), eCFR, UK legislation, web | Implemented | `packages/sources/src/index.ts`, `SH/enums.ts:31` | Six sources. Reachability probe (`sourceHealth`). `legislation.gov.uk` currently answers bots with an empty 202, so searches return nothing (`packages/sources/src/index.ts` comment above `HEALTH_URLS`). |
| Licensed partner sources (LexisNexis, Wolters Kluwer, Octus, Tirant, SCC, Lovdata, Djøf, etc.) | Out of scope | | |
| Admin toggles to enable or disable knowledge sources | Implemented | `SH/api.ts:124` (`enabledSources`), `API/sources/sources.controller.ts`, `WEB/components/settings` | |
| Vault knowledge bases (precedents, templates, playbooks) | Implemented | `DB/schema.ts` (`projects.isKnowledgeBase`), `API/common/access.service.ts:90` | Daily folder sync via DMS sync. |
| US case law graph with citation relationships and treatment; cite-checking | Partial | `AI/citator/*`, `API/citator/citator.controller.ts`, `AI/graph/*`, `API/graph/graph.controller.ts` | Built on CourtListener's public citation data (not licensed 8M-opinion coverage). Treatment is AI-assessed from the citing passage only (`AI/citator/treatment.ts:1-5`). No runtime viability check. |
| Research agent with plan, approval, replan, report export | Implemented | `API/research/research.controller.ts`, `WEB/app/(app)/research` | See Deep Analysis. |
| Knowledge graph of the firm's own matters and precedent | Implemented | `API/graph/graph.controller.ts`, `WEB/app/(app)/graph` | Goes beyond the reference. |
| Evaluation harness (benchmarks of the product's own answers) | Implemented | `API/evals/evals.controller.ts`, `AI/evals/*`, `WEB/app/(app)/quality` | Edura's own LAB-like tool. |
| Custom MCP connectors, admin-governed (allowed tools, confirm-before-run, audit) | Implemented | `API/connectors/connectors.controller.ts`, `AI/connectors/{client,tools,agent-loop,ssrf}.ts`, `DB/schema-phase2.ts:361-382` | Streamable-HTTP servers with a single Authorization header (no OAuth flow). Workspace-wide only: no per-user or per-group enablement. No tool-description pinning or hidden-character sanitising of results. Assist cannot run confirm-required tools (`AI/connectors/tools.ts:180-194`); agents can. |
| Connector library of pre-reviewed partner connectors (about 54) | Out of scope | | Needs vendor accounts. |
| MCP policy engine outside the model (allow, deny, pause) | Partial | `AI/connectors/agent-loop.ts`, `AI/connectors/tools.ts:149` | Per-tool allow list and confirmation exist, with SSRF guard. No rule engine on call history or information flow. |

### 1.5 Contract review and playbooks

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Playbooks with rules: standard position, ordered fallbacks, unacceptable deviations, guidance, absence acceptable | Implemented | `SH/modules/playbook-p7.ts:62-98`, `API/contracts/playbooks.controller.ts`, `playbook-p7.controller.ts` | |
| Review parameters: party, whose paper, round, strictness, precedents | Implemented | `SH/modules/playbook-p7.ts:18-40`, `API/contracts/contract-review-p7.controller.ts` | |
| Review modes: full and redline-only; per-rule streaming; follow-up (change position, re-run); accept some then re-run rest | Implemented | `API/contracts/contract-review-p7.controller.ts` (`review`, `findings/:fid/follow-up`, `accept-rerun`), `AI/playbook-p7/analyze.ts` | |
| Tracked-change redline export (.docx) and review memo | Implemented | `AI/contracts/redline-docx.ts`, `AI/playbook-p7/memo.ts`, `API/contracts/contracts.controller.ts` (`export`) | |
| Out-of-playbook-scope flags | Implemented | `SH/modules/playbook-p7.ts:160` (`MATCHED_POSITION_KINDS` includes `outside`) | |
| Playbook builder by conversation; test on a sample contract | Implemented | `API/contracts/playbook-builder.controller.ts`, `AI/playbook-p7/builder.ts`, `WEB/app/(app)/contracts/playbooks/builder` | |
| Playbooks admin page with roles | Implemented | `API/contracts/playbook-p7.controller.ts` (`playbook-admin`, `members`), `WEB/app/(app)/contracts/playbooks/admin` | |
| Guided interview that captures unwritten judgment and builds per-contract-type agents | Missing | n/a | Builder drafts rules from uploaded sources and chat, not a structured interview over executed contracts and guidelines. |
| Precedent bank benchmarking, clause-level | Implemented | `API/contracts/precedent.controller.ts` (`contracts/:id/benchmarks`), `AI/precedent/benchmark.ts`, `WEB/components/contracts/BenchmarkPanel.tsx` | |
| Standards drift: propose playbook updates, human-approved | Implemented | `API/contracts/precedent.controller.ts` (`playbook-recommendations`, accept/dismiss), `AI/precedent/recommend.ts` | |
| Contract intake, versions, negotiation history, obligations, portfolio reporting | Implemented | `API/contracts/contracts.controller.ts` (`versions`, `history`, `obligations`), `portfolio.controller.ts`, `WEB/app/(app)/contracts/*` | |
| Intake routing to contract review | Implemented | `SH/modules/intake.ts:17` (`contract_review`) | |
| Connected-folder contract ingest ("Manage folders") | Partial | `apps/worker/src/handlers/dms.ts` | DMS sync feeds Vault; automatic contract creation from a synced folder not verified. |
| Organisation context for in-house (priorities applied to Word redlines) | Missing | n/a | No workspace-level context object in settings or add-in. |
| Word add-in: playbook review, alternative suggestions side by side | Implemented | `API/addin/addin.controller.ts` (`word/playbook-review`, `word/alternatives`), `WEB/components/addin/AlternativesTab.tsx` | |
| Playbook-based redline of PDFs | Partial | `API/addin/addin.controller.ts`, `API/contracts/contracts.controller.ts:288` | Redline output requires a .docx original (`applyContractRedlineToDocx` throws for non-docx, `AI` test `contracts.test.ts:354`). |

### 1.6 Matters and legal-work orchestration

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Matters with phases, tasks, assignee (user, agent, client), reviewer, due dates, status board | Implemented | `API/matters/matters.controller.ts`, `tasks.controller.ts`, `WEB/app/(app)/matters`, `WEB/components/matters/MatterBoard.tsx` | |
| Task assigned to an agent that runs the workflow and reports back | Implemented | `API/matters/tasks.controller.ts` (`run`), `AI/matters/sync.ts` | |
| Review gate: reviewer approval completes the task and unlocks next | Implemented | `API/matters/tasks.controller.ts:97-107` (`gateViolation`), `POST tasks/:id/review` | |
| Task comments with mentions; notifications with deep links | Implemented | `API/notifications/comments.controller.ts`, `WEB/app/(app)/notifications` | |
| Update tasks by replying to the notification email | Implemented | `API/channels/email-inbound.service.ts:105,233` (`taskReply`) | Needs a real email transport (default is log-only). |
| AI-drafted matter plan; matter templates | Implemented | `API/matters/matters.controller.ts` (`draft-plan`, `matter-templates`, `save-template`) | |
| My Tasks view | Implemented | `API/matters/matters.controller.ts` (`my-tasks`), `WEB/components/matters/MyTasks.tsx` | |
| Per-matter usage and cost attribution | Missing | n/a | Usage events are workspace- and user-scoped (`API/admin/admin.controller.ts` `usage`). |

### 1.7 Spaces and collaboration

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Spaces with resource-level sharing and per-resource admin approval | Implemented | `API/spaces/spaces.controller.ts`, `resources.ts`, `WEB/app/(app)/spaces` | Resource types: project, thread, grid, matter, contract (`SH/modules/spaces.ts:7`). Not documents, agents, playbooks, workflows. |
| Guest accounts, invite approval | Implemented | `API/spaces/spaces.controller.ts:28-80,117-124`, `API/common/guest.guard.ts` | Guests are workspace users with role `guest` who sign in (not magic-link access). No same-domain or one-extra-organisation check. SCIM provisioning of guests not found. |
| Ethical walls (user and group principals over resources) | Implemented | `API/groups/walls.controller.ts`, `API/common/screening.ts`, `SH/modules/spaces.ts:144-146` | Walls are authored in-app. Import from Intapp/iManage is Out of scope. |
| Space activity feed and audit | Implemented | `API/spaces/spaces.controller.ts` (`activity`) | |
| Space templates with placeholders and members by role | Implemented | `API/admin-p7/spaces-p7.controller.ts` | |
| View-as-collaborator preview; per-organisation View/Edit/Run | Implemented | `API/admin-p7/spaces-p7.controller.ts` (`preview`, `org-access`) | |
| Space Admin role; internal-spaces admin tab; Space analytics; external-collaboration admin view | Partial | `SH/modules/spaces.ts:10` (roles host, member, guest) | Workspace admins see all spaces. No separate Space Admin role and no per-space analytics. |
| Comments and threaded discussion on shared resources | Implemented | `API/notifications/comments.controller.ts`, `WEB/components/comments/CommentThread.tsx` | |
| Collaborative documents (real-time co-editing, comments, snapshots, AI actions) | Implemented | `API/documents/documents.controller.ts`, `apps/collab/src/*`, `WEB/components/editor/*` | Beyond the reference. |
| Notifications hub with filters, mark-all-read, deep links | Implemented | `API/admin-p7/hub.controller.ts`, `API/notifications/notifications.controller.ts`, `WEB/app/(app)/notifications` | |

### 1.8 Memory

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Saved preferences (drafting, style, jurisdiction, output) applied across sessions; view, edit, delete | Implemented | `API/memories/memories.controller.ts`, `AI/context.ts` (`memoryBlock`), `SH/api.ts:110-113` | |
| "Remember this?" suggestion card when a lasting preference is inferred | Implemented | `API/files-p7/memory-p7.controller.ts` (`analyze`, `suggestions`), `AI/memory-p7.ts`, `WEB/components/files-p7/MessageMemory.tsx` | |
| Answers show which memories were applied | Implemented | `API/files-p7/memory-p7.controller.ts` (`messages/:messageId`) | |
| Admin grants memory by role or group | Implemented | `API/files-p7/memory-p7.controller.ts` (`policy`), `WEB/components/files-p7/MemoryGroupsPanel.tsx` | |
| Learning from the user's edits and corrections | Missing | `AI/memory-p7.ts` analyses Assist turns only | |
| Memory applied in Word, Outlook and playbook runs | Partial | `AI/context.ts` | Applied in Assist and agents; not wired into add-in or playbook prompts (no `memoryBlock` call under `AI/addin` or `AI/playbook-p7`). |

### 1.9 Word and Outlook add-ins

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Word: ask about the document, edit with tracked changes (apply, apply with comment, discard) | Implemented | `API/addin/addin.controller.ts` (`word/suggestions`), `WEB/components/addin/WordPane.tsx`, `word-host.ts:146-169` | |
| Word: alternatives, playbook review, custom agents, save to Vault | Implemented | `WordPane.tsx:554-569` (Ask, Edit, Options, Review, Agents, Save tabs) | |
| Word: Vault and knowledge-source context, web search, writing styles, model picker, dictation | Missing | `WordPane.tsx:122` (`sources: [], projectIds: []`) | Ask uses the open document only. |
| Word: proofread, translate, redact, convert-to-template, fill-template actions | Missing | n/a | Free-text instruction only. |
| Word: threads continue between web and Word; save with version history | Partial | `WordPane.tsx:153` (open thread in browser) | Thread link, no unified history list. |
| Word: footnote and indentation-aware formatting | Missing | n/a | Edits are plain text replacement. |
| Outlook: summarise thread, flag needs-judgment, draft reply grounded in Vault, save email and attachments to a project | Implemented | `API/addin/addin.controller.ts` (`outlook/*`), `SH/modules/addin.ts:83-110`, `WEB/components/addin/OutlookPane.tsx` | |
| Outlook: inbox triage by matter or project | Implemented | `API/files-p7/outlook-p7.controller.ts`, `AI/outlook-p7.ts`, `WEB/components/addin/OutlookTriage.tsx` | Uses connected mailboxes (Gmail, Outlook). |
| Outlook: start first-pass review on new draft, scheduling proposals, daily briefing agent | Missing | n/a | |
| Create Outlook drafts from Word, agents, web threads | Missing | n/a | |
| Add-in auth and device sessions | Implemented | `API/auth/addin-auth.controller.ts` | |

### 1.10 Mobile

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Native iOS and Android apps | Out of scope | | |
| PWA: installable, offline page, mobile tab bar, camera scan to searchable PDF, dictation | Implemented | `WEB/app/manifest.ts`, `WEB/app/offline`, `WEB/components/pwa/*`, `API/scans/scans.controller.ts` | Substitute for the native feature set. |
| Audio recording and transcripts | Out of scope | | |

### 1.11 Integrations, connectors, MCP

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Custom MCP connectors | Implemented | see 1.4 | |
| Gmail and Outlook mail connections: search threads, summarise, file to Vault, push notifications | Implemented | `API/mail/mail.controller.ts`, `apps/worker/src/handlers/mail.ts` | |
| Google Drive and SharePoint/OneDrive sync | Implemented | see 1.2 | |
| Slack (events, Q&A, intake) and Teams (bot, manifest) | Implemented | `API/slack/slack.controller.ts`, `API/teams/teams.controller.ts`, `WEB/components/integrations/{SlackCard,TeamsCard}.tsx` | Teams chat search is Out of scope; bot Q&A exists. |
| Inbound email channel | Implemented | `API/channels/channels.controller.ts`, `email-inbound.controller.ts` | Postmark JSON format only. |
| Webhooks with signing, replay, delivery log | Implemented | `API/webhooks/webhooks.controller.ts`, `apps/worker/src/handlers/webhooks.ts` | |
| iManage, NetDocuments, Box, Ironclad, Ansarada, PacerPro, Aderant, Intapp, Everlaw, Datasite and similar | Out of scope | | |
| Microsoft 365 Copilot and Cowork integration; Intake inside a third-party assistant | Out of scope | | |
| Jira, ServiceNow intake channels | Missing | n/a | Only email, Slack, public portal. |
| Docusign, e-signature | Missing | n/a | |

### 1.12 Intake

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Request types with required fields, routing rules, escalation | Implemented | `API/intake/intake-admin.controller.ts`, `AI/intake/{fields,rules}.ts` | |
| Triage queue, assignment, "my tasks", AI triage, route to lawyer / agent / contract review, resolve | Implemented | `API/intake/intake.controller.ts`, `WEB/app/(app)/intake` | |
| Guest submission portal, status by token, no seat | Implemented | `API/intake/intake-public.controller.ts`, `WEB/app/(public)/portal` | IP rate limits only (`API/intake/intake-public.controller.ts:31-124`), no CAPTCHA. |
| Email-native intake with clarifying questions in-thread | Implemented | `API/channels/email-inbound.service.ts`, `apps/worker/src/handlers/channels.ts:165` (`sendRequesterUpdates`) | Real email delivery needs `EMAIL_TRANSPORT=postmark`. |
| Slack-originated requests with answers posted back | Implemented | `apps/worker/src/handlers/channels.ts:38-98` | |
| Audit trail | Implemented | `API/intake/intake.controller.ts` (`events`) | |

### 1.13 Facts and chronologies

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Fact extraction linked to source text; chronologies and timeline view | Implemented | `API/chronologies/chronologies.controller.ts`, `AI/chronology/{extract,merge}.ts`, `WEB/components/chronology/TimelineView.tsx` | |
| Entities (with merge), issues, inconsistency detection | Implemented | `chronologies.controller.ts` (`entities`, `issues`, `inconsistencies`), `AI/chronology/analyze.ts` | |
| Generated work product (chronology, memos) with export | Implemented | `chronologies.controller.ts` (`drafts`, `export`) | DLP filter applied on export. |
| One evolving matter-wide fact record across millions of documents and team handoffs | Partial | `DB/schema-phase2.ts` (chronology-scoped tables) | Per-chronology, built from selected files; no flagging of outdated prior work, no matter-level persistent graph. |
| Everlaw and PacerPro feeds | Out of scope | | |

### 1.14 Horizon scanning

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Watch feeds (RSS, Atom, Federal Register, JSON) with scheduled refresh | Implemented | `API/watch/watch.controller.ts`, `AI/watch/feeds.ts`, `apps/worker/src/handlers/watch.ts` | The customer supplies feed URLs. No bundled catalogue of regulators or 12k sources. |
| Interest profiles with High/Medium/Low relevance scoring | Implemented | `AI/watch/relevance.ts`, `WEB/app/(app)/watch` | |
| Digests (daily, weekly) | Partial | `apps/worker/src/handlers/watch.ts:209-256` | Delivered as in-app notification only; no email digest. |
| Draft email and save to Vault from an item; starred/unread/archived triage | Implemented | `API/watch/watch.controller.ts` (`draft-email`, `save-to-vault`, `matches/:id`) | |
| Gap analysis mapping each change to the customer's own policies and contracts | Missing | n/a | Relevance is scored against the profile text only. |
| Agents on scan dashboards (timelines, drafting) | Partial | `API/watch/watch.controller.ts` | Draft email only. |

### 1.15 Command Center and analytics

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Adoption analytics by feature, user, group; time series | Implemented | `API/insights/insights.controller.ts` (`overview`, `timeseries`, `users`, `groups`), `WEB/app/(app)/insights` | |
| Natural-language questions over the org's data | Implemented | `API/insights/insights.controller.ts` (`ask`), `AI/insights/ask.ts` | Interprets the question into a fixed spec (`DEFAULT_INSIGHTS_SPEC`), not free-form query. |
| ROI calculator with user assumptions | Implemented | `API/insights/insights.controller.ts` (`roi`) | |
| Peer benchmarking | Missing | n/a | Needs cross-customer data. |
| Breakdown by practice group, role, region from synced profile attributes | Partial | `API/insights/insights.data.ts` | Groups only. SCIM does not carry job title or practice area (`API/scim/scim.controller.ts`). |
| Recommendations of capabilities to enable | Missing | n/a | |
| Audit log viewer with filters and export | Implemented | `API/admin/admin.controller.ts:170` (`audit`), `WEB/components/settings/AuditUsage.tsx`, `API/vault-p7/exports.controller.ts` | |
| Admin Exports page (audit, usage, query history CSV, expiring) | Implemented | `API/vault-p7/exports.controller.ts`, `AI/exports-p7.ts` (`EXPORT_TTL_MS` 7 days) | |
| Quality dashboard (eval runs, trends) | Implemented | `API/evals/evals.controller.ts` (`dashboard`) | Beyond the reference. |

### 1.16 Admin, identity, security and compliance

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| Roles (owner, admin, member, viewer, guest); invitations; user groups | Implemented | `SH/enums.ts:2`, `API/admin/admin.controller.ts`, `API/groups/groups.controller.ts` | Groups are not usable as share targets. |
| SAML SSO with domain discovery | Implemented | `API/sso/sso.controller.ts`, `API/sso/identity.ts` (node-saml with replay cache) | SAML only; no OIDC. |
| SCIM 2.0 users and groups, tokens | Implemented | `API/scim/scim.controller.ts`, `scim-tokens.controller.ts` | Core schema only; no enterprise extension attributes. |
| Multi-factor authentication for local accounts | Missing | no TOTP/WebAuthn code in `apps` or `packages` | Local logins are password only. Depends on the IdP when SSO is used. |
| IP allow-list | Implemented | `API/common/guards.ts`, `API/admin/admin.controller.ts` | |
| Customer-managed keys (AWS KMS, Vault Transit) with rotate and check | Implemented | `AI/security/keys/*`, `API/security/security.controller.ts` (`keys`) | |
| Data region setting | Implemented | `API/security/security.controller.ts` (`region`), `AI/security/region.ts` | A setting and enforcement hook; actual regional hosting is a deployment matter. |
| DLP: detectors, redaction before the model and on export | Implemented | `AI/security/dlp.ts`, `API/vault-p7/redact.interceptor.ts`, `WEB/components/security/DlpPanel.tsx` | |
| SIEM export; usage limits and spend caps | Implemented | `AI/security/siem.ts`, `apps/worker/src/handlers/siem.ts`, `API/security/security.controller.ts` (`siem`, `limits`) | |
| Feature controls per workspace or group | Implemented | `API/admin-p7/features.controller.ts`, `AI/features.ts`, `API/common/features.ts`, `WEB/components/FeatureGate.tsx` | |
| Branding, login message, workspace notice | Implemented | `API/admin-p7/experience.controller.ts` | |
| Client-matter numbers: CSV import, tagging, first-query gate, client AI-policy acknowledgement | Implemented | `API/vault-p7/governance.controller.ts` | Sync from a billing/DMS system not present. |
| Admin retention configuration | Implemented | `API/vault-p7/governance.controller.ts` (`retention`) | |
| Audit logging of reads, downloads, shares, runs | Implemented | `API/common/audit.service.ts`, `SH/enums.ts` (`AUDIT_ACTIONS`) | |
| Certifications (SOC 2, ISO 27001/42001, FedRAMP, etc.) | Out of scope | | Organisational attestations, not product code. |
| Sign-in brute-force protection | Missing | `API/auth/auth.controller.ts:100-125` | See quality concerns. |
| Accessibility audit (WCAG, VPAT) | Missing | n/a | Focus-trap helper exists (`WEB/components/pwa/useFocusTrap.ts`); no audit. |

### 1.17 Public API

| Harvey capability | Status | Evidence | Notes |
|---|---|---|---|
| API keys with scopes, rate limit, OpenAPI document, docs page | Implemented | `API/webhooks/api-keys.controller.ts`, `API/public-api/{api-key.guard,keys,docs-page}.ts`, `v1-account.controller.ts` (`openapi.json`, `docs`) | |
| Projects, files, text extraction | Implemented | `API/public-api/v1-files.controller.ts` | |
| Assist threads and messages | Implemented | `API/public-api/v1-assist.controller.ts` | |
| Review tables: read, create; add row, run, edit cells, file groups | Partial | `API/public-api/v1-review.controller.ts` | Create and read only. |
| Contract review: upload, review, findings | Implemented | `API/public-api/v1-review.controller.ts` (`contracts`) | |
| Research and agent runs: start, approve, read, cancel | Implemented | `API/public-api/v1-runs.controller.ts` | |
| Intake, documents, events | Implemented | `API/public-api/v1-data.controller.ts` | |
| Run custom agents, playbooks, workflows via API; usage and query-history v2 | Missing | n/a | |
| Webhooks and typed SDK | Implemented | `packages/sdk/src`, `API/webhooks/webhooks.controller.ts` | |

---

## 2. Status counts

Counts are of rows in section 1 (202 rows):

| Status | Rows |
|---|---|
| Implemented | 137 |
| Partial | 29 |
| Missing | 27 |
| Out of scope | 9 |

---

## 3. Gaps worth building (ranked by user impact)

Only Missing and Partial items that are not out of scope. Highest impact first.

1. **Share and permission model beyond single users.** Today `shares` has one `user_id` column per row (`DB/schema.ts:321-330`), and every share dialog takes an email (`SH/api.ts:116`, `SH/modules/agent-builder.ts` `ShareCustomAgentSchema`). Add a principal type (`user`, `group`, `workspace`) to `shares`, extend `AccessService` (`API/common/access.service.ts`) to resolve a user's group memberships (the `groupMembers` table is already used by walls and features), and let the share dialogs (`WEB/components/assist/ShareDialog.tsx`, vault, grid, agent) pick a group or "everyone in workspace". This removes the largest day-to-day friction for teams and also makes agent, playbook and Vault governance workable at firm scale.

2. **Sign-in hardening: rate limit, lockout and MFA.** Add a Redis-backed limiter to `POST /auth/login` and `/auth/signup` (reuse `rateLimit` from `API/intake/intake.service.ts:70`, keyed by IP and email), progressive lockout with an audit event, a stronger password policy than `min(8)` (`SH/api.ts:10`), and TOTP enrolment/verification for local accounts (new `user_mfa` table, `auth.controller.ts`, login page, settings tab, enforce-per-workspace toggle in `workspaces.settings`). Enterprise buyers will block on this.

3. **Context in the Word add-in.** Extend the Ask and Edit tabs (`WEB/components/addin/WordPane.tsx:122`, `AlternativesTab.tsx`, `API/addin/addin.controller.ts`) so the user can attach Vault projects and knowledge sources, choose a writing style and model, and use dictation (`useDictation.ts`). Add preset actions (proofread, translate, redact, convert to template, fill template) as prompt presets in `AI/addin/prompts.ts` and route through the same suggestion pipeline, so edits still arrive as tracked changes. Add organisation-context (see 9).

4. **Email delivery that works out of the box, plus email for the notifications users expect.** The default transport is `log` (`AI/modules/channels.ts:247-259`), so task, intake and "export ready" emails silently never leave. Add an SMTP transport next to Postmark, a startup warning and an admin-visible banner when the transport is `log`, and send email for retention-deadline warnings, sharing, row assignment, export ready and watch digests (`apps/worker/src/handlers/channels.ts` `sendTaskEmails` generalised by notification kind, per-user opt-out in settings).

5. **Review tables as first-class context in Assist and as standalone objects.** Add `gridIds` to `QueryContext` (`SH/api.ts:16-20`) and a `search_grid` tool in `AI/assist/tools.ts` that reads cells and citations, so a table can be @-mentioned and asked about in any thread. Relax `grids.projectId` to nullable (`DB/schema.ts:202`) with a loose-files mode (rows reference `files` directly), and add an Assist nudge to create a table when a thread attaches many files (`PromptBox.tsx`, reuse `propose-columns`).

6. **Agentic DMS and Vault tools.** Replace the manual DMS search box with an agent tool (`AI/assist/tools.ts`, `AI/agents/index.ts`) that plans queries against a connected Drive or SharePoint (`dms-live.controller.ts` search endpoint), narrows by folder, author or date, pauses for review when many results, then imports. Add an "organise this Vault" agent that proposes folder moves and renames from a plain-language instruction, shown as a confirmable plan like `grids/:id/actions/plan` (`API/projects`, `AI/agents`).

7. **Scanned PDFs, vision and more file types at ingest.** In `packages/retrieval/src/ingest.ts:36-45` run page-image OCR (render pages with pdfjs/canvas, reuse Tesseract in `parse.ts`) when `needsOcr` is set instead of failing. Use the vision-capable model to describe charts and diagrams in images and PDFs, detect tracked changes in PDFs, accept password-protected files (prompt for password, store encrypted) and add `doc`, `ppt`, `pst`, `gif` to `SUPPORTED_EXTENSIONS` (`SH/enums.ts:39`) with parsers (LibreOffice conversion in the worker is the pragmatic route).

8. **Edit existing Office files and export controls.** Add an Assist and agent tool that edits a Vault .docx/.xlsx/.pptx in place (new version, formatting preserved) rather than generating from markdown, building on `AI/contracts/redline-docx.ts` and the translate paragraph rewriter. Add export formatting options (font, spacing, margins, alignment, template upload) to `AI/docx.ts:216` and the export dialog (`WEB/components/files-p7/ExportMenu.tsx`); fix PDF output for non-Latin text (`AI/files-p7.ts:220` uses WinAnsi) with an embedded Unicode font.

9. **Organisation context and guided agent creation for in-house teams.** Add a workspace "organisation context" document (priorities, negotiating positions) in `workspaces.settings` and Settings, injected into playbook review (`AI/playbook-p7/analyze.ts`), Word suggestions (`AI/addin`) and Assist (`AI/context.ts`). Add a guided-interview mode to the playbook builder (`API/contracts/playbook-builder.controller.ts`, `AI/playbook-p7/builder.ts`) that asks structured questions about liability caps, escalation rules and past outcomes, and can create a per-contract-type custom agent from executed contracts plus guidelines.

10. **Workflow builder depth.** Add step types for conditional branching, optional/skippable steps, file output (docx/xlsx/pptx/pdf), a Deep Analysis step and a connector/MCP tool step (`SH/api.ts:62-69`, `AI/workflows.ts`, `WEB/components/workflows`), a conversational "edit this agent" and "improve this agent" action (`API/agent-builder`, `AI/agent-builder/suggest.ts`), and group sharing for agents (depends on item 1).

11. **Horizon-scanning gap analysis and bundled sources.** Add a "map to our policies/contracts" step: for each relevant item, retrieve the customer's policy and contract passages from Vault and produce cited gap findings (`AI/watch/relevance.ts`, `apps/worker/src/handlers/watch.ts`, `WEB/app/(app)/watch`). Ship a seed catalogue of public feeds by regulator and jurisdiction (Federal Register, EUR-Lex, UK, Australian regulators) so a profile can be scoped to named regulators without pasting URLs; send digests by email (item 4).

12. **Localisation coverage.** Wrap the remaining 200 `.tsx` files in `useTranslations`, move strings to `apps/web/messages/*.json`, and add Italian and Portuguese locales (`SH/enums.ts:126`, `WEB/messages`). Add a CI check that fails on untranslated keys and on hard-coded JSX strings.

13. **Spaces: Space Admin role, analytics, SCIM guests, more resource types.** Add a `space_admin` role to `SPACE_MEMBER_ROLES` (`SH/modules/spaces.ts:10`), a per-space analytics tab (activity, active users, runs, from `auditEvents` filtered by space resources), allow documents, custom agents, playbooks and workflows as space resources (`SH/modules/spaces.ts:7`, `API/spaces/resources.ts`), and provision guests through SCIM with a same-domain and one-external-organisation check.

14. **Public API completeness.** Add review-table row, run, cell and export endpoints, custom-agent and workflow runs, playbook review, and usage/query-history endpoints (`API/public-api/v1-review.controller.ts`, `v1-runs.controller.ts`, new `v1-usage.controller.ts`, scopes in `SH/modules/public-api.ts:21`), and regenerate the OpenAPI document and SDK.

15. **Unified Library.** Make `library_items` typed (prompt, workflow, agent, playbook, example, template) with practice-area tags and an "All" view across `workflows`, custom agents and playbooks (`API/library/library.controller.ts`, `WEB/app/(app)/library`), plus template upload used by document generation (item 8).

16. **Assist-side suggestions and shaped web search.** While typing, suggest sources, Vaults, tables and existing workflows (extend `/agent-builder/suggest` into a general `/assist/suggest` returning ranked attachments), add Improve-prompt to grid questions, and add source-quality controls (preferred domains, blocked domains) on the web source, using the saved-filter mechanism in `AI/assist-p7/settings.ts`.

17. **Memory from edits and in add-ins.** Add a learner that compares AI drafts with the user's final saved text (`API/assist-p7/drafts.controller.ts`, add-in `Save` flow) and proposes memories via the existing suggestion cards (`AI/memory-p7.ts`), and inject `memoryBlock` into add-in and playbook prompts.

18. **Facts: persistent matter-level fact record.** Promote chronologies to matter-scoped records that accumulate facts across uploads and handoffs, flag work product built on facts that later changed, and link facts to matters (`DB/schema-phase2.ts` chronology tables, `AI/chronology/merge.ts`, `API/chronologies`).

19. **Connector governance.** Per-group connector enablement, OAuth for MCP servers, pinning of approved tool descriptions with change alerts, and a sanitiser for hidden characters in tool results (`AI/connectors/tools.ts`, `client.ts`, `DB/schema-phase2.ts:361`, settings UI). Allow confirm-required tools to pause in Assist the way agents do (`AI/connectors/tools.ts:180-194`).

20. **Per-matter cost attribution and Command Center extras.** Tag `usage_events` with matter or client-matter id (`API/admin/admin.controller.ts` `usage`, `API/insights/insights.data.ts`), add roll-ups by matter, profile attributes from SCIM (job title, practice area) for breakdowns, and a "features you have not enabled" recommendations panel.

21. **Smaller items:** per-column answer language in grids; folder-to-file-group conversion; fullscreen row previewer polish; grid pagination for very large tables; agent-run retry policy; Outlook agent runs, drafts from Word, new-draft first-pass review; model-generated "improve workflow" recommendations; OIDC SSO alongside SAML; accessibility audit and VPAT; EU-only or Azure/Bedrock model routing as alternatives to the single Anthropic provider (`AI/llm`).

---

## 4. Quality concerns

1. **No brute-force protection on sign-in or sign-up.** `API/auth/auth.controller.ts:52` (signup) and `:100-125` (login) have no rate limit or lockout; the only limiter in the API (`rateLimit`, `API/intake/intake.service.ts:70`) is used for intake, DMS and mail webhooks. Failures are written to the audit log (`:112-119`) but nothing acts on them. Passwords need only 8 characters (`SH/api.ts:10`), bcrypt cost 10 (`auth.controller.ts:63`). No MFA exists for local accounts.
2. **Silent fallback to a mock model.** `AI/llm/index.ts:15-21` returns `MockProvider` when `ANTHROPIC_API_KEY` is missing; the only signal is one log line (`API/main.ts:22`). A mis-configured production deployment would return canned output rather than refusing to start.
3. **Email defaults to "log only".** `AI/modules/channels.ts:247-259`: unless `EMAIL_TRANSPORT=postmark`, outbound messages are stored but never sent, yet the UI and docs describe task, intake and notification emails as working.
4. **Image-only PDFs fail at ingest** (`packages/retrieval/src/ingest.ts:42-43`, "OCR for PDFs is not supported yet") while images and phone scans are OCR'd. A scanned contract uploaded to Vault ends in `failed`.
5. **OCR is English-only** (`packages/retrieval/src/parse.ts:261`, `createWorker('eng')`), inconsistent with four UI languages and a translate feature.
6. **Partial localisation looks complete.** Message files are in sync (973 keys each) but only 57 of 257 components use them (grep `useTranslations`), so switching language yields a mixed-language UI.
7. **UK legislation source is effectively dead.** `packages/sources/src/index.ts` (comment above `HEALTH_URLS`) notes `legislation.gov.uk` returns an empty 202 bot challenge; the source stays in `KNOWLEDGE_SOURCE_IDS` (`SH/enums.ts:31`) and is selectable.
8. **Connector tool descriptions and results go to the model unfiltered.** `AI/connectors/tools.ts:93` embeds the remote tool description in the tool definition; results are only length-capped (`CONNECTOR_RESULT_MAX_CHARS`). A compromised or changed MCP server can inject instructions. Allowed-tool lists are not pinned to a description hash.
9. **Inconsistent confirmation behaviour.** Confirm-required connector tools work in agent runs (`AI/connectors/agent-loop.ts`) but are refused in Assist (`AI/connectors/tools.ts:180-194`), so the same connector behaves differently per surface.
10. **PDF export drops non-Latin characters.** `AI/files-p7.ts:220` (`winAnsi`) maps text to WinAnsi for the PDF generator, which degrades Arabic, CJK and Cyrillic output despite multi-language support elsewhere.
11. **Word Ask ignores workspace knowledge.** `WEB/components/addin/WordPane.tsx:122` sends `sources: [], projectIds: []`; the pane describes itself as an Assist surface but answers only from the open document.
12. **Redlines require .docx.** `AI/contracts/redline-docx.ts` and `API/contracts/contracts.controller.ts:288` throw for non-docx originals (`packages/ai/test/contracts.test.ts:354`); PDF contracts can be reviewed but not redlined, with no user-facing explanation checked.
13. **Voice dictation sends audio to the browser vendor.** `WEB/components/pwa/useDictation.ts` uses the Web Speech API; for a legal product this is a confidentiality point that is not flagged in the UI (the web-search notice exists, a dictation notice does not).
14. **Guest model differs from the stated design.** Space guests are full accounts with a `guest` role that sign in (`API/spaces/spaces.controller.ts:65-80`, `API/auth/addin-auth.controller.ts:51`), not link-only access; there is no same-domain or single-external-organisation enforcement.
15. **Unverified at scale.** Per-project limit is 100,000 files (`SH/enums.ts:37`) but `GET grids/:id` returns whole-grid detail (`API/grids/grids.controller.ts`), and grid and ingest concurrency defaults are 2 (`apps/worker/src/main.ts:191-194`); large-table behaviour was not tested in this audit.
16. **Docs vs code drift risk.** `docs/08-phase7-gap-analysis.md` item A4 says writing styles should be reported for the Word add-in and A1 to A9 are marked as built, but no add-in code references styles; the doc is a plan, not a status record, and there is no checklist tying it to the code.

Not found: stored-XSS in file serving (downloads are `attachment` with `nosniff`, `API/common/mappers.ts:100-103`, `API/files/files.controller.ts:54-57`), SQL built by string concatenation in the controllers reviewed, or hard-coded secrets. CSRF relies on `SameSite=Lax` cookies (`API/auth/session.ts:9-11`) with no token; acceptable for POST/PUT/DELETE JSON APIs but worth a deliberate decision.
