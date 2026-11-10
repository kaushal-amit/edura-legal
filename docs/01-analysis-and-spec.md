# Edura Legal: Analysis of Harvey and Build Specification

Date: 2026-11-11. Status: research complete, awaiting go-ahead to build.

Edura Legal is an original legal AI platform. Its features are comparable to Harvey's (harvey.ai). It does not reuse Harvey's name, brand, copy, or assets. The evidence is in `docs/research/`:

- `01-product-inventory.md` covers every public module, limit, source, and security claim, with URLs.
- `02-ux-and-engineering.md` reconstructs the in-app UX, retrieval and citation design, evaluation, and hosting.
- `03-rea-frontend-analysis.md` is the REA analysis of the public site's front end and design language, plus the product mock-ups shown on the site.

Labels: **[S]** means Harvey states it publicly. **[I]** means we inferred it. **[D]** is our own design decision for Edura.

---

## 1. What Harvey is, in one paragraph

Harvey is a multi-model AI workspace for lawyers. Users ask questions, draft documents, and delegate multi-step legal tasks to agents. Every output is grounded in one of three source types: uploaded documents (Vault), licensed and public legal databases (Knowledge), or connected firm systems. Every claim is cited. The product is built around five ideas:

1. One conversational surface whose output adapts to the request: Q&A, an editable plan, a notepad, or a full document editor.
2. Projects of up to 100k files, analyzed in bulk through **review tables**. Rows are documents, columns are questions, and every cell is cited.
3. Agents that propose a plan, get it approved, run steps in parallel, and pause for human judgment.
4. Reusable firm know-how: workflows, playbooks, prompt library, memory.
5. Enterprise governance: SSO/SCIM, RBAC, ethical walls, audit logs, retention, regional hosting, and no training on customer data.

## 2. Harvey module map, and what Edura will build

| Harvey module | What it does [S] | Edura equivalent | Phase |
|---|---|---|---|
| Assistant (threads) | Chat with files and sources. Output may be Q&A, plan, Notepad, or Editor (.docx). Includes "Improve prompt", @-mentions, dictation, export to Word with citations, and sharing. | **Assist**: same feature set | 1 |
| Knowledge sources | Up to 5 sources per query (Lexis, EDGAR, EUR-Lex, 1,000+ sources, web) | **Sources**: EDGAR, EUR-Lex, CourtListener (US case law), eCFR/GovInfo, UK legislation.gov.uk, web search, plus firm knowledge bases. Licensed databases are out of scope. | 1 |
| Vault | Projects up to 100k files and 100 GB. Upload, DMS sync, agentic search, deep analysis reports. | **Vault**: projects, folders, ingestion pipeline, hybrid search, reports | 1 |
| Review tables | Agent proposes the columns. Cells are cited, editable, and re-runnable. Includes column reference files, Q&A over the table, publishing as a workflow, and sync when new docs arrive. | **Review Grid** | 1 |
| Workflows / Agent Builder | Prebuilt and no-code custom workflows. Guided steps with human checkpoints. Per-workflow model choice. | **Workflows + Builder** | 1 |
| Agents | Plan preview and approval, parallel sub-agents, nudges, scheduled agents, step audit log | **Agents** (orchestrator-worker) | 1 (scheduled: 2) |
| Library | Saved and published prompts, tags, CSV bulk upload (500) | **Library** | 1 |
| Memory | User drafting and style preferences, editable, role-gated | **Memory** | 1 |
| Sharing | Threads view-only. Vault view or edit. Admin can toggle sharing. | Same | 1 |
| Admin / security | SAML SSO, SCIM, RBAC, audit logs, IP allow-list, retention, model enablement, download blocking | **Admin console** | 1 (SAML/SCIM: 2) |
| Spaces | External collaboration, guest accounts, resource-level permissions, ethical walls, two-sided approval | **Spaces** | 2 |
| Legal Work Orchestration | Matter templates, phases, tasks assigned to agents, people, or clients, review gates, comments, notifications | **Matters** | 2 |
| Contract Intelligence | Intake, playbook review, redlines, negotiation history, Aligned/Needs review/Deviates labels, obligations | **Contracts** | 2 |
| Horizon Scanning | Regulatory change feed, High/Med/Low relevance, digests, "Draft email", "Save to Vault" | **Watch** (RSS/regulator feeds) | 2 |
| Command Center | Adoption analytics by feature, user, group. NL questions over usage. ROI calculator. | **Insights** | 2 |
| Word / Outlook add-ins | In-Word agents output tracked-change suggestions. Outlook thread summaries and drafted replies. | Office.js add-ins | 3 |
| Connector Library (MCP) | 54 connectors, admin gating, human-confirmation per tool | **Connectors** (MCP client + admin policy) | 2 |
| Facts & Chronologies / Fact Graph | Fact extraction, timelines, entity links, inconsistency flags | **Chronology** | 3 |
| Intake | Request-to-legal portal with guest submitters, routing rules, queue | **Intake** | 3 |
| Mobile apps | Dictation, scan, review | Responsive PWA | 3 |

