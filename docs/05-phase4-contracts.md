# Edura Legal: Build Contracts (Phase 4)

Phase 4 adds four areas:
- **Research and citator**
- **Agent Builder**
- **Contract precedent bank**
- **Channels and DMS sync**

Each area is built by one agent, end to end. The background is in `docs/research/05-phase4-features.md`. Everything in `docs/02`, `docs/03` (especially section 2) and `docs/04` (section 2) still applies.

Phases 1–3 work. **Do not break them.** Run the existing tests for every package you touch.

**Status:** the scaffold in §1 exists and builds.
- **Tables:** `packages/db/src/schema-phase4.ts`, migration `0004_phase4.sql`, applied.
- **Plumbing:** queues, SSE channels, audit actions and `TaskKind`s.
- **Stubs:** shared, ai and api module stubs; worker handlers registered in `main.ts`; a Research nav entry; Settings tabs "Integrations" and "Agent approvals".

**Differences from the first draft:**
- **Agent sharing** uses its own table, `custom_agent_shares` (`agentId`, `userId`, `level: run | view | edit | full`), not `shares`.
- **`custom_agents`** also has `handle` (the @-mention name, unique per workspace), `history` (earlier versions) and `archived`.
- **`playbook_recommendations`** also has `title` and `proposal`.
- **`slack_installations`** also has `actingUserId`: the Edura user the bot acts as, whose access limits answers.
- **Raw bodies:** the API keeps the raw request bytes as `req.rawBody` (Nest `rawBody: true`) for webhook signatures. URL-encoded bodies are parsed (Slack). `/api/channels/email/**` accepts JSON up to 40 MB.

**Frozen (lead only), as in Phase 3:**
- `packages/db/**`, `packages/queue/**`
- `packages/shared/src/{enums,api,dto,stream,citations,index}.ts`
- `packages/ai/src/{index.ts,llm/**,citations.ts,verify.ts}`
- `packages/retrieval/**`
- `apps/api/src/{app.module.ts,app.factory.ts,auth/**,common/**}`
- `apps/worker/src/main.ts`
- `apps/web`: `components/ui/*`, `lib/*`, `globals.css`, `components/shell/*`, `src/app/(app)/layout.tsx`, `src/app/(app)/settings/page.tsx`

New dependencies need the lead (say so in your report). `express` is now a direct API dependency.

---

## 1. Scaffold (created by the lead) and ownership

### Tables (migration `0003_phase4.sql`; every table has `metadata jsonb`)

- **Research:**
  - `research_runs`: `workspaceId`, `userId`, `threadId?`, `question`, `jurisdictions[]`, `sources[]`, `projectIds[]`, `status` (`planning | awaiting_approval | running | done | failed | cancelled`), `plan` (jsonb steps), `report` (markdown), `citations` (Citation[]), `error`, timestamps.
  - `case_treatments`: a cache keyed by (`citedOpinionId`, `citingOpinionId`). Fields: `treatment` (`followed | distinguished | criticized | questioned | limited | overruled | cited | unknown`), `evidence` (the citing passage), `model`, `checkedAt`.
  - `cite_checks`: `workspaceId`, `userId`, `sourceKind` (`message | file | text`), `sourceId?`, `status`, `results` (jsonb per citation), timestamps.
- **Agent Builder:**
  - `custom_agents`: `workspaceId`, `ownerId`, `name`, `description`, `instructions`, `inputs` (field schema like Intake fields), `knowledge` (`{projectIds, fileIds, sources, playbookIds}`), `outputTemplate` (markdown section outline), `nudges` (`{requiredInputs[], confirmBefore[]}`), `parallel` (`{enabled, maxWorkers, splitBy: 'document' | 'none'}`), `visibility` (`private | shared | published`), `publishStatus` (`draft | pending | approved | rejected`), `version`, timestamps.
  - Sharing uses `shares` with `resourceType 'agent'` and permissions `run | view | edit | full`. The share permission widens to these for agents; the lead adds that to shared types.
  - `agent_runs.metadata.customAgentId` links a run to its agent.
