# Phase 6 research: production deployment, public API, collaborative editor, multilingual

Researched 2026-11-11. Most details come from search snippets of the official docs. "Unverified" items must be checked against our exact versions before relying on them.

## 1. Production deployment

- **Docker images:**
  - **`turbo prune <app> --docker`** writes `out/json` (package.json files plus a pruned lockfile) and `out/full` (sources). The pattern: copy `out/json`, run `pnpm install --frozen-lockfile`, then copy `out/full` and build.
  - **`pnpm --filter <pkg> --prod deploy <dir>`** needs exactly one matching project. Injected workspace packages are required unless `--legacy` is passed, and this changed across pnpm 10–12, so pin the version and test the output.
  - **Next.js `output: 'standalone'`** writes `server.js` and the minimal `node_modules`, but `public/` and `.next/static` must be copied in yourself. In a monorepo, set `outputFileTracingRoot` to the repository root; `server.js` then lands at `apps/web/server.js` (unverified).
  - **Base image and runtime:** `node:24-slim` (Debian glibc) is safer than Alpine for native modules. Run as a non-root user, and use `node` as PID 1 or with tini.
- **Kubernetes and Helm:**
  - **Chart layout:** one chart with web, api and worker Deployments and Services, an HPA per deployment, a shared ConfigMap, and External Secrets.
  - **Probes:**
    - liveness is cheap (the process is up);
    - readiness pings the database and Redis;
    - the worker gets a small health port.
  - **Migrations:** run as a Helm `pre-install,pre-upgrade` hook Job, never from every API replica. PodDisruptionBudgets apply once there are two or more replicas.
  - **Worker autoscaling:** KEDA. Its Redis Lists scaler only counts list length, which misses delayed and active BullMQ jobs, so it's better to expose BullMQ gauges through `prom-client` and use KEDA's Prometheus scaler.
- **CI (GitHub Actions):**
  - service containers `pgvector/pgvector:pg16` and `redis:7`, with health checks;
  - `pnpm/action-setup` plus `actions/setup-node` with `cache: pnpm`;
  - images pushed to GHCR with `docker/build-push-action` and GitHub Actions cache.
- **Observability:**
  - **Tracing:** `@opentelemetry/sdk-node` with `auto-instrumentations-node` (http, express, pg, ioredis), loaded with `node --import`. It is configured through `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_PROTOCOL`.
  - **BullMQ:** has a telemetry option (the `bullmq-otel` adapter, unverified).
  - **Next.js:** an `instrumentation.ts` calling `registerOTel` from `@vercel/otel`, which also works self-hosted.
  - **Metrics and logs:** `prom-client` exposes `/metrics`, and pino adds the trace id to each log line through a mixin.
- **Backups:**
  - `pg_dump -Fc`, then `pg_restore -j`. Create the `vector` extension on the target first, and rebuild IVFFlat indexes after loading.
  - **Point-in-time recovery:** WAL archiving with pgBackRest or WAL-G.
  - **Files:** object storage versioning or replication, backed up together with the database.
  - Practise restores.
- **Load testing (k6):**
  - **Scenarios:** `constant-arrival-rate` and `ramping-vus`.
  - **Thresholds:** for example `http_req_failed rate<0.01` and `p(95)<500`.
  - **Streaming:** k6 has no native SSE reader (unverified). Measure time to first event on a bounded streaming request instead.
  - **Limits to check:** proxy idle timeouts, connection caps and memory per stream.

## 2. Public API and webhooks

- **API keys:**
  - A prefix such as `sk_live_` (so secret scanners can detect leaks) and a stored key id for lookup. Store only the SHA-256 hash and show the key once.
  - Scopes are enforced in one guard, with a Redis token bucket per key.
  - Rotation keeps two active keys for an overlap. `last_used_at` is updated at most once a minute.
- **OpenAPI from zod:**
  - `@asteasolutions/zod-to-openapi` (v8 for zod 4) builds the document. Zod 4 also has a native `z.toJSONSchema()`, but `zod-to-json-schema` is no longer maintained.
  - `@nestjs/swagger` can still serve the UI.
  - Versioning by path (`/v1`). Breaking changes get `/v2`.
- **Webhooks (Standard Webhooks):**
  - **Headers:** `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature` (`v1,<base64>`, space-separated).
  - **Signature:** HMAC-SHA256 over `${id}.${timestamp}.${raw body}`, with the base64-decoded part of the secret after `whsec_`. Verify in constant time against every `v1` entry, with a tolerance of about 5 minutes.
  - **Delivery:** retries with exponential backoff and jitter over a day, a dead-letter state with replay, and the event id as the idempotency key.
  - **Registration:** send a test event when an endpoint is registered.