Items that cannot be replicated: licensed content (LexisNexis, Wolters Kluwer, and similar), certifications (SOC 2, ISO, FedRAMP), partner-gated DMS APIs (iManage and NetDocuments need partner programs), and Harvey's private evaluation data. Edura uses free public legal sources and leaves connector interfaces ready so licensed sources can be added later.

## 3. Key UX flows to reproduce [S, details marked I]

1. **Home / Assist.** A large prompt box sits under these controls: *Sources* (up to 5 knowledge sources and up to 2 Vault projects, or specific files), *Attach*, *Library*, *Improve*, and a model picker. A left sidebar holds Assist, Vault, Workflows, Agents, Library, and the Recents thread list. Several threads can run at the same time.
2. **Answer view.** Text streams in with inline numbered citation chips. Clicking a chip opens a right-hand **source panel** that shows the cited passage highlighted in the document viewer (PDF or text) [I], plus the list of files and sources accessed. Users can ask follow-ups, add files mid-thread, export to .docx with or without citations, share, and save the prompt.
3. **Plans.** For multi-step requests the agent shows an editable plan. The user edits or approves it, then watches step progress (retrieval operations, sub-agents) and answers "nudges" when the agent asks a question.
4. **Draft editor.** A long-form document opens in a rich editor beside the thread. The user can select text and ask for edits, and suggested changes show as tracked changes [I]. Export to .docx.
5. **Vault project.** File browser with folders, upload, and processing status. Users can query the project, start a review grid, or run a workflow.
6. **Review grid.** "Create grid" makes the agent propose columns from the document set. The user edits the column prompts and output types (text, yes/no, date, number, classification). Cells stream in. A cell click shows the answer and its citation. Cells can be edited or re-run one at a time. The grid supports Q&A, CSV/XLSX export, publishing as a workflow, and syncing new files.
7. **Workflow builder.** The user describes a workflow in plain language and the system drafts steps. Step types: input request, retrieval, LLM transform, review-grid, human checkpoint, and draft document. Each workflow has a model choice and file-type limits, and can be published to the workspace.
8. **Admin.** Members, roles, groups. Feature and model enablement. Sharing toggles. Vault controls (block download, duplication, prompt visibility). Retention policies, audit log explorer, IP allow-list, SSO.

## 4. How Harvey's engine works, and the Edura design

**Agentic retrieval [S].** Harvey uses a ReAct-style loop: plan, choose sources, write a query for each source, retrieve, reason, check for completeness, and retrieve again if gaps remain. A complex query runs about 3 to 10 retrieval operations. Then it writes a cited answer.
**[D] Edura:** a Claude tool-use loop. Tools include `search_vault`, `search_source(<id>)`, `read_document`, `ask_user`, and `propose_plan`. The step budget scales with query complexity, and the answer is synthesized with citation markers that point at chunk IDs.

**Citation verification [S].** Harvey extracts citation metadata, runs an embedding match against the source, then has an LLM confirm the match. It reports more than 95% accuracy.
**[D] Edura:**
1. Every citation must anchor to a chunk that was actually retrieved in the session. Unanchored citations are stripped and flagged.
2. Quote spans are fuzzy-matched to the chunk text for highlighting.
3. Haiku runs a "supports / partially / no" check, and the result shows as a verified badge.

