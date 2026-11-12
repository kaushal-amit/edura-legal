# Edura Legal: Phase 8 Build Contracts (closing the parity gaps)

**Input:** the independent audit in `docs/09-feature-parity.md` (202 capabilities: 137 implemented, 29 partial, 27 missing, 9 out of scope). Phase 8 builds every partial or missing item that isn't out of scope, and fixes the quality concerns in that file's section 4. Item numbers below refer to `docs/09` section 3 (gaps, "G#") and section 4 (quality concerns, "Q#").

The out-of-scope list from `docs/08-phase7-gap-analysis.md` section 1 still applies. Use functional parity only: no Harvey names, logos, copy or model names.

## Agents and ownership

### S: Security and governance (Opus)
- **Q1 / G2, sign-in hardening:**
  - a Redis rate limit and progressive lockout on login, signup and password reset, keyed by IP and email, with audit events;
  - a stronger password policy (length, breached-pattern check against a small built-in list, no email in the password);
  - TOTP multi-factor authentication for local accounts: enrol with a QR code (otpauth URI), recovery codes, and a challenge step at login. Admins can require MFA for the workspace. SSO users are exempt.
- **Q2, model configuration:** with `NODE_ENV=production` and no `ANTHROPIC_API_KEY`, the API and worker refuse to start unless `EDURA_ALLOW_MOCK_LLM=true`. Admins see a banner while the mock model is active.
- **Q8, Q9 / G19, connector governance:**
  - sanitise tool descriptions and results (strip zero-width and bidi control characters, and mark the result as untrusted data);
  - pin each allowed tool's description hash, and if a description changes, block the tool until an admin re-approves it, with an alert;
  - per-group connector enablement;
  - confirm-required tools pause in Assist (a confirm card in the stream, then continue) the same way they do in agents.
- **Q13:** a one-time notice before dictation, saying the browser's speech service processes the audio. Admins can turn dictation off (a feature key).
- **Q7:** the UK legislation source shows as unavailable by default when the health check fails (it already does in Research), and Assist explains why it was skipped.
- **G21 (part):** OIDC sign-in alongside SAML (authorisation-code flow with PKCE, discovery URL, JIT provisioning, the same domain rules as SAML).

### P: Sharing and Spaces (Opus)
- **G1, sharing:**
  - `shares` gains a principal type (`user`, `group`, `workspace`) and a principal id.
  - `AccessService` resolves group memberships and workspace-wide shares for every resource type.
  - Every share dialog (threads, projects, grids, workflows, matters, contracts, chronologies, documents, custom agents, playbooks) can share with a user, a group or the whole workspace.
  - Ethical walls still override every share.
  - Migrate existing rows to principal `user`.
- **G13, Spaces:**
  - a `space_admin` role;
  - a per-space analytics tab (activity, active users, runs);
  - documents, custom agents, playbooks and workflows as space resources;
  - guest provisioning by SCIM group (an admin maps a SCIM group to a space as guests).

