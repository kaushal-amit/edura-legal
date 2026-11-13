# Edura Legal

An AI workspace for legal teams. Every answer cites the exact passage it relies on.

- **Assist:** cited Q&A, drafting, and plans over your documents and public legal sources.
- **Vault:** encrypted document projects.
- **Review grids:** bulk extraction, one row per document and one column per question.
- **Workflows and agents:** plan → approve → run, with human checkpoints.
- **Workspace tools:** Library, Memory, and an admin console (members, roles, settings, audit log, usage).
- **Contracts:** playbook review with an exact clause and citations for every rule, Word redlines with real tracked changes, negotiation history across versions, and an obligations register.
- **Matters:** templates, phases and tasks assigned to people, agents or clients, review gates, comments with @mentions, and notifications.
- **Spaces:** external collaboration with guest accounts and two-sided approval, plus groups and ethical walls.
- **Watch:** regulatory feeds scored against what each user tracks, with digests and actions (draft client email, save to Vault).
- **Insights:** adoption, usage, cost and ROI for admins, including questions in plain English.
- **Connectors:** MCP servers with an admin tool allow-list and per-tool human confirmation. Scheduled agents run on a cron schedule.
- **Identity:** SAML and OpenID Connect SSO with JIT provisioning and enforced SSO, OIDC sign-out at the identity provider (RP-initiated logout; register `<web origin>/login` as a post-logout redirect URI), TOTP two-factor that admins can require (turning it on signs out members who have not set it up), and SCIM 2.0 provisioning.
- **Facts & Chronologies:** extracts dated facts from a matter's documents (each quoting its source exactly), links people and issues, flags inconsistencies between accounts, and drafts chronology memos and witness outlines.
- **Intake:** a front door for requests to Legal. A public portal for requesters without a seat, request types with required details, routing rules, AI triage that asks for missing details, a shared queue with SLAs, and hand-off to agents or contract review.
- **Word and Outlook add-ins:** edit suggestions applied as tracked changes, playbook review and Q&A on the open document; email summaries, cited reply drafts and save to Vault. They sign in with a pairing code.
- **Mobile:** an installable PWA with a phone layout, dictation in Assist, and document scanning (photos become a searchable PDF).
- **Research and citator:** plan-first research reports across legal sources and Vault, with every claim cited; EU acts and judgments are quoted from their text. The cite check finds case citations and classifies how later cases treated them (AI-assessed, with the citing passage as evidence).
- **Agent Builder:** custom agents with instructions, inputs, knowledge, playbooks and an output template. Share them (run, view, edit, full) or publish them with admin approval, @-mention them in Assist, and run them over many documents in parallel.
- **Precedent bank:** positions from executed deals benchmark live negotiations, recommend playbook changes for review, and feed a contract portfolio dashboard.
- **Channels and DMS sync:** inbound email creates and updates Intake requests, a Slack bot answers in threads, and Google Drive / SharePoint folders sync into Vault.
- **Legal knowledge graph:** EU acts, provisions, cases and your own contracts, matters and research linked in one graph. Cited authorities get precedent flags (in force, amended, repealed, overruled) wherever they appear.
- **Quality and evals:** built-in golden sets for Assist, grids, contract review and chronologies, graded by a model judge against rubrics. Runs show the cost estimate first and need it confirmed; a dashboard tracks scores and regressions over time.
- **Live sync, mailboxes and Teams:** DMS folders update on push notifications, Assist can search Drive or SharePoint live and import files, Gmail and Outlook mailboxes can be summarised and filed to Vault, and a Teams bot answers with citations.
- **Enterprise hardening:** data-loss prevention on prompts, uploads and exports (warn, redact or block), customer-managed keys (AWS KMS, Vault Transit), data residency by region, SIEM export (webhook, Splunk, Datadog, Sentinel) and usage limits per workspace, user or feature.
- **Documents:** real-time co-editing with presence, anchored comments, suggestion mode (accept or reject by author), version history, AI rewrite and cited drafting, and Word import and export with tracked changes.
- **Public API and webhooks:** `/api/v1` with scoped API keys and per-key rate limits, an OpenAPI document at `/api/v1/openapi.json`, signed webhooks (Standard Webhooks) with retries and a delivery log, and a typed SDK in `packages/sdk`.
- **Languages:** English, German, French and Spanish. Answers follow the user's language and quote sources verbatim; search is language-aware.
- **Assist extras:** Ctrl/Cmd+K search across everything you can access, @-mentions for files, projects and sources, saved source filters, writing styles, a model picker, translation (Word files keep their formatting), drafts per thread, and an in-app help guide.
- **Review grid extras:** duration, verbatim and manual columns; columns that use other columns' answers; table instructions; cell comments, flags, verify and lock; row assignment; a grids home page; and plain-language table changes you confirm before they run.
- **Governance:** a 30-day recycle bin, file logs, per-project download restrictions, ownership transfer, folder upload, retention with a preview, client-matter numbers (optionally required before the first question), and an admin exports page.
- **Playbook review:** review settings (side, whose paper, round, strictness, precedents), ordered fallbacks, redline-only mode, per-rule follow-ups, a Word memo, a chat-based playbook builder, and alternative wordings and custom agents in Word.
- **Files and Outlook:** export answers, grids and agent runs as Excel, PowerPoint or PDF; spreadsheet citations to exact cells; Word tracked changes read at upload; inbox triage in Outlook; and "Remember this?" memory suggestions.
- **Feature controls:** admins switch optional features on or off for the workspace or for chosen groups, and set branding, a sign-in message and a workspace notice.

