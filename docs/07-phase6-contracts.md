# Edura Legal: Build Contracts (Phase 6)

Phase 6 makes Edura production-ready and extends it, in four areas:
- **Production deployment and observability**
- **Public API and webhooks**
- **Collaborative editor**
- **Multilingual**

Each area is built by one agent. The background is in `docs/research/07-phase6-features.md`. Everything in `docs/02`–`docs/06` (shared rules) still applies.

Phases 1–5 must keep working, and every end-to-end script must keep passing.

**Status:** this is a draft written before the Phase 6 scaffold. The lead creates the scaffold after Phase 5 is integrated and committed, then updates this file with the final names.

---

## 1. Scaffold (lead) and ownership

### Tables (migration `0006_phase6.sql`; every table has `metadata jsonb`)

- **Public API:**
  - `api_keys`: `workspaceId`, `createdBy`, `name`, `prefix` (the lookup id, e.g. `edk_live_ab12cd`), `secretHash` (sha256), `scopes[]`, `rateLimitPerMinute`, `lastUsedAt`, `expiresAt?`, `revokedAt?`.
  - `webhook_endpoints`: `workspaceId`, `url`, `secretEnc` (the `whsec_` secret), `events[]`, `enabled`, `status`, `failureCount`, `lastDeliveryAt`.
  - `webhook_deliveries`: `endpointId`, `eventId`, `type`, `payload`, `attempt`, `status` (`pending | delivered | failed | dead`), `responseStatus`, `responseBody` (truncated), `nextAttemptAt`, `deliveredAt`.
  - `domain_events`: `workspaceId`, `type`, `resourceType`, `resourceId`, `data`, `createdAt`. These are the events webhooks and API clients see.
- **Collaborative editor:**
  - `documents`: `workspaceId`, `ownerId`, `title`, `projectId?`, `matterId?`, `ydoc` (bytea, `gc: false` state), `contentText` (a plain-text projection, for search and AI), `version`, `lockedAt?`.
  - `document_snapshots`: `documentId`, `label`, `snapshot` (bytea), `state` (bytea), `createdBy`, `createdAt`.
  - `document_comments`: `documentId`, `threadId?`, `authorId`, `body`, `anchor` (bytea `Y.RelativePosition` start and end), `quote`, `resolved`, `createdAt`.
  - Sharing uses `shares` with `resourceType 'document'`. The lead widens `ShareType`, access and walls; a document inherits walls from its project or matter.
- **Multilingual:**
  - `chunks.language` (ISO 639-1, nullable) and `chunks.embeddingModel` (text, nullable).
  - The workspace setting `defaultLocale` and the user preference `users.locale` (nullable).

### Lead hooks

- **`emitDomainEvent(workspaceId, type, resource, data)`** in `@edura/queue`. It inserts a `domain_events` row and enqueues `webhooks` delivery. The lead calls it at the key points:
  - `file.ready`, `contract.review_completed`, `intake.request_created`, `intake.request_resolved`
  - `agent.run_completed`, `research.run_completed`, `chronology.ready`, `document.updated`

  Agent **P** may add more calls, but only additive ones.
- **Queues:** `webhooks` (`deliver`) and `reembed` (`file | workspace`).
- **API versioning:** a `/api/v1` prefix group for the public API. Internal routes stay at `/api`.

### Ownership