### W: Word and Outlook add-ins (Sonnet)
- **G3 / Q11, Word Ask and Edit:**
  - attach Vault projects and knowledge sources, choose a writing style and model, and use dictation (with S's notice);
  - preset actions: proofread, translate, redact (with a DLP-style entity list), convert to template, fill template;
  - organisation context (from H) applied when available.
- **G17 (add-in part):** memory is applied to add-in prompts, and edits saved from the add-in feed memory suggestions (reuse `packages/ai/src/memory-p7.ts`).
- **G21 (Outlook):**
  - run custom agents on the open email;
  - create an Outlook draft from a Word selection or an Assist answer;
  - a first-pass review button on a new draft.

### M: Email, cost attribution and the public API (Sonnet)
- **G4 / Q3, email:**
  - an SMTP transport (nodemailer) next to Postmark;
  - a startup warning and an admin banner when the transport is `log`;
  - emails for task assignment, review requests, sharing, intake updates, retention deadlines, exports ready and agent runs finished;
  - per-user email preferences in Settings (on or off per type, plus a daily digest option).
- **G20, cost attribution:**
  - tag usage events with matter and client-matter ids where known (Assist thread tags, matter tasks, grids in matter projects);
  - roll-ups by matter in Insights and admin usage;
  - SCIM profile attributes (job title, practice area) for breakdowns;
  - a "features not enabled yet" recommendations panel for admins.
- **G14, public API completeness:**
  - review-table rows, run, cells and export;
  - custom-agent and workflow runs;
  - playbook review;
  - usage and query-history endpoints;
  - new scopes, then regenerate the OpenAPI document and the SDK.

### I: Ingest and PDF output (Sonnet)
- **Q4 / G7, OCR:** OCR for image-only PDFs (render pages and reuse Tesseract). Multi-language OCR (Q5): English, German, French and Spanish, using the workspace or file language.
- **Vision:** images, charts and diagrams in uploads are described by the vision-capable model and indexed with the page.
- **New file types:**
  - `.doc`, `.ppt`, `.gif`;
  - `.pst`, indexed as emails with their attachments;
  - password-protected PDF and Office files: ask for the password, which is never stored.
- **Tracked changes in PDFs:** strike-through and underline markup kept as annotated text where it can be detected.
- **Q10:** PDF output embeds a Unicode font, so Arabic, Cyrillic, Greek and CJK text prints correctly. Use an OFL font from an npm package; downloading font files from websites isn't allowed.
- **Q12:** redlining a PDF contract either offers converting it to .docx first, or explains clearly in the UI why a redline needs Word.

### G: Grids in Assist, DMS and Vault agents, suggestions, library (Opus)
- **G5, review tables:**
  - add `gridIds` to the query context and a `search_grid` Assist tool that cites cells;
  - @-mention grids;
  - standalone review tables over loose files that aren't in a project.
- **G6, agentic DMS and Vault:**
  - agentic DMS search: an agent tool plans queries against a connected Drive or SharePoint, narrows them, pauses when there are many results, then imports;
  - an "organise this Vault" agent proposes folder moves and renames, and the user confirms before anything changes.
- **G16:** typing suggestions (sources, Vault projects, tables, workflows, agents); Improve-prompt on grid questions; preferred and blocked domains for web search.
- **G15:** a unified Library (prompts, workflows, agents, playbooks, examples, templates) with practice-area tags and an All view; template upload shared with F.
- **G21 (part):**
  - per-column answer language;
  - convert a folder into file groups;
  - grid pagination and virtualised loading for very large tables;
  - a full-screen row previewer.

### F: Office editing, export formatting, workflow builder (Opus)
- **G8, Office files:**
  - edit an existing Vault .docx, .xlsx or .pptx in place as a new version with formatting preserved, from Assist or as an agent tool;
  - export formatting controls (font, size, spacing, margins, alignment);
  - uploaded Word templates used for exports.
- **G10, workflow builder steps and actions:**
  - new step types: conditional branch, optional and skippable steps, file output (docx, xlsx, pptx, pdf), a deep-analysis step, and a connector (MCP) tool step;
  - conversational "edit this agent" and "improve this agent" actions;
  - model-generated improvement recommendations;
  - an agent-run retry policy (G21).

### H: Organisation context, horizon scanning, facts (Sonnet)
- **G9, organisation context:**
  - a workspace document (priorities, negotiating positions, risk appetite) edited in Settings and injected into playbook review, Word suggestions, contract review and Assist (on by default for in-house workspaces);
  - a guided-interview mode in the playbook builder that asks about unwritten positions and turns the answers into rules.
- **G11, Watch:**
  - for relevant items, retrieve the workspace's policies and contracts from Vault and produce cited gap findings;
  - a seed catalogue of public feeds by regulator and jurisdiction that admins can switch on.
- **G18, facts:**
  - chronologies attach to a matter and accumulate facts across uploads;
  - work product built on facts that later change (drafts, memos) is flagged as outdated;
  - facts are linked to the matter page.

### L: Localisation (Haiku), after the others
- **G12 / Q6:** wrap the remaining components in `useTranslations` (string changes only), and fill en, de, fr and es.
- Add Italian and Portuguese locales.
- Add a CI check for missing translation keys.

## Shared-file rules (same as Phase 7)

**Database:**
- New tables and columns go in `packages/db/src/schema-phase8-<agent>.ts` (new tables carry `metadata jsonb`), exported from `packages/db/src/index.ts` with one line.
- To test, apply an idempotent `packages/db/dev/phase8-<agent>.sql` with `node packages/db/dev/apply.mjs phase8-<agent>.sql`, after `pnpm --filter @edura/db build`.
- A column on an existing table: put it in your SQL with `add column if not exists`, and make a minimal edit to that table's schema file, marked `Phase 8 — <agent>`.
- Do not run `drizzle-kit generate`. The lead writes migration 0008.

**Shared code:**
- Audit actions go only in your own `// Phase 8 — <agent>` block in `packages/shared/src/enums.ts`.
- Shared DTOs go in `packages/shared/src/modules/<area>-p8.ts`, with one export line in `packages/shared/src/index.ts`.
- New feature keys: append them to `FEATURE_KEYS` and `FEATURE_DEFINITIONS` in `packages/shared/src/modules/admin-p7.ts`, with one entry each.
- Gate features with `featureEnabled` / `@Feature` / `useFeature`.

**Wiring:**
- Report module registration, nav and settings-tab diffs; the lead applies them.
- English strings only, in `apps/web/messages/en.json` under `<area>P8` (for example `securityP8`). The lead and agent L fill the other languages.
- Don't restyle or reword other agents' components.

**Tests:**
- Add tests for every item: API end-to-end tests in `apps/api/test/<area>-p8.e2e.test.ts`, plus unit tests.
- Build per package (`pnpm --filter <pkg> build`); never run a root `pnpm build`.
- If a file you don't own fails to compile, wait and retry.
- Don't restart processes on :3000, :4000 or :4100, or the worker.
- Tests that need the database must create their DB client lazily, so a suite skips cleanly in CI without one.

**Don't commit. Never print secrets.**
