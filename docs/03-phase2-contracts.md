# Edura Legal: Build Contracts (Phase 2)

Phase 2 adds six areas: **Spaces**, **Matters**, **Contracts**, **Watch**, **Insights**, and **Connectors** (with scheduled agents and SAML/SCIM). Each area is built by one agent, end to end: API, AI, worker, and web. Read `docs/02-build-contracts.md` (Phase 1) first. All of its conventions still apply. This document adds to it.

Phase 1 is working and verified against real Claude. **Do not break it.** Run the existing tests for any package you touch.

---

## 1. Ownership

The lead has already written the shared scaffold below. **Edit only files you own.** If you need a change in a file you don't own, finish your work and put the exact change in your report. The lead integrates it.

### Frozen (lead only)

- `packages/db/**` (`schema.ts`, `schema-phase2.ts`, `notify.ts`, migrations). **All Phase 2 tables already exist** (see `packages/db/src/schema-phase2.ts`, migration `0001_phase2.sql`, already applied). Do not add migrations. For any extra field, use the table's `metadata` jsonb column.
- `packages/queue/**`. It provides:
  - `QUEUES.contract` / `QUEUES.watch`
  - `enqueueContract` / `enqueueWatch`
  - `channel.contract(id)` / `channel.notifications(userId)`
  - `tryLock(key, ttl)`
- `packages/shared/src/{enums,api,dto,stream,citations,index}.ts`.
  - `WORKSPACE_ROLES` now includes `'guest'`.
  - `AUDIT_ACTIONS` includes the Phase 2 actions you need. Use only those names.
- `packages/ai/src/index.ts` and `packages/ai/src/llm/**`.
  - `TaskKind` adds `'contract' | 'matter' | 'watch' | 'insights' | 'connector' | 'space'`.
  - `ChatRequest.jsonSchema` gives structured outputs.
  - `ChatRequest.mock.reply` gives deterministic mock replies.
- `apps/api/src/app.module.ts`, and `apps/api/src/common/*` **except** the files assigned below.
- `apps/worker/src/main.ts`. It already registers your handler's `process` (queue consumer) and `tick(now)` (called about once a minute, under a Redis lock).
- `apps/web`:
  - `src/app/(app)/layout.tsx`
  - `components/shell/Sidebar.tsx` (nav entries for all Phase 2 routes already exist; guests only see Matters and Spaces)
  - `src/app/(app)/settings/page.tsx` (it mounts your settings section)
  - `components/ui/*`
  - `globals.css`
  - `lib/*`
- **Dependencies** are already installed, so do not run `pnpm add`:
  - `@node-saml/node-saml` and `cron-parser` (api)
  - `@modelcontextprotocol/sdk` (api and ai)
  - `fast-xml-parser` (ai)
  - `cron-parser` (worker)
  - `recharts` (web)

  If you truly need another dependency, say so in your report.

### Per agent

| Agent | Owns (create anything under these paths) |
|---|---|
| **S: Spaces** | `packages/shared/src/modules/spaces.ts`; `apps/api/src/spaces/**`, `apps/api/src/groups/**`; **`apps/api/src/common/screening.ts`**, **`apps/api/src/common/guest.guard.ts`**; `apps/web/src/app/(app)/spaces/**`, `apps/web/src/components/spaces/**`, `apps/web/src/components/settings/GroupsWallsSection.tsx` |
| **M: Matters** | `packages/shared/src/modules/matters.ts`; `packages/ai/src/modules/matters.ts` (+ `packages/ai/src/matters/**`); `apps/api/src/matters/**`, `apps/api/src/notifications/**`; `apps/worker/src/handlers/matters.ts`; `apps/web/src/app/(app)/matters/**`, `apps/web/src/components/matters/**`, `apps/web/src/components/comments/**`, `apps/web/src/components/shell/NotificationsBell.tsx` |
| **C: Contracts** | `packages/shared/src/modules/contracts.ts`; `packages/ai/src/modules/contracts.ts` (+ `packages/ai/src/contracts/**`); `apps/api/src/contracts/**`; `apps/worker/src/handlers/contracts.ts`; `apps/web/src/app/(app)/contracts/**`, `apps/web/src/components/contracts/**` |
| **W: Watch + Insights** | `packages/shared/src/modules/{watch,insights}.ts`; `packages/ai/src/modules/{watch,insights}.ts` (+ `packages/ai/src/{watch,insights}/**`); `apps/api/src/{watch,insights}/**`; `apps/worker/src/handlers/watch.ts`; `apps/web/src/app/(app)/{watch,insights}/**`, `apps/web/src/components/{watch,insights}/**` |
| **K: Connectors + schedules** | `packages/shared/src/modules/connectors.ts`; `packages/ai/src/modules/connectors.ts` (+ `packages/ai/src/connectors/**`); **`packages/ai/src/assist/tools.ts`** and **`packages/ai/src/agents/**`** (only to add connector tools; keep every Phase 1 behaviour); `apps/api/src/{connectors,schedules}/**`; `apps/worker/src/handlers/schedules.ts`; `apps/web/src/components/settings/ConnectorsSection.tsx`, `apps/web/src/components/connectors/**`, `apps/web/src/components/schedules/**`, `apps/web/src/app/(app)/agents/schedules/**` |
| **I: Identity (SSO + SCIM)** | `packages/shared/src/modules/identity.ts`; `apps/api/src/{sso,scim}/**`; **`apps/api/src/common/guards.ts`** (SessionGuard: refuse `users.active=false`) and **`apps/api/src/auth/**`** (SSO-enforced login, SSO discovery); `apps/web/src/components/settings/IdentitySection.tsx`, `apps/web/src/app/(auth)/sso/**` and the login page `apps/web/src/app/(auth)/login/page.tsx` (add "Continue with SSO") |