- **Precedent bank:**
  - `precedent_positions`: `workspaceId`, `contractId`, `playbookRuleId?`, `topic`, `positionSummary`, `normalized` (jsonb such as `{capMonths: 12}` or `{noticeDays: 30}`), `clauseText`, `counterparty`, `executedAt`, `sourceFileId`, `citations`.
  - `playbook_recommendations`: `workspaceId`, `playbookId`, `ruleId`, `kind` (`relax_standard | add_fallback | tighten`), `rationale`, `evidence` (positionIds[]), `status` (`open | accepted | dismissed`), `decidedBy`.
- **Channels and DMS:**
  - `channel_inboxes`: `workspaceId`, `kind` (`email`), `address`/`token`, `target` (`intake | matters`), `secretHash`, `enabled`.
  - `outbound_messages`: `workspaceId`, `channel` (`email | slack`), `to`, `subject`, `body`, `threadKey`, `status` (`queued | sent | failed | logged`), `providerId`, `error`.
  - `slack_installations`: `workspaceId`, `teamId`, `botTokenEnc`, `signingSecretEnc`, `defaultProjectIds`, `enabled`.
  - `dms_connections`: `workspaceId`, `userId`, `provider` (`google_drive | sharepoint`), `accountEmail`, `tokensEnc`, `status`.
  - `dms_syncs`: `connectionId`, `projectId`, `remoteFolderId`, `remotePath`, `cursor` (delta or page token), `schedule` (`hourly | daily | manual`), `status`, `lastSyncAt`, `error`.
  - `dms_items`: `syncId`, `remoteId`, `fileId`, `etag`, `remotePath`, `removedAt`.

### Other scaffold

- **Queues:** `research` (`plan | run`), `citecheck`, `precedent` (`extract | recommend`), `dms` (`sync`), `channels` (`deliver | inbound`).
- **SSE channels:** `channel.research(runId)` and `channel.citecheck(id)`.
- **Audit actions:** `research.*`, `citecheck.run`, `agent_builder.*`, `precedent.*`, `channel.*`, `dms.*`.
- **Navigation:** Research (`/research`); Agents gets a "Builder" sub-route (`/agents/builder`); Contracts gets "Portfolio" (`/contracts/portfolio`).
- **Settings tabs:** "Integrations" (admin: email inbox, Slack, DMS connections) and "Agent approvals" (admin).

### Ownership