Research and design notes are in [`docs/`](docs/). The binding interfaces between packages are in [`docs/02-build-contracts.md`](docs/02-build-contracts.md) (Phase 1), [`docs/03-phase2-contracts.md`](docs/03-phase2-contracts.md) (Phase 2), [`docs/04-phase3-contracts.md`](docs/04-phase3-contracts.md) (Phase 3), [`docs/05-phase4-contracts.md`](docs/05-phase4-contracts.md) (Phase 4) and [`docs/06-phase5-contracts.md`](docs/06-phase5-contracts.md) (Phase 5), [`docs/07-phase6-contracts.md`](docs/07-phase6-contracts.md) (Phase 6) and [`docs/08-phase7-gap-analysis.md`](docs/08-phase7-gap-analysis.md) (Phase 7, from the November 2026 research refresh).

## Stack

| Path | What |
|---|---|
| `apps/web` | Next.js 15, React 19, Tailwind v4, Radix, TanStack Query/Table/Virtual, Tiptap |
| `apps/api` | NestJS 11 REST + SSE, zod validation, cookie sessions, RBAC, audit |
| `apps/worker` | BullMQ workers: ingestion, review-grid cells, agent runs, retention sweep |
| `packages/ai` | Claude (Opus/Sonnet/Haiku routing), agentic retrieval, citation verification, grids, agents, workflows, .docx |
| `packages/retrieval` | Parsers, section-aware chunking, embeddings (Voyage or local), pgvector + full-text hybrid search, encrypted storage |
| `packages/sources` | SEC EDGAR, EUR-Lex, CourtListener, eCFR, legislation.gov.uk, web search |
| `packages/db` | Drizzle schema + migrations, envelope encryption |
| `packages/shared` | Types, zod schemas, DTOs, stream events |
| `packages/queue` | Queues, Redis pub/sub, domain events |
| `apps/collab` | Real-time document server (Hocuspocus, Yjs) |
| `packages/observability` | OpenTelemetry tracing and Prometheus metrics (off unless configured) |
| `packages/sdk` | Typed client for the public API |

## Run locally

Prerequisites: Node 22.12+ (24 recommended), pnpm 11, Docker.

```bash
pnpm install
cp .env.example .env        # then set MASTER_KEY_HEX (64 hex chars) and SESSION_SECRET
docker compose up -d        # Postgres+pgvector on 5433, Redis on 6379
pnpm build
pnpm db:migrate
```

Run each of these in its own terminal:

```bash
pnpm --filter @edura/api start       # API on :4000
pnpm --filter @edura/worker start    # background jobs; health and metrics on :9464
pnpm --filter @edura/collab start    # real-time document editing on :4100
pnpm --filter @edura/web dev         # web app on :3000
```

### Development vs production speed

The dev server (`pnpm --filter @edura/web dev`, Turbopack) compiles each page the first time it is opened and does not prefetch links, so the first click on a page can take a few seconds and later clicks about a second. That is development only. To see how the app really feels:

- **Warm up the dev server:** with it running, `pnpm dev:warm` compiles every route once, so first clicks are no longer slow.
- **Run the production build locally:** stop the dev server, then `pnpm web:preview` (builds and starts the web app on :3000). Measured on the production build: pages already visited open in about 0.1 s; `node scripts/ui-nav-timing.mjs` repeats the measurement.