Each stub already exists and compiles. Replace it:
- `apps/api/src/<area>/<area>.module.ts`: `@Module({controllers: [], providers: []})`. Add your controllers.
- `packages/shared/src/modules/<m>.ts`: your zod schemas and DTOs. They are re-exported from `@edura/shared`.
- `packages/ai/src/modules/<m>.ts`: your AI functions. They are re-exported from `@edura/ai`.
- `apps/worker/src/handlers/<m>.ts`: `process(job)` and/or `tick(now)`.

**Name collisions:** everything is re-exported from one barrel. **Prefix your exported names** with the module (e.g. `ContractDTO`, `CreateContractSchema`, `reviewContract`, `MatterDTO`, `WatchItemDTO`). Never export generic names like `ItemDTO`, `listAll`, or `Status`.

---

## 2. Shared rules (all agents)

- **Access control:** every route checks access.
  - For Phase 2 resources, load the row scoped to `auth.workspace.id`, then call `access.resource(auth, type, id, ownerId, need, 'Matter')`. Here `type` is `'matter' | 'contract' | 'space'`. It returns `owner | admin | edit | view` or throws 404/403.
  - For lists, use `access.permissionFor(...)` to filter.
  - These calls apply ethical walls and space grants automatically, once agent S fills in `screening.ts`.
  - For Vault resources, reuse `access.project/file/thread/grid`.
  - Never trust ids from the client without a workspace-scoped lookup.
- **Roles:**
  - Viewers are read-only. `RolesGuard` blocks non-GET calls unless the route has `@AllowViewer()`.
  - Admin-only routes use `@Roles('owner','admin')`.
  - `guest` users (external collaborators) are limited by agent S's `GuestGuard`. Other agents must make sure their **list endpoints only return what the caller can access**. Guests own nothing, so they reach resources only via spaces or shares.
- **Audit:** every mutating route calls `audit.log(...)`, the same pattern as Phase 1 controllers (read `apps/api/src/common/audit.service.ts`). Use only `AUDIT_ACTIONS` names. Put detail in metadata.
- **Notifications:** call `notify({workspaceId, userIds, kind, title, body, link}, publishFn)` from `@edura/db`.
  - `publishFn = (uid, row) => publish(channel.notifications(uid), { type: 'notification', notification: row })` from `@edura/queue`.
  - Notify on: task assignment and review requests (M), space approvals and invites (S), contract review done (C), watch digests and high-relevance items (W), schedule run done or failed (K).
- **LLM calls:**
  - Use `callLLM(req, usageCtx)` from `packages/ai/src/llm/index.ts` (imported inside packages/ai) with `model: modelFor(tier, workspace.settings.allowedModelTiers)`.
  - Choose the tier:
    - `deep` for orchestration and drafting redlines or long text.
    - `standard` for per-item analysis.
    - `fast` for classification, relevance scoring and short summaries.
  - **For JSON replies, always pass `jsonSchema`** (structured outputs: every object needs `additionalProperties: false`, all properties `required`, nullable via `anyOf [{type:X},{type:'null'}]`, no min/max/length constraints). Then parse with `extractJson`.
  - Real Claude produced malformed free-form JSON in Phase 1. That is why this rule exists.
- **Mock mode** (no `ANTHROPIC_API_KEY`): every flow must still work end to end.
  - Every `callLLM` in your code passes `task: '<your kind>'` and `mock: { reply }`.
  - `reply` is a realistic, deterministic value **computed from the real inputs**. For example, a playbook finding that quotes the actual clause text found by retrieval, with a label decided by a simple keyword heuristic.
  - Mock text shown to users starts with `(mock) `.
