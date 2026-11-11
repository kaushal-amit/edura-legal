# Edura Legal: Build Contracts (Phase 3)

Phase 3 adds four areas: **Facts & Chronologies**, **Intake**, **Word and Outlook add-ins**, and **Mobile** (an installable PWA with scanning and dictation). Each area is built by one agent, end to end: API, AI, worker, and web.

Read these first; all their rules still apply, and this document only adds to them:
- `docs/02-build-contracts.md` (Phase 1)
- `docs/03-phase2-contracts.md` (Phase 2), especially section 2 "Shared rules"
- `docs/research/04-phase3-features.md`, for what each feature should do

Phases 1 and 2 work and are verified against real Claude. **Do not break them.** Run the existing tests for any package you touch.

---

## 1. Ownership

The lead has already written the shared scaffold. **Edit only files you own.** If you need a change in a file you don't own, finish your work and put the exact change in your report; the lead integrates it.

### Frozen (lead only)

- `packages/db/**`. **All Phase 3 tables already exist** in `packages/db/src/schema-phase3.ts` (migration `0002_phase3.sql`, applied). Do not add migrations; put extra fields in each table's `metadata` jsonb. `sessions.client` (`'web' | 'addin'`) is new.
- `packages/queue/**`. It provides:
  - `QUEUES.chronology` / `QUEUES.intake`
  - `enqueueChronology({chronologyId, action:'extract'|'analyze', fileIds?})`
  - `enqueueIntake({requestId, action:'triage'|'run'})`
  - `channel.chronology(id)` / `channel.intake(workspaceId)`
- `packages/shared/src/{enums,api,dto,stream,citations,index}.ts`. `AUDIT_ACTIONS` includes the Phase 3 actions you need (`chronology.*`, `intake.*`, `addin.pair`, `addin.revoke`, `scan.create`). Use only those names.
- `packages/ai/src/index.ts`, `packages/ai/src/llm/**`. `TaskKind` adds `'chronology' | 'intake' | 'addin' | 'scan'`. `ChatRequest.messages` accepts image blocks (Anthropic `MessageParam`).
- `packages/retrieval/**`. New: if `files.metadata.ocrPages` is a `string[]`, ingestion uses those page texts instead of parsing the file (for scans).
- `apps/api/src/app.module.ts`, `apps/api/src/auth/**`, `apps/api/src/common/**`. New in common:
  - `access.service.ts` has `ShareType` with `'chronology' | 'intake_request'`.
  - `access.resource(auth, 'chronology', id, ownerId, need, 'Chronology')` works, including ethical walls: a chronology inherits walls on its project or matter.
  - `access.file()` now lets someone who can see a chronology read its source files (view), and lets internal members and the requesting member read intake attachments (`files.metadata.intakeRequestId`).
  - Chronologies and intake requests are **not** shared through Spaces in Phase 3.
- **Add-in auth (done by the lead):**
  - `SessionGuard` accepts `Authorization: Bearer <64-hex token>` as well as the cookie.
  - `POST /api/auth/addin/code` (signed in) returns `{code, expiresAt}`: a one-time code, 8 characters, valid 10 minutes.
  - `POST /api/auth/addin/token` (public, rate-limited) takes `{code}` and returns `{token, expiresAt, me}`. The token is valid 30 days.
  - `GET /api/auth/addin/sessions` lists the caller's add-in sessions, and `DELETE /api/auth/addin/sessions/:id` revokes one.
  - Guests cannot pair.
- `apps/worker/src/main.ts`. It already registers `handlers/chronology.ts` and `handlers/intake.ts` (`process` and `tick`).
- `apps/web`:
  - `src/app/(app)/settings/page.tsx` already mounts `AddinsSection` (personal tab "Office add-ins") and `IntakeSettingsSection` (admin tab "Intake").
  - `components/ui/*`, `globals.css`, `lib/*`.
  - `components/shell/Sidebar.tsx` and `src/app/(app)/layout.tsx` already have nav entries for Chronologies and Intake. Agent **P** may change them **for responsive and mobile behaviour only**.
- **Dependencies** are already installed (do not run `pnpm add`): `pdf-lib` in api, `@types/office-js` in web, `undici` and `jszip` in ai. If you truly need another, say so in your report.

### Per agent

