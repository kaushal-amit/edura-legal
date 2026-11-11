# Edura Legal: Build Contracts (Phase 5)

Phase 5 adds four areas:
- **Legal knowledge graph**
- **Quality and evals**
- **Live sync and Teams**
- **Enterprise hardening**

Each area is built by one agent, end to end. The background is in `docs/research/06-phase5-features.md`. Everything in `docs/02`–`docs/05` (shared rules) still applies.

Phases 1–4 work, and every end-to-end script passes on real Claude. **Do not break them.** Run the existing tests for every package you touch.

**Status:** the scaffold in §1 exists and builds, and all 596 tests pass.
- **Tables:** `packages/db/src/schema-phase5.ts`, migration `0005_phase5.sql`, applied.
- **Plumbing:** queues `graph`, `eval`, `siem` and `mail` (`enqueueGraph`, `enqueueEval`, `enqueueSiem`, `enqueueMail`) and `channel.evalRun(runId)`; audit actions (`graph.*`, `eval.*`, `dms.watch`, `teams.*`, `mail.*`, `security.*`); and `TaskKind`s `graph | eval | eval_judge | mail | teams | security`.
- **Stubs:** shared, ai and api module stubs; worker handlers registered; navigation (Graph, Quality for admins); Settings tabs "Security" (admin) and "Mailboxes" (personal).

**Differences from the first draft:**
- **Customer-key hook:** it lives in `@edura/retrieval`, where every data key is unwrapped. Use `setDataKeyResolver(resolver)` and `invalidateWorkspaceDataKey(id?)`. A resolver returns the data key, or `null` for the local master key, or throws when the customer key is revoked. Keys resolved this way are cached for 5 minutes.
- **LLM hooks:** `setPromptFilter`, `setUsageGuard`, `PolicyBlockedError` (status 422) and `UsageLimitError` (status 429 with `resetAt`) are exported from `@edura/ai`. They run only for calls with a `workspaceId`. A test is in `packages/ai/test/policy-hooks.test.ts`.
- **`eval_sets`** has a `slug`, unique per workspace; null means a built-in set.
- **Table fields:**
  - `eval_runs` has `estimateUsd` and `costUsd`.
  - `dms_watches` has `externalId` and `resourceId`.
  - `workspace_keys` has `wrappedByCustomerKey`.
  - `dlp_policies` has `customPatterns`.
  - `siem_destinations` has `cursor`, `lastShippedAt` and `name`.
  - `usage_limits` has `enabled`.
- **Test isolation:**
  - BullMQ queues use `queuePrefix()` from `EDURA_QUEUE_PREFIX`.
  - The api, ai and worker vitest configs set `bull-test`, so jobs your tests enqueue are never taken by the dev worker.
  - Run sync paths directly in tests, as the existing e2e tests do.
- **DLP redaction and citations:** redacting document passages changes what the model can quote. Redact user-authored text (prompts and instructions) by default, and only redact source passages in "block" or a stricter option, explaining the effect on citations.

**Frozen (lead only):**
- `packages/db/**`, `packages/queue/**`
- `packages/shared/src/{enums,api,dto,stream,citations,index}.ts`
- `packages/ai/src/{index.ts,llm/**,citations.ts,verify.ts}`
- `packages/retrieval/**`, except S's `storage*` region routing
- `apps/api/src/{app.module.ts,app.factory.ts,auth/**,common/**}`
- `apps/worker/src/main.ts`
- `apps/web`: `components/ui/*`, `lib/*`, `globals.css`, `components/shell/*`, `src/app/(app)/layout.tsx`, `src/app/(app)/settings/page.tsx`

**Bootstrap registration** (the prompt filter, usage guard, key resolver and storage routing): S provides `registerSecurityHooks()` from `apps/api/src/security/**`, and the lead calls it from the API and worker bootstrap. Report the exact call.

---

## 1. Scaffold (lead) and ownership

### Tables (migration `0005_phase5.sql`; every table has `metadata jsonb`)