- **Citations:** whenever output relies on document text, cite it like Phase 1.
  - Use `CitationRegistry` + `formatCitable` to give the model citable passages.
  - `buildCitations` + `verifyCitations` produce `Citation[]` (all exported from `@edura/ai`).
  - In the web, render with `components/assist/Markdown` (`{content, citations, onCite}`) and open passages with `components/doc-viewer/SourcePanel` (`{citation, citations?, onClose}`).
- **Retrieval:** use `hybridSearch`, `getFileText`, `getFileChunks`, `saveUpload`, `readFileContent` from `@edura/retrieval`. Ingest new uploads with `enqueueIngest({fileId})` and wait for `files.status === 'ready'` before analysis.
- **Live updates:** publish to Redis channels and expose SSE with `SseService` (see Phase 1 grids/agents controllers). Polling with React Query `refetchInterval` is acceptable where SSE is overkill.
- **Web UI:** same design system as Phase 1.
  - Reuse `@/components/ui` primitives (Button, Input, Textarea, Badge, Card, Dialog, Menu, Tooltip, PageHeader, EmptyState, Skeleton, Spinner, …).
  - Use the Tailwind tokens: `bg-surface`, `bg-surface-2`, `text-fg-muted`, `border-border`, `bg-accent`, `font-display`.
  - Requirements:
    - serif page titles via `PageHeader`
    - skeletons and empty states
    - keyboard focus
    - responsive to 1024px
    - dark mode
    - `api.get/post/patch/put/delete` from `@/lib/api`
    - React Query
    - `toast` from `sonner` for feedback
  - Look at `apps/web/src/app/(app)/vault/**` and `components/grid/**` for patterns.
  - Pages must not crash for viewers or guests. Hide actions they can't take.
- **Tests:** add Vitest tests for your logic: pure functions, AI mock flows, and controller behaviour.
  - API tests: follow `apps/api/test/api.e2e.test.ts`, which boots the app against the docker DB. Put yours in `apps/api/test/<area>.e2e.test.ts`.
  - Run your package tests and `pnpm --filter <pkg> typecheck`.
- **Builds:**
  - Command: `pnpm --filter <pkg>... build` (with the trailing `...` for deps).
  - Other agents build in parallel. If you see a transient error from another package's `dist` (ENOENT, partial `.d.ts`), wait 20s and retry.
  - Do not delete other packages' `dist`.
- **Running stack:** the lead runs the API (:4000), worker and web (:3000). **Do not start, stop or restart them**, and do not run `scripts/e2e-smoke.mjs`. For API behaviour, use your e2e tests, which boot their own app instance.
- **Secrets:** never log or return secrets: connector auth, SCIM tokens (shown once at creation), SAML certs are fine to show. Encrypt connector auth with the workspace data key: `encryptBytes`/`decryptBytes` with `workspaceDataKey()` from `@edura/retrieval`.

---

## 3. Module specifications

### S: Spaces (external collaboration, groups, ethical walls)

**Concepts:**
- A **space** is a shared room between the firm and an external party.
  - Members are internal users (`host` or `member`) and **guests**: users with workspace role `guest`.
  - Resources (projects, threads, grids, matters, contracts) are shared into a space with `view` or `edit`.
- **Two-sided approval:**
  - A resource shared into a space starts `pending`.
  - It needs one approval from a **host** (internal side) and one from a **guest** (external side), unless the space has no guests yet.
  - Store the rule in `spaces.metadata.requireGuestApproval`, default true.
  - Only `approved` resources grant access.
  - Either side can reject. A host can revoke.
- **Guests:**
  - A host invites a guest by email. This creates a workspace `invitations` row with role `guest`, plus a pending membership recorded in `spaces.metadata.pendingGuests`.
  - On signup or login with that email, Phase 1 already accepts invitations. When the guest first loads `/spaces`, attach them to the space with `space_members.role='guest'`.
  - Guests may only use:
    - `/auth/*`
    - `/spaces/**`
    - resources reachable through their spaces (`GET` routes of threads, projects, files, grids, matters, contracts, via AccessService)
    - `POST /threads/:id/messages` on threads shared with `edit`
    - comments and notifications
  - **GuestGuard** enforces this: an allow-list of route prefixes for role `guest`, 403 otherwise. Make sure guests cannot list workspace members, workflows, library, admin, sources, or connectors.
  - In `screening.ts`, `spacePermission` returns the best permission the user has for that resource through approved space resources.
  - Files inside a shared project are reachable through the project (already handled in AccessService).
- **Groups:**
  - Admins manage groups (name, description, members) at `/groups`.
  - SCIM (agent I) also writes groups. Respect `externalId`: groups with an `externalId` are read-only in the UI except for walls.
- **Ethical walls:**
  - Admins create walls: name and reason, the resources screened (projects, threads, grids, matters, contracts, spaces), and the principals screened out (users and groups).
  - `wallBlocks` returns true when an **active** wall lists the resource and the user (directly or via `group_members`) is a principal.
  - Walls override owner and admin. Admins can still *manage* walls, but cannot open walled resources if they are screened out.
  - Cache the per-request wall lookup (e.g. a small LRU keyed by userId with a 30s TTL, or one query per request). AccessService calls it on every check, so keep it cheap.