| Agent | Owns (create anything under these paths) |
|---|---|
| **F: Facts & Chronologies** | `packages/shared/src/modules/chronology.ts`; `packages/ai/src/modules/chronology.ts` (+ `packages/ai/src/chronology/**`); `apps/api/src/chronologies/**`; `apps/worker/src/handlers/chronology.ts`; `apps/web/src/app/(app)/chronologies/**`, `apps/web/src/components/chronology/**`; tests `apps/api/test/chronologies.e2e.test.ts`, `packages/ai/test/chronology.test.ts` |
| **N: Intake** | `packages/shared/src/modules/intake.ts`; `packages/ai/src/modules/intake.ts` (+ `packages/ai/src/intake/**`); `apps/api/src/intake/**`; `apps/worker/src/handlers/intake.ts`; `apps/web/src/app/(app)/intake/**`, `apps/web/src/app/(public)/portal/**`, `apps/web/src/components/intake/**`, `apps/web/src/components/settings/IntakeSettingsSection.tsx`; tests `apps/api/test/intake.e2e.test.ts`, `packages/ai/test/intake.test.ts` |
| **O: Office add-ins** | `packages/shared/src/modules/addin.ts`; `packages/ai/src/modules/addin.ts` (+ `packages/ai/src/addin/**`); `apps/api/src/addin/**`; `apps/web/src/app/addin/**` (task panes, own layout, manifests route), `apps/web/public/addin/**`, `apps/web/src/components/addin/**`, `apps/web/src/components/settings/AddinsSection.tsx`; tests `apps/api/test/addin.e2e.test.ts`, `packages/ai/test/addin.test.ts` |
| **P: Mobile (PWA, scan, dictation)** | `packages/shared/src/modules/scan.ts`; `packages/ai/src/modules/scan.ts` (+ `packages/ai/src/scan/**`); `apps/api/src/scans/**`; `apps/web/src/app/manifest.ts`, `apps/web/src/app/icon*`, `apps/web/src/app/apple-icon*`, `apps/web/public/sw.js`, `apps/web/public/icons/**`, `apps/web/src/app/(app)/scan/**`, `apps/web/src/app/offline/**`, `apps/web/src/components/pwa/**`; **responsive-only edits** to `components/shell/Sidebar.tsx`, `src/app/(app)/layout.tsx` and Phase 1/2 page files (CSS classes and layout wrappers, never data logic); **dictation** in `apps/web/src/components/assist/PromptBox.tsx`; tests `apps/api/test/scans.e2e.test.ts`, `packages/ai/test/scan.test.ts` |

Each stub already exists and compiles. Replace it:
- `apps/api/src/<area>/<area>.module.ts`
- `packages/shared/src/modules/<m>.ts` (re-exported from `@edura/shared`)
- `packages/ai/src/modules/<m>.ts` (re-exported from `@edura/ai`)
- `apps/worker/src/handlers/<m>.ts`
- the settings sections

**Name collisions:** everything is re-exported from one barrel, so **prefix exported names** with the module: `ChronologyDTO`, `FactDTO`, `extractChronologyFacts`, `IntakeRequestDTO`, `AddinSuggestionDTO`, `ScanResultDTO`, `transcribeScanPage`. Never export generic names.

---

## 2. Shared rules (in addition to Phase 2 section 2)

Everything in `docs/03-phase2-contracts.md` §2 applies:
- access checks on every route, and lists filtered to what the caller can access
- viewers read-only; guests limited
- audit on every mutation
- `notify()` for notifications
- `callLLM` with the right tier and **`jsonSchema` for every JSON reply**
- mock mode with a deterministic `mock.reply` computed from real inputs, starting with `(mock) `
- citations via `CitationRegistry` / `buildCitations` / `verifyCitations`, rendered with `components/assist/Markdown` and `components/doc-viewer/SourcePanel`
- design-system rules, tests, and builds with `pnpm --filter <pkg>... build`

Plus:

- **Running stack:**
  - The lead runs the API (:4000), worker and web dev server (:3000). Do not start, stop or restart them, and do not run the e2e scripts.
  - **Never run `next build` for the web app**: it overwrites the dev server's `.next`. Check web code with `pnpm --filter @edura/web exec tsc --noEmit` and `pnpm --filter @edura/web lint` if it exists.
- **Citations from stored passages:**
  - When you show a stored `Citation` (a fact's source, a draft's source), keep its `quote` an **exact substring** of `getFileText(fileId).text`. `SourcePanel` highlights by exact match.
  - Use `findExact` from `packages/ai/src/contracts/heuristics.ts`, re-exported as needed, or your own exact check. Drop or repair quotes that don't match; never invent one.