- **Knowledge graph:**
  - `kg_nodes`: `id`, `workspaceId?` (null = public law shared by all workspaces), `kind` (`case | act | provision | court | judge | entity | document | contract | matter | concept`), `externalKey` (e.g. `cl:opinion:123`, `celex:32016R0679`, `celex:32016R0679:art46`), `label`, `data` jsonb, `updatedAt`. Unique on (`workspaceId`, `kind`, `externalKey`).
  - `kg_edges`: `id`, `workspaceId?`, `fromId`, `toId`, `kind` (`cites | treats | amends | repeals | implements | interprets | based_on | party_to | mentions | about | supersedes`), `treatment?`, `weight`, `evidence` jsonb (passage, source and date), `source` (`citator | eurlex | contract | chronology | research | manual`), `createdAt`. Unique on (`fromId`, `toId`, `kind`).
- **Evals:**
  - `eval_sets`: `workspaceId?` (null = built-in), `feature` (`assist | grid | contract_review | chronology | research | agent`), `name`, `description`, `version`.
  - `eval_cases`: `setId`, `input` jsonb, `expected` jsonb (expected values, required citations and facts), `rubric` jsonb (criteria with anchored levels), `fixtures` jsonb (documents to seed).
  - `eval_runs`: `workspaceId`, `setId`, `status`, `mode` (`live | batch`), `models` jsonb, `totals` jsonb, `costUsd`, `startedAt`, `finishedAt`, `error`.
  - `eval_results`: `runId`, `caseId`, `output` jsonb, `scores` jsonb, `judge` jsonb (rationale, model, cached), `durationMs`, `costUsd`.
- **Live sync and Teams:**
  - `dms_watches`: `syncId`, `provider`, `channelId`/`subscriptionId`, `resourceId`, `secretHash` (`clientState` or channel token), `expiresAt`, `status`.
  - `teams_installations`: `workspaceId`, `tenantId`, `botAppId`, `botSecretEnc`, `actingUserId`, `defaultProjectIds`, `enabled`.
  - `mailbox_connections`: `workspaceId`, `userId`, `provider` (`gmail | outlook`), `accountEmail`, `tokensEnc`, `watch` jsonb, `status`.
  - `mail_filings`: `connectionId`, `messageId`, `threadId`, `projectId?`, `matterId?`, `fileIds[]`, `filedBy`, `createdAt`.
- **Enterprise:**
  - `workspace_keys`: `workspaceId` (pk), `provider` (`local | vault_transit | aws_kms | azure_kv`), `keyRef`, `configEnc`, `status` (`active | revoked | error`), `lastCheckedAt`, `rotatedAt`.
  - `dlp_policies`: `workspaceId` (pk), `mode` (`off | warn | redact | block`), `detectors[]`, `scope` (prompts, uploads, exports), `allowList[]`.
  - `siem_destinations`: `workspaceId`, `kind` (`webhook | splunk_hec | datadog | sentinel`), `endpoint`, `secretEnc`, `cursor` (last exported audit id or time), `status`, `lastError`.
  - `usage_limits`: `workspaceId`, `scope` (`workspace | user | feature`), `subject?`, `period` (`day | month`), `maxTokens?`, `maxCostUsd?`, `action` (`warn | block`).

### Lead hooks (frozen code, added in the scaffold)

- **`packages/ai/src/llm/index.ts`:**
  - `setPromptFilter(fn)`: called with the request and context before every model call. It may return a modified request (redaction) or throw a typed `PolicyBlockedError`.
  - `setUsageGuard(fn)`: called before every call with `{workspaceId, userId, feature, tier}`. It may throw a typed `UsageLimitError`.
  - Both default to no-ops. Agent **S** implements and registers both, from the API and the worker bootstrap modules it owns.
- **Key provider:** `packages/db` exposes the workspace data-key wrap and unwrap through a `setKeyProvider(provider)` hook. The default is today's local master key. Agent **S** implements the external providers.

### Queues

`graph` (`ingest | refresh`), `eval` (`run | batch_poll`), `siem` (`ship`), `dms` (reused), `mail` (`sync | file`).

### Navigation and Settings

- **Navigation:** Graph (`/graph`) and Quality (`/quality`, admin only).
- **Settings tabs:** "Security" (admin: keys, region, DLP, SIEM, usage limits, dashboard) and "Mailboxes" (per user). Teams goes in the existing Integrations tab.

### Ownership