- **API:**
  - Spaces: `GET/POST /spaces`, `GET/PATCH/DELETE /spaces/:id`
  - Members: `POST /spaces/:id/members` (internal by email or guest invite), `DELETE /spaces/:id/members/:userId`
  - Resources: `POST /spaces/:id/resources` (request), `POST /spaces/:id/resources/:rid/approve|reject|revoke`
  - Activity: `GET /spaces/:id/activity` (audit rows for this space)
  - Groups: `GET/POST /groups`, `PATCH/DELETE /groups/:id`, `PUT /groups/:id/members`
  - Walls: `GET/POST /walls`, `PATCH/DELETE /walls/:id`
- **Web:**
  - `/spaces`: list and create.
  - `/spaces/[spaceId]`, with tabs:
    - **Resources:** shared items with approval state and approve/reject buttons for the right side, plus links that open the resource.
    - **Members:** invite internal or guest users.
    - **Activity.**
  - A guest-friendly layout: guests land on `/spaces` after login. Add a client redirect from `/` when `me.role === 'guest'`; put it in your own `spaces` code (e.g. a `GuestRedirect` component that your pages render), not in the frozen layout. Report if the layout must change.
  - Also share a resource *into* a space from the space page (pick from your projects, threads, matters, contracts).
  - `GroupsWallsSection` (admin settings): groups CRUD with member picker; walls CRUD with resource and principal pickers.
- **Tests:**
  - A guest cannot list projects they weren't given.
  - A guest sees a project after both approvals and not before.
  - A wall blocks the owner and an admin.
  - A guest gets 403 on `/admin`, `/workflows` and `/library`.

### M: Matters (legal work orchestration), comments, notifications

- **Templates:** seed **at least 4 system templates** on API boot (upsert by name, `workspaceId=null`), each with phases and tasks. Some tasks are `agent` tasks that name a system workflow from `SYSTEM_WORKFLOWS` (e.g. "MSA issues list", "Contract summary").
  - M&A due diligence
  - Commercial contract negotiation
  - Litigation: early case assessment
  - Regulatory inquiry response

  Workspaces can create their own templates, and a matter can be saved as a template.
- **Matters:** create from a template or blank. A matter gets phases and tasks, an optional linked Vault project (pick existing or create new), client name and matter number. Statuses are open, on_hold and closed.
- **Tasks:**
  - Fields: assignee (user, `client` guest user, or `agent`), due date, status, review gate, reviewer.
  - **Agent tasks:** "Run" starts an agent run (insert `agent_runs` like `POST /agents/runs` / `/workflows/:id/run` do, then `enqueueAgent({runId, action:'plan'})`). The context is the matter's project, and the task stores `agentRunId`.
  - `tick()` in `handlers/matters.ts` syncs agent tasks: when the run completes, set the task to `in_review` if it has a review gate, else `done`; when it fails, set `blocked`.
  - **Review gates:** moving a gated task to done requires reviewer approval. The flow is `in_review` → reviewer approves (done) or requests changes (`in_progress`). Notify the reviewer and assignee.
  - `tick()` also sends due-date reminders once per task, the day before it's due. Record the reminder in `tasks.metadata.reminded`.
- **AI** (`packages/ai/src/modules/matters.ts`): `draftMatterPlan({description, practiceArea})` uses the `deep` tier and structured outputs. It turns a plain-language description into phases and tasks with assignee types. Used by "Draft with AI" when creating a matter or template.
- **Comments:**
  - `GET/POST /comments?resourceType=&resourceId=`. Access is checked against the parent resource. Other modules call these endpoints for tasks, contracts, findings and spaces.
  - Resolve parents with `access.resource` / `access.project` etc.: `task` → its matter; `finding` → its contract; `space` → space membership.
  - `@mentions` (`@email`) notify the mentioned workspace members who can access the parent.
  - Ship `components/comments/CommentThread.tsx` with props `{ resourceType, resourceId }`. Other agents import it.