| Agent | Owns |
|---|---|
| **R: Research and citator** (Opus) | shared `modules/research.ts`; ai `modules/research.ts` + `src/research/**`, `src/citator/**`; `packages/sources/src/courtlistener*.ts` (extend the client with citation lookup and the citing graph; keep `search` unchanged); api `src/research/**`, `src/citator/**`; worker `handlers/research.ts`, `handlers/citecheck.ts`; web `app/(app)/research/**`, `components/research/**`, `components/citator/**` |
| **B: Agent Builder** (Opus) | shared `modules/agent-builder.ts`; ai `modules/agent-builder.ts` + `src/agent-builder/**`; **`packages/ai/src/agents/**`** (add custom-agent runs, a parallel `map` step and nudges; keep every Phase 1/2 behaviour); **`packages/ai/src/assist/**`** (only the @-mention of agents and the suggested-agent chip); api `src/agent-builder/**`; web `app/(app)/agents/builder/**`, `components/agent-builder/**`, the `components/assist/PromptBox.tsx` @-mention menu (P's dictation stays), `components/settings/AgentApprovalsSection.tsx` |
| **C: Precedent bank** (Haiku). Also: move the duplicated contract-creation logic into an exported `ContractsService.createFromUpload(auth, upload, {playbookId, projectId, autoReview})` (also usable from a file id). `apps/api/src/addin/addin.controller.ts` (playbook review) and `apps/worker/src/handlers/intake.ts` each repeat it; report the exact switch-over diffs for those files instead of editing them. | shared `modules/precedent.ts`; ai `modules/precedent.ts` + `src/precedent/**`; **the Phase 2 Contracts module** (`packages/ai/src/contracts/**`, `apps/api/src/contracts/**`, `apps/worker/src/handlers/contracts.ts`, `apps/web/src/app/(app)/contracts/**`, `components/contracts/**`); worker `handlers/precedent.ts` |
| **X: Channels and DMS** (Opus) | shared `modules/channels.ts`, `modules/dms.ts`; ai `modules/channels.ts`; api `src/channels/**`, `src/dms/**`, `src/slack/**`; worker `handlers/dms.ts`, `handlers/channels.ts`; web `components/settings/IntegrationsSection.tsx`, `components/integrations/**`; mock providers under `apps/api/test/fakes/**` |

---

## 2. Rules (in addition to earlier phases)

- **No real third-party credentials exist in this environment** (no CourtListener token, Slack app, Google or Microsoft app, or mail provider).
  - Every integration has an interface with a real HTTP implementation and a **fake** used in tests: a local HTTP server that imitates the provider's API shapes from the research notes.
  - Each feature degrades clearly when it isn't configured: "Connect Slack in Settings → Integrations", not a crash.
- **Secrets:** OAuth tokens, bot tokens and signing secrets are encrypted with the workspace data key (`encryptBytes` / `workspaceDataKey`) and never returned by the API (show only "configured").
- **Webhooks:**
  - Verify every inbound webhook: Slack signing (`v0` HMAC, 5-minute window, constant-time compare), and an email provider's basic-auth secret or HMAC.
  - Reject replays and cap body sizes.
  - Webhook routes are `@Public()` and identify the workspace only through the verified secret.
- **AI-derived legal signals** (case treatment, precedent benchmarks) always show their evidence (the citing passage, or the deals counted) and a short note that they are AI-assessed. Never present them as authoritative.
- **Cost control:**
  - Research runs show the plan and need approval before the run phase (like agents), with a step budget (max searches and max tokens).
  - The citator caches treatments in `case_treatments` and caps the citing opinions fetched per case (default 25, most recent first).

---

## 3. Module specifications

### R: Research and citator

- **Research run** (`/research`):
  1. The user asks a question, picks jurisdictions, sources and optional Vault projects.
  2. **Plan:** the deep tier returns the sub-questions and the searches per source. The plan is shown, editable and approved.
  3. **Run:** the searches run iteratively. Results are read, follow-up searches are generated (up to the budget), and the passages are registered as citables.
  4. **Report:** the deep tier writes a markdown report with sections (Summary, Analysis, Authorities, Open questions, Next steps). Every claim is cited, and citations are verified (`verifyCitations`).
  5. Progress streams over SSE.
  6. The report can be exported to .docx, or opened in an Assist thread to continue.
- **Citator:**
  - It runs on text, an uploaded file, or an Assist message.
  - **Find the citations:** extract case citations with CourtListener citation lookup, falling back to a TypeScript regex for common US reporters.
  - **Gather citing passages:** for each resolved opinion, take the citing opinions from the citation graph (capped), fetch their text, and take the passage around each reference.
  - **Classify treatment:** the standard tier, `jsonSchema`, cached in `case_treatments`.
  - **Aggregate into a flag:**
    - `red`: overruled or abrogated by a higher or same court.
    - `amber`: criticized, questioned, limited or distinguished.
    - `green`: followed.
    - `grey`: no data or not resolved.
  - **Report:** each citation with its flag, the counts per treatment, and the evidence passages linked to CourtListener, plus the "AI-assessed" note.
  - It's available as "Cite check" on Assist answers and drafts, on Vault files (briefs), and on the research page.

### B: Agent Builder

- **Builder** (`/agents/builder`):
  - Name, description, instructions, input fields (the field builder can be reused from the Intake settings pattern), knowledge (projects, files, sources, playbooks), output template, nudges (required inputs and actions that need confirmation), parallel mode, and a test-run panel.
  - Versioning: each save is a new version, and runs record which version they used.
- **Sharing:** run, view, edit or full access through shares. Publishing to the whole workspace needs admin approval. The Settings → "Agent approvals" tab is a queue and an oversight list (last run, runs count, owner) with a CSV export.
- **Running:**
  - From the Agents tab, or by **@-mentioning** an agent in the Assist prompt, which starts a custom agent run with the thread's context.
  - **Suggested agent:** when an Assist prompt matches an agent the user can run (fast-tier classification over agent names and descriptions), a chip suggests it.
- **Parallel `map` step:** split the work over the documents of the knowledge or context. The documents run in N concurrent sub-tasks (max workers), each with citations, and a reduce step merges them into the output template.
- **Nudges:** missing required inputs, and confirmation before configured actions, use the existing pending-question mechanism.

### C: Precedent bank

- **Executed contracts:** a contract marked `signed` (or uploaded as "executed") gets its positions extracted per playbook rule into `precedent_positions`.
  - The `normalized` values cover common topics: cap in months of fees, liability carve-outs, notice days, term months, governing law, auto-renewal.
  - Every position cites the clause.
- **In a review:** each finding shows a **benchmark**: how many executed deals accepted this position or something close, with the latest examples and a small distribution chart (recharts) of the normalized values. The labels are aligned with precedent, push-back point, or escalate.
- **Recommendations:** when at least 3 deals in the last 12 months accepted a position the playbook flags, create a `playbook_recommendation` with the evidence. Reviewers accept it (which updates the rule) or dismiss it. Recommendations are never applied automatically.
- **Portfolio** (`/contracts/portfolio`):
  - risk exposure by severity and counterparty
  - most-negotiated clauses
  - review volume and turnaround (created → reviewed → signed)
  - drift of key terms over time
  - upcoming renewals and notice dates (from obligations)

### X: Channels and DMS

- **Email:**
  - **Inbound:** a per-workspace inbound address token. The webhook `POST /api/channels/email/:token` takes a Postmark-style JSON body (adapters can be added for others) and checks a secret (basic auth or header).
    - New messages create Intake requests (`channel 'email'`, attachments saved).
    - Replies are matched by `In-Reply-To`/`References` or a `[REQ-0001]` subject tag, and post a requester message.
    - Matter task notification replies add a task comment.
  - **Outbound:** a transport interface. The `log` driver (default) stores to `outbound_messages`, viewable in Settings. An `smtp` or provider driver is used when configured. Requester updates and notifications to portal and email requesters go out through it, with a stable `Message-ID` and the reference in the subject.
- **Slack:**
  - **Events:** `POST /api/slack/events`, with signature verification, url_verification and `app_mention`.
    - An `app_mention` gets an Assist answer in the thread (default projects from the installation), with citations as links.
    - "request: …" creates an Intake request.
  - **Setup:** an admin pastes the bot token and signing secret (encrypted) in Settings → Integrations.
  - **Teams:** documented as a follow-up, with the interface ready.
- **DMS sync:**
  - **Connect:** OAuth 2.0 per user, Google Drive (`drive.readonly`) or Microsoft Graph (`Files.Read.All`, delegated). The tokens are encrypted and refreshed.
  - **Choose:** a remote folder, synced to a Vault project with a schedule.
  - **Sync is one-way:**
    - New or changed files are downloaded (Google Docs exported to .docx), saved, and ingested; a changed file replaces the earlier version.
    - Remote deletions remove the Vault file.
    - Google Drive uses change tokens and Graph uses delta.
  - **Permissions:** only folders the connecting user can read are synced. The Vault project's own permissions apply inside Edura. Each file keeps its source link and remote path.
  - **Settings:** connection status, last sync, errors, "Sync now".
  - **Tests:** fake Drive and Graph servers.