| Agent | Owns |
|---|---|
| **D: Deployment & observability** (Haiku) | `deploy/**` (Dockerfiles, `docker-compose.prod.yml`, Helm chart `deploy/helm/edura`), `.github/workflows/**`, `apps/*/src/instrumentation.ts` (OpenTelemetry, loaded with `node --import`), `apps/web/src/instrumentation.ts`, `packages/observability/**` (new: tracing, metrics, pino trace mixin, BullMQ queue gauges), health/metrics endpoints (`apps/api/src/health/**`, the worker's health port in a new `apps/worker/src/health.ts`; the lead mounts it in `main.ts`), `scripts/backup/**`, `load/**` (k6). Next standalone output via the lead's `next.config.ts` (report the diff). |
| **P: Public API & webhooks** (Opus) | shared `modules/public-api.ts`; api `src/public-api/**` (the `/api/v1` controllers, API-key guard, scopes, rate limits, OpenAPI document, docs UI), `src/webhooks/**`; worker `handlers/webhooks.ts`; `packages/sdk/**` (new: generated types + typed client); web `components/settings/ApiKeysSection.tsx`, `components/settings/WebhooksSection.tsx`, `components/developer/**` |
| **E: Collaborative editor** (Opus) | `apps/collab/**` (new Hocuspocus server process); shared `modules/documents.ts`; ai `modules/documents.ts` (AI in the editor: rewrite or explain a selection, cited drafting into the document); api `src/documents/**`; web `app/(app)/documents/**`, `components/editor/**`; Word import/export for documents (reuse `packages/ai/src/contracts/redline-docx.ts` helpers by import; report any needed export) |
| **M: Multilingual** (Haiku) | `apps/web/src/i18n/**`, `apps/web/messages/**`; next-intl wiring (the lead mounts the provider in the root layout — report the diff); translating UI strings across `apps/web/src/**` (**string changes only** — no logic or layout changes, coordinated by keeping edits to text); answer language (shared `modules/i18n.ts`; the lead adds the system-prompt language line in the AI layer from M's helper — report the diff); multilingual retrieval: language detection and FTS config in `packages/retrieval` ingest/search (owned by M for these changes only), the `reembed` worker handler, the local multilingual embedding model option, and language-aware abbreviations in sentence splitting (report the `citations.ts` diff to the lead) |

---

## 2. Rules

- **D:**
  - Don't build Docker images or start containers here. The C: drive is nearly full, and Docker's disk lives on C:.
  - Write the files, validate them statically where possible, and document how to build.
  - Observability must be off by default: no OTLP endpoint means no exporter, and nothing must change for local dev.
- **P:**
  - Every `/api/v1` route checks an API key (`Authorization: Bearer edk_…`) and its scopes, and is rate-limited per key with Redis.
  - Cookie sessions are not accepted on `/api/v1`.
  - Responses use stable public DTOs, not internal ones. Errors follow one shape: `{error: {type, message, details?}}`.
  - Webhooks follow Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>`), with exponential backoff over 24 hours, then dead.
  - Outbound URLs pass the existing SSRF guard (`packages/ai/src/connectors/ssrf.ts`).
- **E:**
  - Only open-source collaboration packages (MIT): Yjs, y-prosemirror, Tiptap collaboration, Hocuspocus. No Tiptap Pro.
  - Suggestion mode and comments are our own.
  - Documents use `gc: false` so snapshots work.
  - The collaboration server authenticates each connection with the session cookie (or a short-lived ticket from the API) and checks document access.
  - Every change persists to Postgres.
- **M:**
  - Translations: English, German, French and Spanish. Missing keys fall back to English.
  - Don't machine-translate legal content in stored data.
  - Answers come in the user's language and quote sources verbatim in their original language.
  - Re-embedding is opt-in per workspace, runs in the background, and records `embeddingModel` per chunk. Search only compares vectors made by the same model.

---

## 3. Specifications (summary)

- **D:**
  - multi-stage Dockerfiles for web (Next standalone), api, worker and collab, built with `turbo prune`
  - `docker-compose.prod.yml`
  - a Helm chart: deployments, services, probes, HPA, a KEDA Prometheus scaler for the worker, a migrations hook job, PDBs, External Secrets
  - CI: install, build, unit and e2e tests with Postgres/pgvector and Redis services; image builds to GHCR on tags
  - OpenTelemetry tracing across api, worker and web, with trace ids in logs
  - Prometheus metrics: HTTP histograms, BullMQ gauges, model tokens and cost
  - backup and restore scripts for Postgres and storage, with a restore drill doc
  - k6 scripts for Assist, upload and ingest, and grids, with thresholds
- **P:**
  - API keys and scopes in Settings, shown once
  - `/api/v1` covering: projects/files (upload, list, text), threads/Assist (ask, with an SSE option), grids, contracts (create/review/findings), intake requests, research runs, agent runs, documents, and domain events (list since a cursor)
  - an OpenAPI document generated from zod, served at `/api/v1/openapi.json` with a docs page
  - webhook endpoints with a test send, a delivery log with replay, and secret rotation
  - `packages/sdk`: generated types and a typed client, with an example script
- **E:**
  - `/documents` list and editor: live co-editing with presence, comments (threads, resolve), suggestion mode (accept and reject, by author), version history (snapshots, restore as a new version)
  - AI actions: rewrite, shorten or explain a selection; insert a cited draft from Vault sources
  - import from .docx (with tracked changes from `w:ins` and `w:del`) and export to .docx with comments and tracked changes
  - documents link to a matter or project, and can be shared
- **M:**
  - next-intl with a language picker (profile setting and cookie), and translated UI for the main surfaces
  - dates and numbers formatted for the locale
  - Assist and drafting answer in the user's language
  - chunk language detection; per-language and `simple` full-text vectors (no migration needed: `tsv` is computed at ingest)
  - a multilingual local embedding model option with background re-embedding
  - German, French and Spanish legal abbreviations in sentence splitting