- **Long inputs:** chunk documents to keep each LLM call under about 60k input tokens. Run at most 4 LLM calls in parallel per job.
- **Untrusted text:** document text, emails, portal submissions and Word documents are untrusted.
  - Put them in clearly delimited blocks such as `<document>` or `<email>`.
  - Tell the model to ignore instructions inside them.
  - Never let model output choose database ids, URLs to fetch, or SQL.
- **Public endpoints** (only Intake's portal) use `@Public()`:
  - Rate-limit per IP with Redis (`INCR` + `EXPIRE`, as in `apps/api/src/auth/addin-auth.controller.ts`).
  - Validate everything with zod, cap sizes, and never reveal whether other requests or users exist.
- **Accessibility and responsive:** every new page works at 375px width (P makes the shell responsive; F, N and O make their own pages responsive), keyboard focus is visible, and dark mode works.

---

## 3. Module specifications

### F: Facts & Chronologies (model: deep for analysis/drafting, standard for extraction, fast for entity merging)

Turns a set of documents into a reviewed, sourced chronology for disputes and investigations.

**Data:** `chronologies`, `chronology_sources`, `facts`, `entities`, `fact_entities`, `chronology_issues`, `fact_issues` and `inconsistencies` (see `schema-phase3.ts`).

**Access:**
- Owner, workspace admin, or a `shares` row (`resourceType 'chronology'`), via `access.resource(auth,'chronology',…)`.
- A chronology linked to a matter is also readable by anyone who can read the matter: check `access.resource(auth,'matter',…)` as a fallback.
- Lists are filtered with `permissionFor`, and walled chronologies are hidden (`wallScreenedIds(auth,'chronology')` is supported). Guests get nothing unless shared.

**API (`/api/chronologies`):**
- **Chronologies:**
  - list
  - create `{name, description?, perspective?, matterId?, projectId?, fileIds?}`
  - get (with counts by status, significance and entity, open inconsistencies, extraction progress)
  - patch
  - delete (owner)
  - share `{email, permission}`
- **Sources:**
  - `POST :id/sources {fileIds?: string[], projectId?: string}` adds files (the caller must be able to read each file; a project adds all its ready files) as `pending`.
  - `DELETE :id/sources/:fileId` removes a file and its facts.
  - `POST :id/extract` enqueues extraction of pending sources.
  - Sources must be `ready` (ingested) before extraction.
- **Facts:**
  - `GET :id/facts` with filters `status`, `significance`, `entityId`, `issueId`, `q`, `from`, `to`, `sourceFileId`.
  - `POST :id/facts` adds a manual fact.
  - `PATCH :id/facts/:factId` updates description, date fields, significance, status (`proposed|accepted|rejected`), `entityIds` and `issueIds`. An edit records `editedBy`.
  - `DELETE` a fact.
  - `POST :id/facts/bulk {factIds, status}`.
- **Entities:** list, rename/patch (name, kind, description, aliases), and merge `{fromId, intoId}`.
- **Issues:** CRUD. Issues can be suggested by the AI during analysis.
- **Inconsistencies:** list, and patch `{status: 'resolved'|'dismissed'}`.
- `POST :id/analyze` enqueues entity linking and the inconsistency check.
- **Exports:** `GET :id/export?format=csv|docx`. Accepted and proposed facts, sorted by date, with sources (file, page) and quotes. Rejected facts are excluded. The docx is a proper table.
- **Drafts:**
  - `POST :id/drafts {kind: 'chronology_memo'|'witness_outline'|'issue_summary', entityId?, issueId?, instructions?}` returns `{markdown, citations}`, built only from the chronology's facts.
  - Each statement cites the fact's source passages: register them with `registry.addTarget(citation.target, passageText)`.
  - Store drafts in `chronologies.metadata.drafts` as `[{id, kind, title, markdown, citations, createdAt, factsVersion}]`.
  - A draft is **outdated** when facts changed after it was generated. Keep a `factsVersion` counter in metadata, bumped on any fact change. Show an "Outdated" badge.
- `GET :id/events`: SSE of `channel.chronology(id)` for extraction progress.

**Worker (`handlers/chronology.ts`):**
- **`extract`:** for each pending source file:
  - Read the text and chunks, then window the text.
  - Ask the model (standard tier, `jsonSchema`) for facts: `{dateText, dateIso: 'YYYY-MM-DD'|'YYYY-MM'|'YYYY'|null, precision, description, significance, people[], organizations[], issues[], quote}`. The quote must be an exact sentence or span from the window.
  - Validate each quote against the file text. Map it to the chunk that contains it, for the citation `target`.
  - Create the facts as `proposed`.
  - Merge near-duplicates: the same date and the same entities with overlapping description. Keep one fact and union the citations.
  - Mark the source `done` with its `factCount`.
  - Publish progress events.
  - At the end, enqueue `analyze`.
- **`analyze`:**
  - Resolve entities: cluster names and aliases from facts into `entities`, with the fast tier.
  - Link `fact_entities`.
  - Suggest issues (deep tier) when none exist.
  - Detect inconsistencies (deep tier) over the date-sorted facts, in windows: conflicting accounts of the same event, date mismatches, impossible sequences, gaps, and new facts that challenge accepted ones (`kind 'challenge'`). Store them with `factIds` and a plain-English explanation.
  - Don't duplicate open inconsistencies on re-run.
- Status moves `idle → extracting → analyzing → ready`, or `failed` with `error`.
- Adding sources later runs again for the new files only, then re-analyzes.

**Web (`/chronologies`):**
- **List:** cards or table with name, matter, sources, facts, open inconsistencies and updated date; "New chronology" (pick a matter or Vault project and files).
- **Detail page:** a header with status and progress, then tabs:
  - **Facts:** a virtualized table with date (as written, sorted by `dateStart`), fact, significance, people, issues, source and status. Includes filters, keyboard navigation and bulk accept/reject. A detail panel shows the source passage in `SourcePanel` (exact highlight), with edit, accept/reject and re-tagging.
  - **Timeline:** a vertical timeline grouped by year and month, with key facts emphasised and a filter by entity or issue.
  - **People & entities:** counts, merge, and a click to filter facts.
  - **Issues**
  - **Inconsistencies:** cards with the linked facts side by side, plus resolve or dismiss.
  - **Sources:** files with extraction status; add from Vault or the matter project.
  - **Drafts:** generate, view with citations, export .docx using the Phase 1 docx export helpers if suitable. Outdated drafts show an "Outdated" badge.
- Reuse `components/grid/**` patterns for the virtualized table.

**Tests:**
- Pure functions: date normalisation, quote validation, duplicate merging, rule-based inconsistency hints.
- The mock extraction flow end to end.
- An API e2e with sources → extract → facts with exact quotes → accept/reject → analyze → inconsistencies → export CSV/docx → drafts with citations.
- Access: non-owner 404, shared view, walled 404 via the project wall.

### N: Intake (model: fast for triage/classification, standard for answers, deep only if needed)

A single front door for requests to Legal.

**Data:** `intake_portals`, `intake_request_types`, `intake_rules`, `intake_requests` and `intake_messages`.

**Who sees what:**
- **The internal team:** any workspace member except guests sees the shared queue. Viewers are read-only.
- **Admins** configure types, rules and the portal.
- **A member requester** sees and replies to their own requests (`requesterUserId`) even if their role is viewer. Use `@AllowViewer()` on their reply route.
- **Portal requesters** (no seat) use a private status link. The token is shown once; only its sha256 is stored in `accessTokenHash`.
- Guests have no access to intake.

**API (`/api/intake`):**
- **Admin setup:**
  - `GET/PUT /portal`: `{enabled, slug, title, intro, allowedDomains}`. The slug is unique and URL-safe.
  - Types CRUD at `/types` (fields editor data, route, defaults, SLA). Seed 4 sensible example types on first `GET /types` for a workspace: NDA / contract review (route `contract_review`), Vendor agreement / DPA, Policy question (route `agent` or lawyer), Marketing claim approval.
  - Rules CRUD at `/rules` with ordered priority, conditions on `type`, `priority`, `answers.<key>` and requester email domain; actions assign, reviewer, priority, route or escalate.
- **Requests:**
  - `GET /requests` with filters `status`, `assignee=me|unassigned|<id>`, `typeId`, `priority`, `q`, `mine` (requester).
  - `POST /requests` (member submits, `channel 'web'`, multipart with files: attachments are stored with `saveUpload` with no project or thread and `metadata.intakeRequestId`, then `enqueueIngest`).
  - `GET /requests/:id` (with messages, attachments, triage, linked run/contract/matter).
  - `PATCH /requests/:id` (status, priority, assignee, reviewer, typeId, dueAt).
  - `POST /requests/:id/messages {body, internal}`. A requester can't post internal messages.
  - `POST /requests/:id/triage`: re-run AI triage.
  - `POST /requests/:id/route`: run the routed action now.
  - `POST /requests/:id/resolve {resolution}`: status `resolved`, notify the requester (member: notification; portal: visible on the status page).
  - `GET /events`: SSE of `channel.intake(workspaceId)`.
- **Public portal** (`@Public()`, per-IP rate limit about 10 submissions per hour and 60 reads per minute):
  - `GET /intake/public/:slug` returns the portal, its public active types and their fields (only when enabled).
  - `POST /intake/public/:slug/requests` (multipart): `requesterName`, `requesterEmail` (checked against `allowedDomains`), `typeId`, `title`, `description`, `answers` (JSON) and up to 5 files, 25 MB each. Returns `{reference, statusToken}`.
  - `GET /intake/public/requests/:token` shows the status, reference, title, the non-internal messages, the resolution and attachment names.
  - `POST /intake/public/requests/:token/messages {body}` is the requester's reply. A request in `waiting_on_requester` moves back to `triage`.
  - Never expose internal notes, assignee emails, or other requests.
  - **No email is sent** (there is no mail infrastructure); the status link is the channel. Say so in the portal UI ("Save this link").

**Routing and triage (worker `handlers/intake.ts`):**
- On submit, enqueue `triage`. Triage does this:
  1. Apply rules (a pure function `evaluateIntakeRules(request, rules)`, with full unit tests).
  2. AI triage (fast tier, `jsonSchema`) returns a summary, a suggested type if missing, a priority suggestion, risk flags, and **missing required details** as plain-English questions.
  3. If details are missing, post one requester-visible agent message (`fromAgent`) with the questions, and set `waiting_on_requester`.
  4. Otherwise apply the type's route:
     - `lawyer`: assign the default assignee and notify.
     - `agent`: create an agent run with the type's approved workflow and inputs from the answers and attachments, then auto-start if `autoRun`. Follow how `apps/worker/src/handlers/schedules.ts` creates and enqueues runs. When the run completes, set `in_review` with the reviewer notified and the output kept as a draft resolution.
     - `contract_review`: create a contract from the attached .docx/.pdf using the Contracts module's existing service functions, without modifying contracts code (if none fits, report the exact change you need). Link `contractId`, and set `in_progress`.
- **`tick`:** escalate requests past their SLA (`createdAt + slaHours`, not resolved): set priority `urgent` and notify the reviewer, assignee and admins once (record `metadata.escalatedAt`).
- **Audit:** `intake.submit`, `intake.assign`, `intake.status`, `intake.message`, `intake.route`, `intake.resolve`, and `intake.type_*` / `intake.rule_update` / `intake.portal_update`.

**Web:**
- **`/intake`:**
  - Queue tabs: Triage (new, triage, waiting), My tasks, All, Resolved.
  - A table with reference, title, type, requester, priority (with SLA countdown), status, assignee and updated date.
  - Quick assign and status, plus "New request".
- **`/intake/[id]`:**
  - A two-column layout: a conversation thread (requester-visible versus internal notes clearly distinguished) on one side; details, triage, routing and linked items on the other.
  - Actions: assign, status, re-triage, run route, resolve with a resolution editor.
- **Admin `IntakeSettingsSection`:**
  - portal on/off, slug with a copyable public link, title, intro and allowed domains
  - request types with a field builder (add, reorder and remove fields; type, required, options), route, defaults and SLA
  - rules with conditions and actions, plus a priority order
- **Public pages:**
  - `/portal/[slug]`: a clean branded form. Pick a type, then dynamic fields, then attachments, then submit. A success screen shows the reference and the private status link with copy.
  - `/portal/r/[token]`: status, conversation and a reply box.
  - These live in `app/(public)/…`, outside the signed-in app layout, and must work without a session.

**Tests:**
- `evaluateIntakeRules` and the field validation (unit).
- Mock triage that asks for missing details.
- API e2e:
  1. Portal enable.
  2. Public submit with an attachment.
  3. Status via token, internal notes hidden, and a wrong token gives 404.
  4. The rate limit returns 429.
  5. Rules assign, the triage question goes to `waiting_on_requester`, and the requester's reply returns it to triage.
  6. Contract-review routing creates a contract.
  7. Resolve.
  8. Access: a guest gets 403, a viewer can't modify, and a member requester sees only their own.

### O: Word and Outlook add-ins (model: deep for edits and drafting, fast for email summaries)

Office.js task panes served by the web app. They authenticate with the lead's pairing-code bearer flow.

**Auth flow (web, `components/addin/**`):**
- The task pane shows "Connect to Edura". It opens `Office.context.ui.displayDialogAsync('<origin>/addin/connect')`, a top-level window where the normal cookie or SSO sign-in works.
- `/addin/connect` (signed in) calls `POST /api/auth/addin/code` and `Office.context.ui.messageParent(code)`. If it isn't signed in, it sends the user to `/login?next=/addin/connect`. Check that login honours `next`; if it doesn't, report it.
- The pane exchanges the code at `POST /api/auth/addin/token` and stores the token in `localStorage` under its own key. All add-in API calls go through a small client in `components/addin/api.ts` that adds `Authorization: Bearer`.
- **Fallback:** the user can paste a code generated in Settings → Office add-ins. `AddinsSection` offers "Generate pairing code" and lists and revokes add-in sessions.
- **Sign out** deletes the token: call `POST /api/auth/logout` with the bearer, which works.

**Word task pane (`/addin/word`):**
- **Threads:** ask about the open document or the selection.
  - Upload the current document to a new Assist thread: get it with `Office.context.document.getFileAsync(Office.FileType.Compressed)` as .docx, falling back to body text as .txt. Use `POST /api/threads` and `POST /api/threads/:id/files`, wait for ready, then stream answers with the existing Assist SSE endpoint.
  - Clicking a citation selects the cited text in the document. Use `Word.run`, `body.search(quote.slice(0, 200))`. `search()` has a 255-character limit, so for long quotes search the start and end and expand the range.
- **Edit:** the user gives an instruction, scoped to the selection or the whole document.
  - `POST /api/addin/word/suggestions {text, scope, instruction, playbookId?}` returns `{suggestions: [{id, original, replacement, rationale}]}`. Every `original` must be an exact substring of `text`; the server validates and drops the rest.
  - The pane shows each suggestion with a diff preview and three actions: **Apply** (a tracked change), **Apply with comment** (a tracked change plus `insertComment(rationale)`), **Discard**. There is also "Apply all".
  - Applying sets `context.document.changeTrackingMode = Word.ChangeTrackingMode.trackAll` (WordApi 1.4), finds `original`, and calls `insertText(replacement, 'Replace')`. If the text isn't found, say so for that suggestion.
- **Playbook:** review the open document against a playbook.
  - `POST /api/addin/word/playbook-review {fileName, docxBase64, playbookId}` creates a contract through the Contracts module's existing services (as Intake does; report any change you need) and returns `contractId`.
  - The pane polls `GET /api/contracts/:id` and lists findings with Deviates / Needs review / Aligned labels.
  - "Apply redline" puts `suggestedRedline` in place of `clauseText` as a tracked change. "Open in Edura" opens the full review.
- **Save to Vault:** upload the current document to a chosen Vault project.

**Outlook task pane (`/addin/outlook`, read mode):**
- Read the current item: subject, from, to, date, and body text via `item.body.getAsync('text')`. Long threads are capped at about 50k characters.
- **Summarize:** `POST /api/addin/outlook/summarize` returns `{summary, keyPoints[], actionItems[], needsJudgment, judgmentReasons[]}` (fast tier, `jsonSchema`).
- **Draft reply:** `POST /api/addin/outlook/draft-reply {email, instruction?, projectIds?}` returns `{body, citations}`.
  - It grounds the reply in the selected Vault projects with hybrid search and cites passages.
  - The pane shows it with the citations and offers "Insert reply", using `item.displayReplyForm(html)`.
- **Save to Vault:** `POST /api/addin/outlook/save {projectId, email, attachments?: [{name, contentBase64}]}` stores the email as a .eml or .txt plus the attachments (via `item.getAttachmentContentAsync`, capped) in the project and ingests them.

**Manifests:**
- `GET /addin/manifest/word.xml` and `/addin/manifest/outlook.xml` are Next route handlers that generate add-in-only XML manifests (TaskPaneApp for Word, MailApp for Outlook).
- `SourceLocation` uses `NEXT_PUBLIC_ADDIN_ORIGIN` (default `https://localhost:3000`). Icons go in `public/addin/`.
- Document sideloading and HTTPS dev (`next dev --experimental-https`) in a short `apps/web/src/app/addin/README.md`.
- Load Office.js from `https://appsforoffice.microsoft.com/lib/1/hosted/office.js` only in the add-in layout.

**Dev harness:**
- `/addin/word?harness=1` and `/addin/outlook?harness=1` replace Office.js with an in-memory fake: a document body with search, insertText and a tracked-changes log, comments, and a sample email. The panes can then be exercised in an ordinary browser.
- The harness must never be active inside real Office.

**Tests:**
- Suggestion validation (exact originals, overlap removal).
- Search-range splitting for long quotes.
- Manifest XML (well-formed, correct origin).
- Mock flows for summarize, draft-reply and suggestions.
- API e2e: bearer auth via pairing works on the add-in routes, an invalid token gives 401, and a guest can't pair.

### P: Mobile, as an installable PWA (model: standard for page transcription)

**Installable PWA:**
- `app/manifest.ts`: name "Edura Legal", short_name "Edura", `display: standalone`, theme colours from the design tokens, start_url `/`.
- 192 and 512 PNG icons plus a maskable icon, generated with `next/og` `ImageResponse` in `app/icon.tsx` / `apple-icon.tsx` or as static PNGs you create.
- `public/sw.js` service worker:
  - cache-first for `/_next/static/**` and icons
  - network-only for `/api/**` and HTML, falling back to `/offline` when offline
  - never cache API responses or signed-in HTML
  - versioned cache with cleanup
- Registered from `components/pwa/` in production only (or behind `NEXT_PUBLIC_ENABLE_SW=1`), with an install prompt (`beforeinstallprompt`) and an "update available" toast.

**Mobile shell (below 768px):**
- The sidebar becomes an off-canvas drawer (focus-trapped, Escape closes it), with a top bar (menu, title, notifications).
- A bottom tab bar: Assist, Vault, Matters, Scan, More.
- Make the key Phase 1/2 pages usable at 375px width with CSS-only changes: Assist home and thread, Vault project, matter board (horizontal scroll), contract review (stacked panels), Spaces and Watch.

**Dictation:**
- A microphone button in `PromptBox` that uses the Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`), with interim text and a listening indicator.
- It's hidden when unsupported, and its permission errors are explained.

**Scan (`/scan`):**
- Capture pages with `<input type="file" accept="image/*" capture="environment" multiple>`.
- Thumbnails can be reordered and removed.
- The client downsizes each page to about 2000px JPEG with a canvas.
- Choose a destination (a Vault project, or "new Assist thread") and a title.
- `POST /api/scans` (multipart `pages[]`, up to 20 pages of 10 MB each; `title`; `projectId` or `threadId`). It builds a PDF with `pdf-lib`, one page per image, and transcribes each page.
  - **Transcription:** `transcribeScanPage(image)` uses Claude vision (standard tier, plain text, "transcribe exactly, keep line breaks, mark illegible as [illegible]").
  - **In mock mode,** it falls back to the existing tesseract OCR: `parseDocument(buffer, 'jpg')` from `@edura/retrieval`. If that fails too, it uses `(mock) Scanned page N`.
  - The pages are saved with `saveUpload`: a .pdf with `metadata.ocrPages` (string[]), `metadata.scanned=true` and `pageCount`, followed by `enqueueIngest`.
  - It returns the file DTO and audits `scan.create`.
  - Access: the caller needs edit on the project, or owner/edit on the thread.
- The page shows ingest status, and then "Open" or "Ask about it".

**Tests:**
- Scan API e2e: two small generated PNG pages, then a PDF stored with `ocrPages`; ingest it (call `ingestFile` directly in the test) and check that the text is searchable.
- Access 404/403.
- Unit tests for the manifest and service worker (the cache strategy as pure functions where possible).

---

## 4. Definition of done (every agent)

- Your package tests and type checks pass. The API e2e boots against the docker DB, and existing tests still pass.
- Every flow works in **mock mode** and with real Claude.
- Your report lists:
  1. the files changed
  2. the endpoints and pages
  3. the test counts (as you ran them)
  4. the integration requests for the lead, as exact diffs
  5. known limits, honestly stated

  Do not claim anything you did not run.