- **Notifications:**
  - Routes: `GET /notifications?unread=1`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET /notifications/stream` (SSE from `channel.notifications(userId)`).
  - `NotificationsBell`: a bell icon with an unread count in the sidebar header. Its popover lists items with links, mark read, and mark all read, with live updates.
- **API:**
  - Matters: `GET/POST /matters`, `GET/PATCH/DELETE /matters/:id`
  - Phases: `POST /matters/:id/phases`
  - Tasks: `POST /matters/:id/tasks`, `PATCH/DELETE /tasks/:id`, `POST /tasks/:id/run`, `POST /tasks/:id/review` (`{decision:'approve'|'changes', note}`)
  - Templates: `GET/POST /matter-templates`, `POST /matters/:id/save-template`, `POST /matters/draft-plan`
  - `GET /my-tasks`: tasks assigned to me across matters.
- **Web:**
  - `/matters`: list with filters (status, client), "New matter" dialog (template picker, Draft with AI, link project), and a "My tasks" tab.
  - `/matters/[matterId]`:
    - Header: client, number, status, linked project link.
    - **Board:** phases as columns, task cards with assignee avatar or agent badge, due date, review state. Drag to change status, or use a status menu (keyboard accessible).
    - **Task drawer:** details, assignee, run agent and live run status (link to `/agents/[runId]`), review actions, comments.
    - **Contracts** tab: the matter's contracts (read `contracts` by `matterId`; link to `/contracts/[id]`).
  - Guests (client assignees) can see and update tasks assigned to them in matters shared into their spaces.
- **Tests:**
  - Creating from a template creates phases and tasks.
  - An agent task run creates an `agent_run`.
  - A review gate blocks done until approved.
  - Mention notifications.
  - The notification read flow.

### C: Contracts (contract intelligence)

- **Playbooks:** CRUD for playbooks and ordered rules (topic, standard position, fallbacks, red flags, guidance, severity).
  - Seed **2 example playbooks per workspace on first visit**, or offer a "Create from template" button:
    - "Mutual NDA (recipient)"
    - "SaaS MSA (customer)"
  - Each has 8–12 realistic rules: liability cap, indemnity, termination, change of control, governing law, confidentiality term, data protection, IP ownership, assignment, payment terms, …
  - **Generate playbook from a gold-standard contract:** `deep` tier, structured output. It drafts rules from an uploaded template.
- **Intake:**
  - Upload a contract: `saveUpload` + `enqueueIngest`, optionally into a project or matter.
  - Create the `contracts` row and version 1.
  - A `fast`-tier call auto-detects title, counterparty and contract type, and suggests a playbook.
  - Status: `intake` → `reviewing` when review starts.
- **Review** (orchestrator-worker, `QUEUES.contract`):
  - **Orchestrator** (`action:'review'`):
    1. Wait until the file is `ready`.
    2. Create one `contract_findings` row per playbook rule (pending).
    3. Run the rules with bounded concurrency (6).
  - **Each rule:**
    1. Retrieve the relevant clauses (`hybridSearch` on the rule title + positions, scoped to the contract file, k≈8).
    2. A `standard`-tier structured call returns:
       - `label`: aligned / needs_review / deviates / not_found
       - `clauseText`: the exact text from the passages, or null
       - `explanation` with `[[c:n]]` markers
       - `suggestedRedline`: the replacement text that would make the clause meet the standard or fallback position. Null when aligned.
    3. Build and verify citations.
    4. Persist each finding and publish `{type:'contract.finding', ...}` to `channel.contract(id)`.
  - **After all findings:** a summary (`deep` tier, structured) gives an overall risk level, the top issues and a negotiation strategy, saved to `contracts.summary` (markdown with markers + citations in metadata). Set status `reviewed` and notify the owner.
  - **Obligations** (`action:'obligations'`): `standard` tier, structured. Extracts each party's obligations (party, description, category, dueDate, timing) with citations into `obligations`.
- **Redlines and versions:**
  - Accept or reject each suggested redline. Editing a redline sets status `accepted` with your edited text.
  - **Export redlined .docx:** build a Word document with **real tracked changes**: `w:del` for the original clause text, `w:ins` for the accepted redline, author "Edura". Use the `docx` package's revision support if it can (check its API for `InsertedTextRun`/`DeletedTextRun`). Otherwise generate the minimal WordprocessingML yourself.
  - The document is the contract text, with each accepted finding's `clauseText` replaced, where it is found exactly, by the deletion and insertion pair. Unaccepted text stays as is.
  - **Upload a new version** (counterparty markup): this creates `contract_versions` n+1, re-runs the review, and shows **negotiation history**, i.e. per rule, the label in each version (improved, worsened, unchanged).
- **API:**
  - Playbooks: `GET/POST /playbooks`, `GET/PATCH/DELETE /playbooks/:id`, `PUT /playbooks/:id/rules`, `POST /playbooks/generate` (multipart or `{fileId}`), `POST /playbooks/seed`
  - Contracts: `GET/POST /contracts` (multipart: file + playbookId? + projectId? + matterId?), `GET/PATCH/DELETE /contracts/:id`, `POST /contracts/:id/review` (`{findingIds?}`), `GET /contracts/:id/stream` (SSE), `PATCH /contracts/:id/findings/:fid` (`{status, suggestedRedline?}`), `POST /contracts/:id/versions` (multipart), `GET /contracts/:id/history`, `POST /contracts/:id/obligations`, `GET /contracts/:id/export?format=docx`
  - Obligations: `GET /obligations?status=&due_before=` (workspace-wide obligations register)
- **Web:**
  - `/contracts`: list (status, counterparty, playbook, label counts), an upload dialog, and a playbooks link.
  - `/contracts/[contractId]`:
    - Left: the findings list grouped by label, with coloured chips (Aligned green, Needs review amber, Deviates red, Not found grey) and filters.
    - Right: the selected finding: clause text, explanation with citation chips (SourcePanel), suggested redline as a **diff view** (deletions struck in red, insertions in green), Accept / Edit / Reject buttons, and comments (`CommentThread`).
    - Top: summary, Run review, New version, Export redline, History tab, Obligations tab.
  - `/contracts/playbooks` and `/contracts/playbooks/[id]`: a rule editor. Use `/contracts/obligations` for the register.
- **Tests:**
  - A mock review over a synthetic contract produces the right labels for rules with obvious matches.
  - Redline docx contains `w:ins` / `w:del`.
  - A new version creates the history.
  - Access checks.

### W: Watch (horizon scanning) + Insights (adoption analytics)

**Watch:**
- **Feeds:**
  - Seed system feeds (`workspaceId=null`) on API boot. Use real, free endpoints:
    - Federal Register API (`https://www.federalregister.gov/api/v1/documents.json?order=newest&per_page=50`, kind `federal_register`)
    - SEC press releases RSS (`https://www.sec.gov/news/pressreleases.rss`; send `SEC_USER_AGENT`)
    - FTC press releases RSS
    - EUR-Lex / European Commission press corner RSS, if one works
    - UK FCA news RSS
  - Verify each URL with a real fetch during development. Drop any that fail, and say so in your report.
  - Admins can add custom RSS/Atom feeds.
  - Parse with `fast-xml-parser`. Use a 15s timeout and a polite User-Agent. On failure, set `lastError` and don't crash.
