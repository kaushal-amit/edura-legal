# Edura Legal: Phase 7 Gap Analysis and Build Contracts

**Inputs:**
- Research refresh, 2026-11-11: `docs/research/08-harvey-refresh-platform.md`, `08-harvey-refresh-apps-premium.md`, `08-harvey-refresh-changelog.md`.
- Edura's verified feature inventory, from the same date. Phases 1–6 are built.

**Branding:** functionality only. No Harvey names, logos, copy or model names (such as "Magic Prompt", "Notepad" or "Tenet") appear in the product. Use our own names, given below.

**Premium:** Harvey publishes no plans or prices. Advanced features are switched on per customer ("early access", "by request").
- Edura mirrors this with **workspace feature controls**: an admin can turn opt-in features on or off (section 2, agent G).
- Every Phase 7 feature must work when enabled, and must hide cleanly when disabled.

## 1. Out of scope (cannot be replicated)

- **Licensed partner content:** LexisNexis, Octus, Wolters Kluwer, Tirant lo Blanch, SCC Online, Lovdata, Djøf and others.
- **Proprietary models or benchmarks:** Tenet, the LAB benchmarks.
- **Third-party vendor integrations** that need vendor accounts we don't have: iManage, NetDocuments, PacerPro, Ansarada, Ironclad, Aderant, Box, Intapp, Microsoft 365 Copilot, and Teams chat search.
- **Native mobile apps.** Edura's PWA covers mobile.
- **Audio transcription and DICOM.** These need a speech or medical-imaging model.
- **DeepL.** Translation uses Claude instead (see A7).

## 2. Gaps to build (Phase 7)

Each gap below is owned by one agent: **A**, **B**, **C**, **D**, **F** or **G**. Each agent owns the listed areas plus its own new files. Shared files follow the rules in section 3.