**Multi-model [S].** Harvey routes sub-tasks to OpenAI, Claude, and Gemini, and admins enable models per workspace.
**[D] Edura:** a provider abstraction, with Claude as the default:
- Opus 5.5 for planning, drafting, and deep analysis
- Sonnet 5.5 for chat and review-grid cells
- Haiku 5.5 for classification, citation checks, titles, and column proposals

Model choice can be set per workspace and per workflow.

**Multi-agent [S].** Playbook review was rebuilt as orchestrator-worker. **[D]** Edura does the same: the orchestrator fans out work to BullMQ jobs and merges the results.

**Evaluation [S].** Harvey uses rubric benchmarks, pairwise expert preference, an LLM grader, and nightly canaries. **[D]** Edura ships an `evals/` package with golden Q&A and retrieval sets, rubric grading by an LLM judge, and a CI canary.

**Hosting [S].** Harvey runs on Azure AKS, Postgres, and Blob storage, with per-region deployments and BYOK. **[D]** Edura is container-based (Docker), has a region tag on each workspace, and encrypts files at rest with a per-workspace data key (envelope encryption).

## 5. Tech stack (full TypeScript, chosen)

| Layer | Choice | Why |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | Shares types and Zod schemas between web, API, workers, add-ins |
| Web app | Next.js 15 (App Router), React 19, Tailwind v4, shadcn/ui (Radix) | Fast, accessible UI. The app is a server-rendered shell plus a client-heavy workspace. |
| Data fetching / state | TanStack Query, Zustand | Cache plus SSE stream state |
| Review grid | TanStack Table + TanStack Virtual | Grids with 10k rows and many columns |
| Editor | Tiptap (ProseMirror) with a suggestion/track-changes extension, `docx` for export | Draft editor and redlines |
| Document viewer | pdf.js (react-pdf) with text-layer highlighting | Citation jump-to-passage |
| API | NestJS (Fastify adapter), REST + SSE streaming, OpenAPI generated | Modular structure for many domains, guards for RBAC |
| ORM / DB | Drizzle ORM + PostgreSQL 16 + **pgvector** + `tsvector` full-text | One database for relational data, vectors, and keyword search (hybrid retrieval) |
| Jobs | BullMQ + Redis | Ingestion, grid cells, agents, schedules, sync |
| Files | S3-compatible storage (MinIO locally) | Vault blobs, exports |
| Parsing | unpdf/pdf.js, mammoth (docx), SheetJS (xlsx/csv), mailparser (eml/msg), tesseract.js OCR (optional) | Covers Harvey's supported file types |
| LLM | `@anthropic-ai/sdk`: Claude Opus 5.5 / Sonnet 5.5 / Haiku 5.5, prompt caching, tool use | Default provider. Provider interface leaves room for others. |
| Embeddings | Voyage AI `voyage-law-2` (legal-tuned), with a local fallback via transformers.js | Retrieval quality on legal text |
| Rerank | Voyage rerank, or a Haiku listwise rerank as fallback | Precision for citations |
| Auth | Better Auth: email/password, magic link, orgs, 2FA. SAML/OIDC SSO plugin and SCIM endpoint in phase 2. | TypeScript-native, self-hosted |
| Authorization | Custom RBAC + resource ACLs (workspace → project → file), ethical-wall groups | Matches Harvey's permission model |
| Knowledge connectors | SEC EDGAR API, EUR-Lex (CELLAR SPARQL/REST), CourtListener API, eCFR/GovInfo API, legislation.gov.uk, web search | Free public legal sources |
| MCP | `@modelcontextprotocol/sdk` client, plus an admin allow-list and per-tool confirmation | Connector Library equivalent |
| Observability | OpenTelemetry + pino, audit-log table | Step-level audit trail |
| Testing | Vitest, Playwright, evals harness | |
| Deploy | Docker Compose (dev), Dockerfiles per app | Region-ready |

## 6. Core data model (abridged)

