# Edura Legal

An AI workspace for legal teams. Every answer cites the exact passage it relies on.

- **Assist:** cited Q&A, drafting, and plans over your documents and public legal sources.
- **Vault:** encrypted document projects.
- **Review grids:** bulk extraction, one row per document and one column per question.
- **Workflows and agents:** plan → approve → run, with human checkpoints.
- **Workspace tools:** Library, Memory, and an admin console (members, roles, settings, audit log, usage).

Research and design notes are in [`docs/`](docs/). The binding interfaces between packages are in [`docs/02-build-contracts.md`](docs/02-build-contracts.md).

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
| `packages/queue` | Queues and Redis pub/sub |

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
node apps/api/dist/main.js
node apps/worker/dist/main.js
pnpm --filter @edura/web dev
```

Open http://localhost:3000 and create a workspace.

### AI keys

- **`ANTHROPIC_API_KEY`:** without it, a deterministic mock model runs, and a "Demo mode" banner shows. Every flow still works end to end. Set it for real answers. The models are set by `MODEL_DEEP`, `MODEL_STANDARD` and `MODEL_FAST`.
- **`VOYAGE_API_KEY`:** optional. Enables the legal-tuned `voyage-law-2` embeddings and reranking. Without it, local MiniLM embeddings are used. Re-ingest files after switching.
- **`COURTLISTENER_TOKEN`:** needed for US case law. **`WEB_SEARCH_API_KEY`** (Brave or Tavily) is needed for web search.

## Tests

```bash
pnpm test                        # unit + API e2e (needs Docker for the DB-backed suites)
node scripts/e2e-smoke.mjs       # full Phase 1 flow against a running stack
```

The smoke test checks one complete pass through Phase 1:
1. Sign up.
2. Upload 50 contracts.
3. Ask a cited question, and confirm the cited quote matches the file text exactly.
4. Build a 50×6 review grid.
5. Approve and complete an agent plan.
6. Export a .docx.
7. Confirm the audit log recorded the actions.

## Local demo account

The local database has a test account, created during development: `demo@edura.test` / `edura-demo-2026`. It is for local use only.

## Not yet built (Phases 2–3)

- Spaces (external collaboration, guests, ethical walls)
- Matters and task orchestration
- Contract Intelligence
- Horizon scanning
- Adoption analytics
- Word and Outlook add-ins
- MCP connector library
- Facts and chronologies
- Intake
- SAML SSO and SCIM