- **Fetch:**
  - `tick()` enqueues `fetch` for each enabled feed every 30 minutes (use `lastFetchedAt`).
  - `process('fetch')` upserts `watch_items` (dedupe on guid or link), then enqueues `score`.
- **Profiles:** users describe what they track (e.g. "US privacy and data-protection rules affecting SaaS clients; FTC enforcement") and pick feeds.
- **Scoring:**
  - `process('score')` scores each new item against each profile that includes its feed.
  - Use the `fast` tier with structured output: relevance high/medium/low/none plus a one-sentence rationale. Batch up to 20 items per call.
  - Insert `watch_matches`, skipping `none`.
  - **Notify** the profile owner for `high` items.
  - The mock scores by keyword overlap between the profile and the item.
- **Digests:**
  - `tick()` sends daily or weekly digests per profile (`lastDigestAt`).
  - One notification per digest, linking to `/watch?profile=...`, with an LLM summary (`fast` tier) of the high and medium items.
- **Actions on an item:**
  - **Draft client email** (`standard` tier, streamed or plain): a short client alert email based on the item text. It can be copied or saved to Library.
  - **Save to Vault**: pick a project, then the item text is saved as a `.md` file via `saveUpload` + `enqueueIngest`.
  - **Dismiss** and **Mark read**.
- **API:**
  - Feeds: `GET /watch/feeds`, `POST /watch/feeds` (admin), `PATCH/DELETE /watch/feeds/:id` (admin), `POST /watch/feeds/:id/refresh`
  - Profiles: `GET/POST /watch/profiles`, `PATCH/DELETE /watch/profiles/:id`
  - Items: `GET /watch/items?profileId=&relevance=&status=&q=&cursor=`, `PATCH /watch/matches/:id` (`{status}`), `POST /watch/items/:id/draft-email` (`{profileId?}`), `POST /watch/items/:id/save-to-vault` (`{projectId}`)
- **Web:** `/watch` is a feed reader.
  - Left: profiles plus "New profile".
  - Centre: the items list with relevance chips (High red, Medium amber, Low grey), source and date, and filters.
  - Right: the item detail with the rationale, the original link, and the action buttons.
  - The empty state explains how to create a profile.
  - Admins get "Manage feeds".

**Insights** (admins only, `@Roles('owner','admin')`):
- **Metrics** from `usage_events` and `audit_events`:
  - active users (DAU/WAU/MAU)
  - actions by feature over time (assist messages, grid runs, workflows, agents, contracts, matters)
  - top users
  - usage by group (`group_members`)
  - model and token usage
  - estimated cost
- **ROI calculator:**
  - Admin-set minutes saved per action type and an hourly rate, stored in `workspaces.settings`. `WorkspaceSettings` is frozen: tolerate missing fields and store the values under the key `roi` via a dedicated route `PUT /insights/roi`.
  - Do **not** use `PUT /admin/settings`; its zod schema would strip the key. Update the jsonb with `jsonb_set` or merge in SQL.
  - It shows hours saved and value over the period.