`Workspace`, `User`, `Membership(role)`, `Group`, `Thread`, `Message(parts, citations)`, `Project(Vault)`, `Folder`, `File(status, checksum, region)`, `Chunk(text, page, bbox, embedding, tsv)`, `Grid`, `GridColumn(prompt, type)`, `GridRow(fileId)`, `GridCell(value, citations, status)`, `Workflow(definition JSON, version, published)`, `AgentRun(plan, steps, status)`, `AgentStep`, `LibraryItem`, `Memory`, `Share(resource, principal, permission)`, `AuditEvent`, `RetentionPolicy`, `ModelPolicy`, `Source(connector config)`. Phase 2 adds `Space`, `Guest`, `Matter`, `Task`, `Contract`, `Playbook`, `WatchItem`, and `Connector`.

## 7. Build plan (sub-agents, max 8)

The contracts (DB schema, shared Zod types, API route list, design tokens) are written first. That lets the agents below work in parallel without touching the same files.

| # | Agent | Model | Scope |
|---|---|---|---|
| 0 | Me (lead) | Opus | Monorepo scaffold, schema, shared types, design system, integration, review |
| 1 | Ingestion + retrieval | Opus | Parsers, chunking, embeddings, hybrid search, rerank (`packages/retrieval`, worker) |
| 2 | Agent engine | Opus | Tool-use loop, plans, citations and verification, model routing (`packages/ai`) |
| 3 | API domains | Fable | NestJS modules: auth, workspaces, threads (SSE), vault, sharing, admin, audit |
| 4 | Web: Assist + source panel | Fable | Prompt box, threads, streaming, citation viewer, draft editor |
| 5 | Web: Vault + Review grid | Fable | File browser, upload, grid UI |
| 6 | Workflows, Agents, Library, Memory | Fable | Builder UI and API, run viewer |
| 7 | Knowledge connectors + admin UI | Haiku | EDGAR, EUR-Lex, CourtListener, eCFR clients, admin pages |
| 8 | Tests + evals | Haiku | Vitest/Playwright suites, eval harness, seed data |

Phase 1 is done when you can do all of the following against Docker Compose with seeded demo data:

- sign up
- create a project and upload 50 contracts
- ask a cited question and click through to the highlighted passage
- build a review grid of 50 rows × 6 columns
- run an approved multi-step agent plan
- export a .docx
- see every action in the audit log

## 8. Open questions for you

1. An API key is needed for Claude (required) and Voyage (optional). They go in `.env` only.
2. Is Phase 1 first, then Phase 2 and 3 in later sessions, the right cut?
3. Visual identity: original design inspired by modern legal tools (see §9 once REA findings are merged).

## 9. Design language

REA findings are in `docs/research/03-rea-frontend-analysis.md`, with screenshots in `docs/research/screens/`.

Observed on the marketing site [S]:
- **Stack:** Next.js 16 (App Router, ISR) on Vercel, Sanity CMS, Tailwind v4, Radix, GSAP.
- **Type:** custom grotesk for the UI and serif display headings (line-height 1.05, slight negative tracking).
- **Color:** warm paper and ink neutrals from `#FAFAF9` to `#0F0E0D`, with muted dark accents.
- **Shape and layout:** 4px buttons, 72px header, 12-column grid.

In-app layout as shown in product mock-ups [S, from screenshots]:
- **Left rail:** New Thread, Agents, Vaults, Spaces, Recents.
- **Workspace header:** serif title, then tabs (Home / Tasks / Vault / Agents / Library / Artifacts / History).
- **Centre:** the thread.
- **Right panel:** Progress checklist, Context (Outputs / Sources), Properties (Agent / Knowledge / Model).
- **Vault prompt box:** scope chip, Files / Sources / Improve, and a choice of output: review table or draft document.
- **Review table:** colored verdict chips per column.

Edura's tokens are original [D]. They keep the same *category* of design without copying Harvey's palette or faces:
- **Fonts:** Inter for the UI, Source Serif 4 for display.
- **Surfaces:** cool slate neutrals (`#F7F8FA` to `#0B0D12`).
- **Accent:** one deep teal (`#0F766E`).
- **Verdict colors:** emerald, amber, rose.
- **Shape:** 6px radius.
- **Theme:** full user-toggled dark mode.

The app layout follows the three-pane structure (rail / work area / context panel), because that is a functional pattern and not a brand asset.