`SESSION_SECRET` must be the same for the API and the collaboration server. Deployment files (Docker, Helm, CI, backups, load tests) are in [`deploy/`](deploy/README.md).

Open http://localhost:3000 and create a workspace.

### AI keys

- **`ANTHROPIC_API_KEY`:** without it, a deterministic mock model runs, and a "Demo mode" banner shows. Every flow still works end to end. Set it for real answers. The models are set by `MODEL_DEEP`, `MODEL_STANDARD` and `MODEL_FAST`.
- **Amazon Bedrock instead of an API key:** set `LLM_PROVIDER=bedrock` and `BEDROCK_REGION` (falls back to `AWS_REGION`). Calls go through the official Anthropic Bedrock client (`@anthropic-ai/bedrock-sdk`) with credentials from the default AWS chain: env keys or a profile locally, the instance role on EC2. No Anthropic key is needed and the mock never runs; the API and worker refuse to start without a region. `BEDROCK_API=mantle` (default) calls Claude in Amazon Bedrock with model ids `anthropic.claude-opus-5-5`, `anthropic.claude-sonnet-5-5` and `anthropic.claude-haiku-5-5` per tier; `BEDROCK_API=runtime` calls InvokeModel with inference-profile ids or ARNs. Override the ids with `BEDROCK_MODEL_DEEP`, `BEDROCK_MODEL_STANDARD` and `BEDROCK_MODEL_FAST` (required with `runtime`). Enable model access in the Bedrock console first. IAM policy and differences: [deploy/ec2/README.md](deploy/ec2/README.md#amazon-bedrock).
- **`VOYAGE_API_KEY`:** optional. Enables the legal-tuned `voyage-law-2` embeddings and reranking. Without it, local MiniLM embeddings are used. Re-ingest files after switching.
- **`COURTLISTENER_TOKEN`:** needed for US case law. **`WEB_SEARCH_API_KEY`** (Brave or Tavily) is needed for web search.

## Tests

```bash
pnpm test                        # unit + API e2e (needs Docker for the DB-backed suites)
node scripts/e2e-smoke.mjs       # full Phase 1 flow against a running stack
node scripts/e2e-phase2.mjs      # Phase 2: contracts, matters, spaces + guest isolation, watch, insights, connectors, schedules, SCIM
node scripts/e2e-phase3.mjs      # Phase 3: chronologies, intake portal, add-in pairing and edits, scanning
node scripts/e2e-phase4.mjs      # Phase 4: research + cite check, custom agents, precedent bank, inbound email
node scripts/e2e-phase5.mjs      # Phase 5: knowledge graph + flags, DLP and usage limits, live-sync status, one eval run
node scripts/e2e-phase7.mjs      # Phases 6–7: public API + webhooks, documents, search, translate, file exports, feature switches, recycle bin
```

`e2e-phase5.mjs` runs the smallest built-in eval set on the configured model (about $0.30 with a real key; pass `--skip-eval` to leave it out).

To try connectors locally, start the test MCP server with `node apps/api/scripts/dev-mcp-server.mjs --port 8765 --token devtoken`. Then add it in Settings → Connectors with the URL `http://localhost:8765/mcp` and the authorization value `Bearer devtoken`.

The smoke test checks one complete pass through Phase 1:
1. Sign up.
2. Upload 50 contracts.
3. Ask a cited question, and confirm the cited quote matches the file text exactly.
4. Build a 50×6 review grid.
5. Approve and complete an agent plan.
6. Export a .docx.
7. Confirm the audit log recorded the actions.

## Local demo account

The local development database has a test account: `demo@edura.test` / `Northwind-Briefing-2026`. It is for local use only. Passwords need at least 12 characters and must not contain the email address.

A fresh or emptied database has no accounts. With the containers and the API running, `pnpm dev:bootstrap` restores everything in one step:
- applies the migrations;
- creates the demo account if it is missing;
- seeds sample data if the workspace has no Vault projects: two projects, a review grid, a cited thread, a reviewed contract and a matter.

It is safe to re-run. The Postgres and Redis containers restart with Docker (`restart: unless-stopped`), but their data lives in the `edura-legal_pgdata` volume: removing that volume (for example `docker compose down -v`) empties the database.

### Office add-ins

The task panes are served by the web app at `/addin/word` and `/addin/outlook`. You can try them in an ordinary browser with `?harness=1`, which uses a built-in stand-in for Office. To sideload them in real Word or Outlook, see [`apps/web/src/app/addin/README.md`](apps/web/src/app/addin/README.md). The manifests are at `/addin/manifest/word.xml` and `/addin/manifest/outlook.xml`.

### Hosted MCP server (connected assistants)

Edura is also a remote MCP server, so Claude and other MCP clients can ask Edura on behalf of a signed-in user, with that user's access rights, ethical walls, usage limits and credits.

- **Server URL:** `<web origin>/api/mcp` (for example `http://localhost:3000/api/mcp`). It uses Streamable HTTP, is stateless, and supports MCP 2025-06-18 and later. Settings → MCP server shows the URL.
- **Sign-in:** OAuth 2.1. The client discovers `/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-authorization-server`, registers itself (`POST /api/oauth/register`, RFC 7591), and sends the user to `/oauth/authorize` to approve. It must use PKCE with S256. Access tokens last one hour, and refresh tokens rotate on every use. Reusing a spent refresh token revokes the connection. Revocation is at `POST /api/oauth/revoke`. Tokens are stored hashed.
- **Tools:**
  - `ask`: legal Q&A over the enabled knowledge sources and up to two Vault projects;
  - `ask_source`: Q&A over one knowledge source;
  - `list_sources`: lists the knowledge sources;
  - `list_vaults`: lists the Vault projects the user can access;
  - `ask_vault`: Q&A over one Vault project.

  Answers are markdown with numbered citations that link back to Edura, and each question is kept as a thread. Scope `edura.assist` covers the first three tools and `edura.vault` the Vault tools.
- **Admin controls:** the server is **off** until an admin turns it on in Settings → MCP server. Admins can also restrict the client redirect URIs that are allowed (`*` wildcards). Each user sees and disconnects their own assistants in Settings → Connected assistants, and admins see and revoke everyone's. Grants, denials, revocations and tool calls are recorded in the audit log.
- **Configuration:** set `MCP_PUBLIC_URL` to the public origin in production. Without it, the URLs follow the request: the API trusts `X-Forwarded-Host` only for the `WEB_ORIGIN` / `API_PUBLIC_URL` origins. The defaults are 120 requests and 20 questions per user per minute, set by `MCP_REQUESTS_PER_MINUTE` and `MCP_ASKS_PER_MINUTE`.

### Integrations that need your own accounts

These work against simulated services in the tests. To use them for real, register the apps and set the variables in `.env` (see `.env.example`):

- **CourtListener** (`COURTLISTENER_TOKEN`, free): resolves US case citations for the citator and case-law search. Without it, citations are found but show a grey flag.
- **Slack:** a Slack app with bot scopes `app_mentions:read` and `chat:write` (optionally `users:read` and `users:read.email`). Set the Event Subscriptions URL to `<API_PUBLIC_URL>/api/slack/events` with the `app_mention` event. Paste the bot token and signing secret in Settings → Integrations.
- **Google Drive:** an OAuth web client with redirect URI `<OAUTH_REDIRECT_BASE>/api/dms/oauth/google_drive/callback` and the Drive API enabled. The `drive.readonly` scope needs Google's verification for production use.
- **SharePoint / OneDrive:** an Entra app with redirect URI `<OAUTH_REDIRECT_BASE>/api/dms/oauth/sharepoint/callback`. It needs delegated `offline_access`, `User.Read`, `Files.Read.All` and `Sites.Read.All`.
- **Email:**
  - **Inbound:** point a Postmark inbound webhook at the URL shown once when you create an inbox in Settings → Integrations (public HTTPS).
  - **Outbound:** sending uses Postmark (`EMAIL_TRANSPORT=postmark`). Otherwise messages are only logged.
- **Mailboxes (Gmail, Outlook):** the same Google and Entra apps, with redirect URIs `<OAUTH_REDIRECT_BASE>/api/mail/oauth/gmail/callback` and `.../outlook/callback`, and read-only mail scopes. Gmail push also needs `GMAIL_PUBSUB_TOPIC` and `GMAIL_PUSH_TOKEN`.
- **Live DMS updates:** push notifications need the API on public HTTPS (`API_PUBLIC_URL` or `DMS_WEBHOOK_BASE`). Without it, scheduled syncs still run.
- **Microsoft Teams:** an Azure Bot whose messaging endpoint is `<API_PUBLIC_URL>/api/teams/messages` (HTTPS). Enter its app id and tenant in Settings → Integrations, then download the Teams app package there.
- **Customer-managed keys and SIEM:** AWS KMS or HashiCorp Vault Transit, and Splunk HEC, Datadog, Microsoft Sentinel or a signed webhook, all set in Settings → Security.