- **Ask about usage** (natural-language questions over usage):
  - The `fast` tier with structured output maps the question to a **whitelisted query spec**: metric (from a fixed list), groupBy (from a fixed list), period, and filters.
  - The server runs the fixed, parameterised SQL for that spec.
  - **Never run model-written SQL.**
  - Return a chart spec plus a one-paragraph answer.
- **API:** `GET /insights/overview?days=`, `GET /insights/timeseries?metric=&days=&groupBy=`, `GET /insights/users?days=`, `GET /insights/groups?days=`, `GET/PUT /insights/roi`, `POST /insights/ask` (`{question}`)
- **Web:** `/insights`:
  - KPI tiles
  - recharts line or area charts by feature
  - top users and groups tables
  - an ROI card with editable assumptions
  - an "Ask about usage" box that renders the returned chart

  Follow the dataviz rules: calm palette from the design tokens, readable axes, tooltips, light and dark.
- **Tests:**
  - Feed parsing (RSS and Atom fixtures, Federal Register JSON).
  - Dedupe.
  - Mock scoring.
  - Insights ask maps to whitelisted specs only, with an injection attempt in the question.
  - ROI maths.

### K: Connectors (MCP) + scheduled agents

**Connectors:**
- **Registry** (admin): name, MCP server URL (Streamable HTTP), optional Authorization header value (encrypted at rest), enabled.
  - "Test connection" connects with `@modelcontextprotocol/sdk` (`Client` + `StreamableHTTPClientTransport`), runs `listTools`, and stores `toolsCache`.
  - The admin then ticks **allowed tools**, and for each allowed tool whether it **requires confirmation**.
  - Only HTTPS URLs are allowed, plus `http://localhost` in development.
  - Block private-network targets other than localhost (SSRF guard: resolve DNS and reject 10/8, 172.16/12, 192.168/16, 169.254/16 and link-local).
- **In Assist and agents:**
  - When the workspace has enabled connectors with allowed tools, expose them to the model as tools named `mcp__<connectorSlug>__<tool>`, using the cached input schema.
  - Do this in `assist/tools.ts` and in the agent executor. **Do not change Phase 1 tool behaviour.**
  - Calling one runs the tool through a short-lived MCP client (30s timeout). Truncate the result to 20k characters and make it citable as a source snippet (`source_snippets` row, `sourceId: 'connector:<id>'`), so citations still work.
  - Every call is audited (`connector.tool_call` with connector, tool and the argument keys, not the values).
- **Confirmation:**
  - **Agents:** for a confirm-required tool, pause the run in `awaiting_input` with `pendingQuestion` "Allow <tool> with <args summary>?" and options Allow / Deny. Reuse the Phase 1 answer flow (`/agents/runs/:id/answer`). On Allow, execute the call; on Deny, return a tool error to the model.
  - **Assist** (synchronous): don't call confirm-required tools. Return a tool result saying confirmation is needed, and tell the user to run it as an agent task. Keep it simple and safe.