| Agent | Owns |
|---|---|
| **G: Knowledge graph** (Opus) | shared `modules/graph.ts`; ai `modules/graph.ts` + `src/graph/**`; api `src/graph/**`; worker `handlers/graph.ts`; web `app/(app)/graph/**`, `components/graph/**`. Also: additive hooks in the citator and research code to feed the graph (`packages/ai/src/{citator,research}/**`, only adding calls to the graph ingest), and authority chips in `components/assist/Markdown.tsx` (only the chip rendering) |
| **Q: Quality and evals** (Haiku) | shared `modules/evals.ts`; ai `modules/evals.ts` + `src/evals/**` (including a Message Batches client using the Anthropic SDK); api `src/evals/**`; worker `handlers/eval.ts`; web `app/(app)/quality/**`, `components/quality/**`; `scripts/eval.mjs`; built-in golden sets under `packages/ai/src/evals/sets/**` |
| **L: Live sync and Teams** (Opus) | shared `modules/live-sync.ts`, `modules/mail.ts`, `modules/teams.ts`; ai `modules/live-sync.ts`; api `src/teams/**`, `src/mail/**`, `src/dms/**` (extending agent X's DMS with watches and live search), `src/channels/**` (Teams adapter only); worker `handlers/dms.ts`, `handlers/mail.ts`; web `components/integrations/**`, `components/settings/MailboxesSection.tsx`, the Assist "Search DMS" source (via a component under `components/integrations/`, mounted by the lead) |
| **S: Enterprise hardening** (Opus) | shared `modules/security.ts`; ai `modules/security.ts` + `src/security/**` (DLP detectors, prompt filter, usage guard); api `src/security/**`; worker `handlers/siem.ts`; `packages/db/src/keys/**` (key providers behind the lead's hook); `packages/retrieval/src/storage*` region routing (**only** the storage selection); web `components/settings/SecuritySection.tsx`, `components/security/**` |

---

## 2. Rules

- **No real third-party credentials** exist for Teams, Gmail, Outlook mail, Drive/Graph webhooks, AWS KMS, Azure Key Vault, Splunk, Datadog or Sentinel.
  - Each integration gets a real implementation behind an interface that takes a base URL, plus a **fake server** for tests under `apps/api/test/fakes/**` (reuse agent X's fakes where possible).
  - Each integration degrades clearly when it isn't configured.
- **Webhooks:**
  - Graph `validationToken`: reply within 10 seconds, in plain text.
  - Drive channel token and Graph `clientState`: check them in constant time.
  - Teams: verify the Bot Framework JWT with keys from the OpenID metadata (Node `crypto` JWK import), checking issuer, audience, expiry with 5 minutes of skew, and that the `serviceUrl` matches.
  - Reply quickly (2xx within 3 seconds) and do the work on a queue.
- **Keys:**
  - Revoking a customer key must make the workspace's files unreadable. Show that clearly; never silently fall back to the local key.
  - Rotation re-wraps the data key without re-encrypting the files.
- **DLP:**
  - Detectors are deterministic (regex + checksum + context). Redaction replaces each match with a stable token, such as `[EMAIL_1]`, that is consistent within a request.
  - The mode applies per workspace.
  - Never log the matched values.
- **Usage limits:** checked before each model call, and counted from the existing `usage_events`. A block returns a clear 429 with the limit and when it resets.
- **Evals:**
  - A run costs real money on real Claude. It shows an estimate first, needs explicit start, and caches judge results by input hash.
  - Batch mode uses the Message Batches API at 50% of the price.
  - Built-in sets must be small: 5–10 cases each.
- **Graph:** public-law nodes have `workspaceId` null and hold public data only. Workspace nodes and edges are scoped to their workspace and checked with the existing access rules.

---

## 3. Module specifications

### G: Knowledge graph

- **Ingest:**
  - **From the citator:** cases and their treatment edges, with evidence.
  - **From EUR-Lex (Cellar SPARQL):** the act; the acts that amend, repeal or are based on it; and CJEU judgments that interpret it (CELEX relations).
  - **From research runs:** the authorities that were cited.
  - **From the workspace:** contracts → counterparty entities, chronology entities → facts → documents, and matters → contracts and documents.
- **Explorer (`/graph`):**
  - Search nodes.
  - Each node page shows its neighbours grouped by edge kind, an SVG neighbourhood view (no new dependency), and a **timeline** of the provision or act: amendments and interpreting judgments by date, each with its evidence.
- **Flags:** "precedent flags" on authorities cited in Assist answers and research reports. Cases show their citator treatment; acts show repealed or amended status. They render as chips with the evidence and an "AI-assessed" note where the AI classified them.
- **Expansion:** research can expand authorities one hop through the graph (cited and citing), within the existing budget.

### Q: Quality and evals

- **Built-in golden sets**, each with small seeded fixtures:
  - Assist Q&A with required facts and citations
  - grid extraction with expected cell values
  - contract review with expected labels for given clauses
  - chronology with expected dated facts
- **Metrics:**
  - **Deterministic:** exact-quote resolution rate, verification rate, extraction accuracy, label accuracy, and fact recall.
  - **Rubric:** an AI judge grades each answer against a rubric with anchored levels (deep tier, `jsonSchema`). Judgements are cached by input hash.
- **Runs:**
  - Live mode, or batch mode with polling.
  - An estimate before starting, live progress, and cost recorded.
- **Dashboard (`/quality`, admin):**
  - runs over time per feature
  - a diff against the previous run, with regressions highlighted
  - drill-down into each case's output and scores
  - per-workspace model usage and cost by feature (from `usage_events`)
- **CLI:** `scripts/eval.mjs --set assist-basic` runs a set against a running stack.

### L: Live sync and Teams

- **DMS push:**
  - Drive `changes.watch` channels and Graph subscriptions for every sync, with a webhook (`/api/dms/notify/:provider`) that only enqueues a sync.
  - Renewal before expiry runs in the worker tick, and a lifecycle event triggers a resync.
  - Schedules stay as the fallback.
- **Live DMS search in Assist:** search the connected Drive or SharePoint without syncing (Drive `files.list` full-text query; the Graph search API), then import the chosen files into the thread and ingest them.
- **Teams bot:**
  - `/api/teams/messages` verifies the JWT. A mention in a channel or chat gets an Assist answer in the thread, acting as `actingUserId`, with citations as links. "request: …" creates an Intake request.
  - It implements agent X's `ChannelsChatAdapter`.
  - A Teams app manifest (zip) is generated in Settings.
- **Mailboxes** (Gmail and Outlook, per user, OAuth):
  - List and search threads, open one, and summarise it (reusing the add-in summariser).
  - "File to matter" saves the thread as .eml plus its attachments into a matter's project or a Vault project and records a `mail_filing`.
  - Optional push: Gmail `users.watch` through Pub/Sub, and Graph mail subscriptions.

### S: Enterprise hardening

- **Customer-managed keys:**
  - Providers: Vault Transit (HTTP) and AWS KMS (SDK, if needed — say so; otherwise SigV4 over fetch), with Azure Key Vault optional.
  - **Settings:** configure, test (wrap and unwrap round trip) and rotate (re-wrap).
  - **Status:** revoked shows red, and reads fail with a clear error.
- **Region:**
  - The workspace region (`us | eu | uk | au`) selects the storage root or bucket and the model endpoint (`ANTHROPIC_BASE_URL_<REGION>`, falling back to the default).
  - It can only be changed while the workspace is empty, and the admin sees where data lives.
- **DLP:**
  - **Detectors:** email, phone, card (Luhn), IBAN (mod-97), US SSN, UK NI, passport-like IDs, and custom regexes.
  - **Prompt filter:** warn, redact or block, applied before every model call (through the hook), and optionally on uploads and exports.
  - **Audit:** a "DLP" event records counts only, never the values.
- **SIEM export:**
  - Destinations: a signed JSON webhook (HMAC), Splunk HEC, Datadog and Sentinel.
  - A worker tick ships new audit events in batches with a cursor and backoff.
  - The settings show the status and the last error, with a "Send test event" button.
- **Usage limits:**
  - Per workspace, user or feature; daily or monthly; by tokens or cost; warn or block.
  - They are enforced through the usage guard, with a UI showing current usage against each limit.
- **Security dashboard:**
  - Status: SSO/SCIM, IP allow-list, keys, region, DLP mode, SIEM and limits.
  - The last 30 days of security events: failed logins, permission changes, shares, add-in pairings and DLP hits.