- **SDK:**
  - `openapi-typescript` generates the types and `openapi-fetch` is a small typed client; `@hey-api/openapi-ts` generates a full SDK.
  - Generate the spec in CI and keep it committed.
- **Long-running jobs:**
  - `202` plus polling `GET /v1/jobs/{id}`, and a `job.completed` webhook.
  - **SSE (optional):** `Last-Event-ID` resume, heartbeats, `X-Accel-Buffering: no` and a maximum connection lifetime.

## 3. Collaborative editor

- **Stack (all MIT):** Yjs, y-prosemirror, Tiptap core and its collaboration extensions (`@tiptap/extension-collaboration` and the collaboration caret), and the Hocuspocus server.
  - **Hocuspocus:**
    - `onAuthenticate` rejects a connection before any data is sent.
    - `@hocuspocus/extension-database` takes our own async `fetch` and `store` functions, so the state can go in a Postgres bytea.
    - `@hocuspocus/extension-redis` uses pub/sub across instances but does not persist.
    - It runs as its own Node process.
  - **y-websocket** is simpler, but has no hooks and no scaling story.
- **Tiptap Pro (paid, not used):** Comments, Tracked Changes and Snapshot are commercial `@tiptap-pro` packages.
- **Our own instead:**
  - **Suggestion mode:** insertion and deletion marks with author and time, plus accept/reject commands. `@handlewithcare/prosemirror-suggest-changes` exists, but its licence and Yjs fit are unverified.
  - **Comments:** anchored with `Y.RelativePosition`, stored in our own table and drawn as decorations (marks are discouraged for this).
- **Version history:**
  - Snapshots need `new Y.Doc({ gc: false })`, including when the server loads a document.
  - Store `Y.encodeSnapshot(Y.snapshot(doc))` and restore with `Y.createDocFromSnapshot`. A restore writes a new state; it does not revert in place.
  - Keeping deleted content costs document size.
- **Word round-trip:**
  - **Import:** mammoth → HTML → Tiptap's `generateJSON`. mammoth ignores comments unless mapped, and has no tracked-change import, so our own `w:ins`/`w:del` parser (from the Phase 4 redline code) can supply them.
  - **Export:** the `docx` package, with tracked changes as `InsertedTextRun`/`DeletedTextRun` and with comments.
  - **Degrades:** merged table cells, images and footnotes.

## 4. Multilingual

- **UI:**
  - **next-intl (MIT) without locale routing:** the locale comes from a cookie or `Accept-Language` in `i18n/request.ts`, and a server action changes the cookie.
  - **Rendering:** `getTranslations` in server components, `useTranslations` in client components, with ICU plurals, dates and numbers.
- **Language detection:** `franc-min` (MIT, ESM-only, 82 languages) returns `und` for short text; it is better on longer input.
- **Embeddings:**
  - **Voyage multilingual models:** `voyage-3.5` and `voyage-4` (1024 dimensions by default, configurable), and `voyage-multilingual-2` (1024). `voyage-law-2` (1024) is not stated to be multilingual.
  - **Local multilingual models:** `Xenova/multilingual-e5-small` (384, MIT, needs `query:`/`passage:` prefixes) and `paraphrase-multilingual-MiniLM-L12-v2` (384, Apache-2.0, short inputs).
  - **Changing models:** vectors from different models can't be compared. Record the model for each chunk and re-embed. HNSW indexes allow up to 2000 dimensions.
- **Full-text search:**
  - **Configs:** german, french, spanish, english, plus `simple` (lowercases only), and `unaccent` through a custom config.
  - **Per-row language:** a regconfig column with a generated tsvector. The generated expression must be immutable, so `unaccent` has to be wrapped (test the regconfig cast).
  - **Across languages:** keep a `simple` vector as well, or combine the queries of several configs.
- **Sentence splitting:** `Intl.Segmenter('…', { granularity: 'sentence' })` follows ICU rules, which break on legal abbreviations ("z. B.", "Art.", "Nr.", "Abs.", "p. ex.", "etc."). A merge pass with per-language abbreviation lists fixes that.
- **Claude** (platform docs, multilingual support): state the input and output language explicitly in the system prompt, and test each language.
