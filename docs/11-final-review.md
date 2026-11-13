# Edura Legal: Final Review (after Phase 11)

Date: 2026-11-12. This covers feature parity with Harvey (functionality only; no Harvey branding is used) and what has been verified to work.

## 1. Feature parity

**Basis:** an independent audit (`docs/09-feature-parity.md`) checked 202 Harvey capabilities, taken from the public site, release notes and press, against the actual code rather than our own docs.

| | Before Phase 8 | After Phase 8 |
|---|---|---|
| Implemented | 137 | 193 |
| Partial | 29 | 0 counted as partial, though some items have known limits (section 3) |
| Missing | 27 | 0 |
| Out of scope | 9 | 9 |

Phase 8 built every partial and missing item that is in scope. A second research pass on 2026-11-12 (`docs/research/10-harvey-refresh-2026-11.md`) found 16 newer capabilities; Phase 11 built the 10 in scope (see section 1.1). The "after" column counts an item as implemented once its code, API, UI and tests exist and pass. It is an internal assessment, not a second independent audit. Some items are narrower than Harvey's version; section 3 lists those limits.

**Out of scope, and why:**
- **Licensed partner content** (LexisNexis, Octus, Wolters Kluwer, Tirant lo Blanch, SCC Online, Lovdata, Djøf and others): needs content licences.
- **Proprietary models and benchmarks** (Tenet, LAB): not public.
- **Integrations that need vendor accounts** (iManage, NetDocuments, PacerPro, Ansarada, Ironclad, Aderant, Box, Intapp, Microsoft 365 Copilot and Teams chat search): need partner programmes.
- **Native iOS and Android apps:** the installable PWA covers phones.
- **Audio transcription and DICOM:** need a speech or imaging model.

### 1.1 Phases 9–11 (2026-11-12)

- **Phase 9: redesign.** New design system (warm paper and true-dark themes, ink primary, evergreen accent, serif display), grouped navigation, one primary action per view, every area restyled (`docs/12`, `docs/13`).
- **Phase 10: performance and robustness.** Skeletons for all routes, an error boundary and not-found page, zustand UI store, TanStack Query tuning with optimistic updates, react-hook-form + zod on about 100 forms with translated messages, lazy loading (editor, charts, dialogs, settings sections), tablet layout, Turbopack dev server (`docs/14`).
- **Phase 11: parity refresh, security and reliability.**
  - New capabilities: plans and billing (versioned plans, seats, AI credits with a spend cap, trials, proration, invoices, optional Stripe, offline licence), a hosted MCP server with OAuth 2.1, preview features with recorded terms acceptance, optional AI services opt-in, in-app support requests with severities, public API additions (Vault search, deletes, members, client matters, audit log, intake) with per-category rate limits and a sensitive-exports permission, Command Center saved questions and docx/pptx exports, agent guardrails and sandboxed simulation, regional deployments, a public site (product, security, legal templates, status, changelog, developers, academy, pricing).
  - Fixed: all 18 findings of the code review (`docs/qa/2026-11-12-code-review.md`): email verification before invitations are accepted, ethical-wall and schedule access checks, SSRF-safe fetching, streamed uploads, grid cell claiming and stale-job sweepers, bulk grid creation, paged lists, and more; and the 17 bugs from hands-on QA (`docs/qa/2026-11-12-functional-qa.md`).
  - Out of scope from the refresh: onboarding services (people), a partner template integration, proprietary benchmarks and reseller terms.

### 1.2 Phases 12–14 (2026-11-13): performance, deployment and product

- **Phase 12:** near-instant navigation (intent prefetching of code and data; first visits 35–95 ms on the production build), scroll restoration, POST-only forms, security headers, Amazon Bedrock as a model provider, Excel row insert/delete and PowerPoint speaker notes, Italian and Portuguese OCR, CORS for browser MCP clients, Docker images built and run end to end.
- **Phase 13 (product, from `docs/product/`):** a business-analyst review chose in-house legal teams in the EU/UK as the beachhead and measured five persona journeys. Built:
  - guided activation: a first-run team-type question, a self-completing setup checklist, in-house and law-firm starter packs, an "Essentials" navigation and invite links;
  - answer feedback on every AI output, with negative items turned into eval cases;
  - value reporting with editable assumptions, as a Word or PowerPoint report;
  - an adoption dashboard: funnel, active users, seat use, cohorts, intake SLA;
  - "Ask Legal" business self-service, answering only from approved policies with routing to lawyers, a requester seat and deflection analytics.