### A: Assist upgrades (Opus)
1. **Global search** (Ctrl/Cmd+K): threads, Vault projects and files, grids, workflows, custom agents, matters, contracts and documents. Results are filtered by access, and selecting one opens it.
2. **@-mentions for sources:** files, Vault projects, knowledge sources and custom agents. The agent case already exists; extend the menu and add the chosen item to the query context as a chip.
3. **Saved knowledge-source filters:** per source (for example a court or date range, an EDGAR form type, web domains), with one default per source applied automatically.
4. **Writing styles:** saved personal styles (name plus instructions, with an optional example text) and shared workspace styles. Pick one in Assist; it is applied to drafting. The Word add-in can use it too (report that diff).
5. **Model picker:** choose a specific model within the tiers the workspace allows (Auto by default). The admin lists allowed models. Record the chosen model on each message.
6. **Web search notice:** a one-time banner per session when the web source is selected, telling the user not to include confidential data. Admins can turn it off.
7. **Translate:** translate pasted text or an uploaded file into a chosen language. A .docx keeps its formatting: translate paragraph by paragraph and rebuild the file. The result is downloadable or saved to Vault. Legal text must never be machine-translated silently.
8. **Help guide:** an "Ask how to use Edura" mode that answers from in-repo help articles (`apps/web/help/*.md`, written by A), with citations to those articles.
9. **Drafts workspace:** a thread can hold several named drafts with an email layout option. Each draft can be saved to Vault (.docx) or opened as a collaborative Document (if Phase 6's `/api/documents` exists, use it; otherwise only save to Vault).

### B: Review grid upgrades (Opus)
1. **New column types:** `duration` and `verbatim` (exact quote only). The model suggests a type from the question.
2. **Conditional columns:** a column can use the answers of other columns as context, and runs after them.
3. **Table instructions:** grid-level instructions applied to every column.
4. **Reference file:** a file attached as context for one column.
5. **Manual input columns:** no AI; users type values.
6. **Cell state:**
   - comments threaded on a cell;
   - colour flags (red, amber, green, blue, purple);
   - lock, which blocks edit, re-run and overwrite;
   - verify mark; verified and locked cells are kept on re-run.
7. **Multi-select cells:** bulk verify, lock, flag or re-run.
8. **Rows:**
   - assign rows to reviewers;
   - filter by reviewer, flag or verified;
   - star rows;
   - file groups, where one row covers several files (for example an email and its attachments).
9. **Grids home page:** every grid the user can access, with filters, starring and "shared with me".
10. **Export:** an optional source-snippets column, plus emailing or notifying the user when a large export is ready.
11. **Natural-language table actions:** an "Ask to change the table" box where the agent proposes a plan of operations, the user confirms, and it executes. The user's permissions apply. Operations:
    - add, remove or revise columns;
    - reclassify;
    - bulk-edit cells by criteria;
    - add or remove rows by criteria;
    - flag and assign.

### C: Vault and governance (Sonnet)
1. **Recycle bin:** deleting a project or file soft-deletes it. Items are restorable for 30 days, or can be purged early. A sweep purges older items, and existing retention runs alongside.
2. **File log export:** CSV of the project's files with metadata (uploader, dates, size, status, hash, folder path), plus an audit trail per file.
3. **Per-project controls:**
   - view-only users cannot download or duplicate files, or see grid prompts;
   - transfer ownership;
   - convert a project to or from a knowledge base.
4. **Folder upload:** keeps the folder structure, so nested folders are created.
5. **Retention per matter or project,** with an admin retention page that previews how many items would be deleted.
6. **Client-matter numbers:**
   - a workspace list of client and matter numbers, imported by CSV;
   - tag threads, projects and grids with one;
   - optional enforcement: a CM# is required before the first Assist query in a thread;
   - an optional acknowledgement of a client AI policy.
7. **Admin Exports page:** audit log, usage and query-history exports, each a CSV created in the background and kept until it expires.

### D: Playbook review upgrades (Opus)
1. **Review parameters:** the party we represent, whose paper it is, the negotiation round, strictness (strict, balanced or lenient), and precedent contracts (Vault files).
2. **Rule structure:** standard position, ordered fallbacks, unacceptable deviations, guidance, and whether the clause's absence is acceptable. Migrate existing rules.
3. **Review modes:** full review, or redline-only for an already negotiated draft. Per-rule results stream in. Per-rule follow-ups: change the position and re-run that rule, or accept some suggestions and re-run the rest.
4. **Review memo:** an exportable .docx memo summarising each rule's classification and suggested redline, with citations.
5. **Playbook builder by conversation:** a chat that drafts rules from uploaded templates or precedents, then tests them on a sample contract.
6. **Playbooks admin page:** every playbook, with filters and owner/editor/viewer roles.
7. **Word add-in:** alternative suggestions shown side by side, and running text-based custom agents in Word.

### F: File outputs and agents in Outlook (Sonnet)
1. **Generate files:** .xlsx (from a table or grid), .pptx (a slide outline from an answer) and .pdf (from an answer or draft). Available from Assist output actions and as agent output types.
2. **Read Excel properly:** formulas and computed values are kept, and citations point to the exact sheet and cell (for example `Sheet1!B12`).
3. **Read Word tracked changes and comments** at ingest: insertions, deletions and comment text are kept as annotated text.
4. **Outlook agent actions:**
   - file selected email attachments to a chosen Vault project;
   - draft a reply grounded in Vault content;
   - "triage my inbox": classify recent mailbox threads by matter or project, using the Phase 5 mail connections.
5. **Memory:**
   - a "remember this?" confirmation card when the assistant infers a lasting preference;
   - answers show which memories were applied, as citations;
   - admins can turn memory on or off for chosen user groups.

### G: Admin, workspace experience and premium controls (Sonnet)
1. **Feature controls** (Settings → Features):
   - each opt-in feature has an on/off switch, scoped to the whole workspace or to chosen groups;
   - opt-in features: writing styles, translate, table actions, file generation, outlook agents, memory, documents, public API, model picker, web search;
   - a shared helper `featureEnabled(ws, user, key)` is used in the API and the web app, and a disabled feature is hidden.
2. **Workspace branding:** logo, display name, accent colour; a login-page message.
3. **Workspace notice:** a banner shown to every member, which they can dismiss.
4. **Notifications hub:** a full page with filters (mentions, approvals, runs finished, sharing), mark all as read, and a deep link for each item.
5. **Space templates:** save a space as a template, with resource placeholders and members by role, and create spaces from one.
6. **View-as-collaborator preview:** see a space as a guest sees it.
7. **Per-organisation access levels in shared spaces:** each organisation is set to view, edit or run.
8. **Agents admin export:** CSV of every custom agent, with owner, sharing level, last run and number of embedded files.

## 3. Shared-file rules (all agents)

- **Database:** put new tables or columns in `packages/db/src/schema-phase7-<agent>.ts` (for example `schema-phase7-b.ts`), with `metadata jsonb` on new tables.
  - Export it from `packages/db/src/index.ts`; that line is lead-reviewed.
  - Do not run `drizzle-kit generate`. To test, apply your changes to the dev DB with an idempotent script, `packages/db/dev/phase7-<agent>.sql` (`create table if not exists`, `alter table ... add column if not exists`), run with `node packages/db/dev/apply.mjs phase7-<agent>.sql`. The lead creates `apply.mjs` and writes the real migration afterwards.
- **Shared enums:** append audit actions only inside your own block in `packages/shared/src/enums.ts`, marked `// Phase 7 — <agent>`; the lead creates the blocks.
- **Other shared files:** new zod schemas and DTOs go in `packages/shared/src/modules/<area>-p7.ts`, with one export line added to `packages/shared/src/index.ts`.
- **Modules, nav and settings tabs:** for API module registration, sidebar entries or settings tabs, report the exact diff instead of editing; the lead applies it. You may create new pages and components.
- **Translations:** user-facing strings use next-intl `t()` with keys added to `apps/web/messages/en.json` only, under your own top-level key (`assistP7`, `gridP7`, `vaultP7`, `playbookP7`, `filesP7`, `adminP7`). The lead fills de, fr and es; English is the fallback.
- **Tests:** add tests for every feature (API e2e in `apps/api/test/<area>-p7.e2e.test.ts`, unit tests in packages). Builds: `pnpm --filter <pkg> build`, never a root `pnpm build`.
  - If a build fails in a file you don't own, wait and retry.
  - Don't restart the processes on :3000 or :4000, or the worker.
- **Don't commit.** Never print secrets.