- **API** (admin): `GET/POST /connectors`, `PATCH/DELETE /connectors/:id`, `POST /connectors/:id/test`, plus `GET /connectors/available` (non-admin: enabled connectors and their allowed tools, without secrets).
- **Web:** `ConnectorsSection` (settings) has a list, an add/edit dialog, test results, and a tool table with Allowed and Confirm toggles. The Assist Sources popover is frozen, so connector tools need no picker; they are available automatically when allowed.
- **Test MCP server:** add a tiny in-process MCP server in your tests (the SDK's `McpServer` over Streamable HTTP on a random port) with an `echo` tool and a `lookup_matter` tool. Use it for unit and e2e tests. Also ship it as `apps/api/scripts/dev-mcp-server.mjs`, so the lead can register it locally.

**Scheduled agents:**
- Users create schedules: name, task, context (sources and projects), optional workflow, cron (5-field) with timezone, auto-approve, enabled.
- Validate the cron with `cron-parser` and compute `nextRunAt`.
- `tick()` in `handlers/schedules.ts` finds due schedules (`enabled AND nextRunAt <= now`), then for each:
  1. Inserts an `agent_runs` row like `POST /agents/runs` and enqueues `plan`.
  2. If `autoApprove`, a follow-up mechanism approves once planned. Simplest: record `metadata.autoApproveRunId`, and on later ticks, when that run is `awaiting_approval`, set the plan approved, status running, and enqueue `execute`. Mirror what `POST /agents/runs/:id/approve` does.
  3. Updates `lastRunAt`, `lastRunId` and `nextRunAt`.
  4. Notifies the user when the run completes or fails, again found on later ticks.
- **API:** `GET/POST /agent-schedules`, `PATCH/DELETE /agent-schedules/:id`, `POST /agent-schedules/:id/run-now`
- **Web:** `/agents/schedules`: a list and editor with a cron helper (presets: daily 8am, weekdays 9am, weekly Monday, plus custom), next-run preview and the last run with a link. Add a link to it from the Agents page header. You can't edit `/agents/page.tsx` (W2 file, frozen). Add the link in your schedules page, and report the one-line header link you want added.
- **Tests:**
  - Connector SSRF guard.
  - Encryption round trip.
  - `listTools` against the test server.
  - Tool exposure and naming.
  - A confirm-required tool pauses an agent run.
  - Cron next-run maths.
  - A due schedule creates a run.

### I: Identity (SAML SSO + SCIM 2.0)

**SAML SSO** (`@node-saml/node-saml`, SP-initiated):
- **Admin config** (`sso_configs`): IdP entity ID, SSO URL, X.509 certificate, email domains, enforce, JIT provisioning, default role.
  - Show the SP metadata: entity ID `${API_PUBLIC_URL}/api/sso/metadata/:workspaceId` and the ACS URL `${API_PUBLIC_URL}/api/sso/acs/:workspaceId`.
  - Use `process.env.API_PUBLIC_URL`, default `http://localhost:4000`.
- **Login flow:**
  1. `POST /auth/sso/discover` (`{email}`) returns `{ssoUrl}` when the email domain matches an enabled config.
  2. `GET /sso/login/:workspaceId` redirects to the IdP with an AuthnRequest and a RelayState.
  3. `POST /sso/acs/:workspaceId` validates the response with node-saml: signature, audience, conditions, a replay check on the assertion ID (stored in Redis with a TTL), and clock skew 2 minutes.
  4. It maps NameID or the email attribute to a user, JIT-creates them if enabled, and ensures a membership with the default role.
  5. It creates the session cookie exactly like `/auth/login` does, then redirects to `WEB_ORIGIN`.
  6. Audit `sso.login`.
- **Enforced SSO:** password login (`/auth/login`) is refused with a clear message for users whose email domain is in an *enforced* config, except workspace owners (break-glass).
- **Web:**
  - The login page gets "Continue with SSO". It asks for the email, calls discover, and redirects. Keep the existing password form.
  - `/sso/callback` pages for errors as needed.
  - `IdentitySection` (settings): the SSO form, the SP metadata/ACS copy fields, and a test-login button.
- **Testing:** generate a self-signed IdP key and certificate in the test (node `crypto`), build and sign a SAML Response yourself (node-saml's test helpers, or `xml-crypto`, which node-saml depends on), and post it to ACS. Cover: valid → session; bad signature → 401; wrong audience → 401; replay → 401; JIT off with an unknown user → 403.

**SCIM 2.0** (`/scim/v2`, RFC 7643/7644 subset, bearer token):
- **Tokens:** admins create SCIM tokens in `IdentitySection` (shown once, stored as sha256), list them, and revoke them. Audit `scim.token`.
- **Routes:**
  - `GET /scim/v2/ServiceProviderConfig`, `/ResourceTypes`, `/Schemas`
  - `GET/POST /scim/v2/Users`, `GET/PUT/PATCH/DELETE /scim/v2/Users/:id`
  - `GET/POST /scim/v2/Groups`, `GET/PUT/PATCH/DELETE /scim/v2/Groups/:id`
- **Behaviour:**
  - Support the `filter=userName eq "x"` and `filter=displayName eq "x"` filters, plus pagination with `startIndex` and `count`.
  - Deactivation (`active:false`) sets `users.active=false` and deletes the user's sessions. `DELETE` removes the membership.
  - Groups map to `groups` and `group_members` with `externalId`.
  - Use SCIM error responses and content type `application/scim+json`.
  - These routes are `@Public()` for the session guard; add your own bearer-token guard. Audit `scim.provision`.
- **SessionGuard** (you own `guards.ts`): refuse sessions of users with `active=false` (401). Keep everything else identical.
- **Tests:**
  - SCIM create, filter, patch active=false then login fails, groups membership.
  - Token revoke.
  - The SSO cases above.
  - Enforced-SSO password refusal.

---

## 4. Definition of done (each agent)

1. Your features work end to end in **mock mode** (no API key), and your code is correct for real Claude: structured outputs, citations.
2. Your package tests pass, `typecheck` is clean for every package you touched, and the Phase 1 tests still pass: `pnpm --filter @edura/api test`, `pnpm --filter @edura/ai test`.
3. No edits outside your ownership. Requested changes are listed in your report.
4. A short report covering:
   - what you built (routes, pages)
   - how you tested it (commands plus results)
   - any limitation or stub, stated plainly
   - requested changes to frozen files (exact diff)
   - anything the lead must do to verify it in the browser (demo steps)