- **Phase 14 (walkthrough fixes):**
  - redline export preview and a guard against empty redlines;
  - answers that finish server-side when the tab closes, and resume on return;
  - two-way Space approval and a guest home;
  - next-step suggestions;
  - lawyer-native wording;
  - intake triage that waits for attachments, lawyer-approved AI replies to requesters, an emailed status link and a "Needed by" date.
- **Phase 14 (roadmap "Next" items, migration 0012):**
  - **"We act for":** the party we act for is set on matters, contracts (detected at upload, then confirmed) and as a workspace default. Contract reviews, redlines, review-table columns, chronologies, research and Assist answers take that side, and an "Acting for" chip shows it.
  - **The matter as hub:**
    - an Overview tab with linked contracts, threads, drafts, documents, review tables, chronologies, research and Vault projects;
    - linking existing work, and "Add to matter" on contracts and threads (a link never grants access: each viewer sees only the items they can open);
    - work started from a matter is linked to it automatically;
    - key dates, open tasks and a recent-activity timeline.
  - **One Drafts list** (`/drafts`, and per matter) covering Assist drafts, answer drafts, agent outputs, documents and research memos, with one export menu (Word, Markdown, plain text, copy).
  - **Client-email mode:** plain language, no internal reasoning, citations become document references, and a saved sign-off. The email can be copied, opened in the mail app or sent to the Outlook add-in.
  - **Case law in Settings:** the workspace's own CourtListener token is stored encrypted, tested before saving and never shown again; the server token remains the fallback.
  - **Cite check coverage:**
    - recognises UK neutral citations and law reports, and EU case numbers, ECLI and ECR;
    - groups parallel citations of one decision;
    - checks each cited proposition against the judgment text (CourtListener, Find Case Law, EUR-Lex). It is never shown as supported without a passage quoted verbatim from the source.
  - **Review-table risk flags:**
    - a rule per column, either deterministic (equals, contains, missing, amount above or below, date before or after) or AI-assessed (re-assessed when the answer changes);
    - red and amber cells, a marker on each row, and a "risky rows only" filter;
    - a row-density setting.

## 2. What is verified

**After Phase 14 (2026-11-13):**
- All suites pass:

  | Suite | Tests |
  |---|---|
  | API | 780 |
  | AI | 558 |
  | Retrieval | 67 |
  | Worker | 40 |
  | Sources | 28 |
  | Observability | 16 |
  | SDK | 11 |
  | Collaboration server | 9 |

- CI passed for commit `c80750a`.
- Migration 0012 was checked three ways (fresh database, upgrade from 0011, dev database), with no drift.
- The production build succeeds.
- The page smoke test passes for all 95 pages at 390, 820 and 1440 px.

The tables below record the earlier Phase 11 baseline.

**Automated tests (2026-11-12, after Phase 11):**

| Suite | Tests |
|---|---|
| API (in-process, real Postgres and Redis) | 707 |
| AI | 494 |
| Retrieval | 64 |
| Worker | 38 |
| Sources | 28 |
| Observability | 16 |
| SDK | 11 |
| Collaboration server | 9 |

All pass. Three failures in the first full run were fixed (two worker tests needed the schedules preview switched on; one API test raced the live worker's cleanup sweep). One worker file has once failed to finish its setup under heavy machine load and passed on rerun.

**End-to-end flows on real Claude:** smoke (Phase 1), Phase 2, 3, 4 and 5, and Phases 6–7, all passing. Scripted flows verify invited sign-ups with a token the API returns only when started with `EDURA_DEV_EXPOSE_VERIFICATION=1` (never in production).

**CI on GitHub** (`.github/workflows/ci.yml`):
- Runs on every push to `main`: build, typecheck, translation-key check, all tests, and the Phase 1–5 flows (mock model), plus Helm and workflow lint.
- The run for the Phase 8 commit `4b7179d` passed (lint, Helm, build, typecheck, translation-key check, all tests, scripted flows).

**Database migrations 0008 and 0010:** each checked three ways, with no schema drift: on a fresh database, on the dev database, and as a real upgrade from the previous migration (0010 puts existing workspaces on the Enterprise plan).

**Web app:**
- The production build succeeds (90 routes; average first-load JavaScript 273 kB).
- A smoke test (`scripts/ui-smoke.mjs --all`) opens every page, including every Settings tab and the public site, at 390, 820 and 1440 px and checks for page errors, server errors and horizontal overflow.
- Hands-on QA of ten user journeys (`docs/qa/2026-11-12-functional-qa.md`).

## 3. Known limits

**Security and access**
- Changes to a connector's tool description are detected when its tool list is refreshed, not on a schedule.
- OIDC sign-out also ends the identity provider's session when the provider supports RP-initiated logout (register `<web origin>/login` as a post-logout redirect URI). Edura does not refresh OIDC tokens: after sign-in it uses its own sessions.

**Ingest**
- OCR covers English, German, French, Spanish, Italian and Portuguese. The language data ships in npm packages (`@tesseract.js-data/*`) and is unpacked once into `EDURA_TESSDATA_DIR` (default: the OS temp directory), so OCR works offline and air-gapped. The language comes from the file or workspace language (regional codes such as `pt-BR` map to `pt`). Automatic re-detection after the first page only knows English, German, French and Spanish, so an Italian or Portuguese scan with another language set is read in that language.
- Image description has been tested on the mock model only.
- `.pst` files and legacy `.doc`/`.xls` files with passwords are not supported.

**Office editing**
- Edits are saved as clean new versions, not tracked changes.
- Excel edits can insert and delete whole rows (`Sheet!5:5`; a cell target with insert adds a row after it). Formulas on every sheet, shared and array formulas, merged cells, defined names, tables, filters, conditional formatting, data validation, hyperlinks and chart series references are updated. The edit is refused, and the file left as it was, when a row is anchored to charts, images, comments or page breaks, when a pivot table or an extended (x14) rule or sparkline uses the sheet, when a formula uses INDIRECT or another workbook, when deleting would turn a reference into `#REF!`, or when it would remove a table header or a table's last data row. Columns cannot be inserted or deleted.
- PowerPoint speaker notes can be read, edited and added (a notes page is created from the deck's notes master when a slide has none; a deck without a notes master is refused). Charts are read-only: their data and text are not listed or edited.

**Translations**
- Translations are machine-generated (de, fr, es, it, pt; Portuguese is Brazilian) and have not been reviewed by native speakers.
- Legal page templates and the changelog are English; other locales show a note.

**Billing and new features**
- Stripe is wired but untested against the live service; the default is manual invoicing. Tax is a manual percentage.
- Preview features (MCP access, agent schedules, gap analysis, agent simulation) and optional AI services (web search, dictation) are off until an admin accepts their terms.
- Legal pages and the subprocessor list are templates to be reviewed by counsel and completed by the operator.
- The MCP server has not been tested against a hosted assistant. Browser-based MCP clients are allowed (wildcard CORS without credentials on the MCP, OAuth token and discovery endpoints only).

**Integrations and email**
- Drive/SharePoint agentic search is in Assist only, not in agent runs.
- Gmail, Outlook, Teams, Drive and SharePoint are tested against simulated services. Real use needs your own app registrations (see the README).
- Email needs SMTP or Postmark configured. Otherwise messages are only logged, and admins see a banner.

**Model provider**
- Claude runs on the Anthropic API (default) or on Amazon Bedrock (`LLM_PROVIDER=bedrock`, AWS credentials such as the EC2 instance role, no Anthropic key). The Bedrock provider is tested with the HTTP layer stubbed; it has not been run against a real AWS account.
- On Bedrock, eval runs in batch mode judge live (no Message Batches API) at the standard price, per-workspace model endpoints are not used (every call goes to `BEDROCK_REGION`), and models numbered below 4.7 are not supported. Insights and credit costs stay estimates at Anthropic list prices; AWS bills Bedrock on its own price list.

**Deployment**
- The four Docker images (web, API, worker, collaboration) were built and run with `deploy/docker-compose.prod.yml` on 2026-11-13: migrations, health checks, sign-up, upload, worker ingest and a question thread all worked through the single published web port. Building them found and fixed three problems (download timeouts, the root `tsconfig.base.json` missing from the build stage, a byte-order mark in a package manifest) and one in the compose file (local file storage had no shared volume between API and worker).
- The Helm chart, the EC2 scripts (`deploy/ec2`) and the backup scripts are written and lint- or syntax-checked but have not been run on a real cluster or instance.
- The API and worker images are about 2.5 GB, mostly the local embedding model, ONNX runtime and OCR language data.

## 4. How to run it

See the README:
- `docker compose up -d`
- `pnpm install`, `pnpm build`, `pnpm db:migrate`
- then start the API, worker, collaboration server and web app.

The local demo account is `demo@edura.test` / `Northwind-Briefing-2026`.
