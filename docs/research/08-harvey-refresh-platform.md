# Harvey platform refresh (functional re-crawl)

Research date: 2026-11-11. Supplements `01-product-inventory.md`. No Harvey branding or marketing copy is reproduced; descriptions are paraphrased functional facts.

**Labels:** NEW = not in 01. MORE DETAIL = adds to an item in 01. [S] = stated by Harvey on the cited page. [I] = inference by the researcher. [3P] = third-party. [U] = not stated.

**Method and caveat:** The public release-notes index (https://help.harvey.ai/release-notes, pages 1-13 read) was readable without login and is the main source. Individual help-center articles (https://help.harvey.ai/articles/...) redirect to a login, so step-by-step instructions inside them could not be read. Where steps are missing, only the release-note one-liner is available. Model names below are copied as the release notes list them; the researcher did not verify them independently.
Plan tiers: Harvey publishes no plan matrix. Items said to need a request, early access or an add-on are marked "gated". Everything else is [U] for plan tier.

---

## 1. Assistant

Sources: https://help.harvey.ai/release-notes (pages 1-13); https://www.harvey.ai/blog/what-the-harvey-agent-changes-about-legal-research

| # | Feature | What the user can do / behaviour | Label |
|---|---|---|---|
| 1.1 | Thread planning (Jul 15, 2026) | Assistant plans multi-step requests, checks in at key decision points, and tracks several tasks in parallel inside one thread. | NEW |
| 1.2 | Agent nudges and routing (Oct 14, 2026) | While typing a request, Harvey suggests sources to attach (vaults, review tables, knowledge sources, connectors, custom agents). Automatically suggests a custom agent when the request matches one the user can access. One request can yield several outputs. Suggestions of existing workflows when a task matches (Feb 20, 2026). | NEW |
| 1.3 | Deep Analysis | Launched Aug 29, 2025. Multi-step planned research that returns a report-style cited answer. Since Nov 5, 2025 it can draw on Vault, iManage, web, uploaded files and knowledge sources. Later added to custom workflows (Feb 18, 2026), mobile (May 6, 2026) and Android (Jun 17, 2026). Model choice for it is [U]. | NEW |
| 1.4 | Model Selector | Optional; Auto is default [3P search summary of help center]. Models listed over time: GPT-5/5.1/5.2/5.4/5.5/5.6 Sol, GPT-6 family (Astra, Sol, Luna), Claude Sonnet 4.5/4.6/5/5.5, Opus 4.6/4.7/4.8/5/5.5, Gemini 4 Argon, Mistral Medium 3.5, Fable 5/5.1. Some are gated: Fable and GPT-6 Astra are for workspaces that request or opt in; GPT-5.6 Sol US/EU only. Available in Assistant, Vault, Workflow Builder, Word add-in (May 21, 2026), iOS (Apr 15, 2026) and Android (Jun 17, 2026). | NEW |
| 1.5 | Voice | Voice prompting in the mobile app (Mar 4, 2026); live dictation with real-time text and no length limit (Sep 23, 2026); dictation in Word and Outlook add-ins (Jul 15, 2026). | NEW |
| 1.6 | @-mention sources (Dec 4, 2025) | Type @ in the prompt to tag specific files or knowledge sources. | NEW |
| 1.7 | Multi-source queries | Nov 2025: two knowledge sources per query. Aug 19, 2026: up to five sources per query (two on mobile as of Aug 5, 2026). | NEW |
| 1.8 | Custom knowledge-source filters (Sep 21, 2026) | Save a filter for each knowledge source (including web search) and set one as default for that source. | NEW |
| 1.9 | Shaped web search (Apr 15, 2026); Parallel provider (Feb 4, 2026) | Configurable controls for open-web relevance and source quality; opt-in use of a different web search provider. A pop-up warns the user when a query leaves Harvey, reminding them not to enter sensitive data (Oct 2025). | NEW |
| 1.10 | Improve Prompt / "Magic Prompt" | "Improve" button rewrites a prompt (May 2025); also works over a review table question (Feb 2026); on iOS and Android. | NEW |
| 1.11 | Library | Shared prompts, workflows, agents, playbooks, examples in one place with filters and an All tab. Admins can bulk-upload up to 500 prompts via CSV (Jun 3, 2026). 70+ prompts across 18 practice areas added Jan 2026. Library tab on iOS and Android. Template upload for document/presentation generation (Oct 28, 2026). | NEW |
| 1.12 | Writing styles (Mar 18, 2026) | Saved custom styles tailor output tone and local preferences; usable on mobile and in Word. | NEW |
| 1.13 | Notepad (Jul 29, 2026) | The draft editor, renamed Notepad: multiple drafts, an email layout, one-click convert to Word, save to Vault. Draft/Assist modes from 01 were merged into a combined draft+chat workspace in Aug 2025. | MORE DETAIL |
| 1.14 | File creation and editing | Edit .docx keeping formatting (Mar 25, 2026); create/edit PDFs (May 6, 2026); create/edit PowerPoint and Excel (Apr 15, 2026). Agents can also do Word, PowerPoint, Excel (May-Jun 2026). | NEW |
| 1.15 | Reading inputs | Excel formulas and saved values read, cited to exact cells (Oct 7, 2026); charts/diagrams/tables inside images understood (Apr 29, 2026); tracked changes and comments in Word/PDF read (2025-26); password-protected files opened (Nov 2025). | NEW |
| 1.16 | Upload limits and types | Nov 9, 2026: GIF and DICOM support added; upload size limits raised for PST, audio, Excel (new numbers not shown). Audio gets automatic transcripts that can be edited and queried (Jul 15, 2026). PST indexing of emails and attachments (Jun 3, 2026). 500 MB per file (Feb 11, 2026). | MORE DETAIL |
| 1.17 | Translation | Translate uploaded files or pasted text from any thread via DeepL, returning formatted files (Oct 30, 2026). DeepL is default in the translate workflow and Word. | NEW |
| 1.18 | Localization | UI and answers in English (UK), German, Italian, Portuguese (BR/PT), Spanish (ES/MX). | NEW |
| 1.19 | Global search | Ctrl/Cmd+K searches threads, projects, workflows. Source: https://help.harvey.ai/articles/getting-started-with-harvey (via search summary). | NEW |
| 1.20 | Harvey Guide | Ask Harvey how to use Harvey; answers cite help-center articles (Nov 26, 2025; mobile Apr 8, 2026). | NEW |
| 1.21 | Save/export | Save Assistant documents to Vault (Apr 2025); "Export to Vault as destination" (Apr 22, 2026); export formatting controls for font, spacing, margins, alignment (Jun 2025). | NEW |
| 1.22 | Sharing | Threads, vaults, playbooks and workflows can be shared externally (Mar 4, 2026); share dialog redesigned May 13, 2026. | MORE DETAIL |
| 1.23 | Legal-research agent behaviour | Retrieves authority, follows citation relationships and treatment, self-checks against the prompt. US case law source: 2,100+ federal and state courts, 8M+ opinions; filters for publication status, date, court, cites and cited-by. Inline citations show the passage beside the claim. Planned (not live): runtime viability checks, brief cite-checking. | MORE DETAIL |
| 1.24 | History/audit | History and usage exports show source types and task modes (Oct 2024); Usage and Query History APIs v2 (Mar 25, 2026). | NEW |

Not found in any public source: a distinct "review/thinking mode" toggle name beyond Deep Analysis [U]. A voice-output (text to speech) feature [U].

---

## 2. Vault

Sources: https://www.harvey.ai/platform/vault; https://help.harvey.ai/release-notes; https://developers.harvey.ai/guides/review_tables; https://www.harvey.ai/blog/making-review-tables-faster-and-more-reliable; https://www.harvey.ai/blog/review-table-agent-actions

**Limits and files**
- 100,000 files or 100 GB per vault (raised Sep 22, 2025 from 10,000 files / 5 GB). [S] MORE DETAIL
- Recycle bin: deleted vaults recoverable for 30 days or purgeable earlier (Jul 22, 2026). NEW
- Folder upload and one-way sync of entire folders (Mar 19, 2026); multi-folder DMS sync, even across different sources (Nov 10, 2026). NEW
- Sync sources: iManage, SharePoint/OneDrive, Google Drive, NetDocuments, Box (direct upload), Ironclad (executed contracts), Ansarada data room (Nov 4, 2026), PacerPro federal docket (initial load, then daily sync of new filings). NEW
- Password-protected files accepted; PST, audio, redlines detected in Word and PDFs. NEW
- Exportable Vault file log with metadata for offline audit (Apr 15, 2026). NEW
- Per-client-matter retention (Apr 8, 2026); admin retention page with deletion-estimate preview (Oct 28, 2026); email alerts for retention deadlines, sharing, row assignment (Feb 25, 2026). NEW
- Vault -> knowledge base in one click (Feb 5, 2026); review tables can be built from knowledge bases or sandbox vaults. NEW
- Transfer vault ownership (Oct 2025). NEW
- "Advanced Vault Controls" (Jul 7, 2026): owner can stop view-only users from downloading or duplicating files and from seeing review-table prompts. NEW
- Agentic organization: reorganize files with plain-language instructions in a new thread (Oct 14, 2026); agentic Vault search lets a full vault be attached to a query without picking files (Aug 26, 2026). MORE DETAIL

**Review tables (rows = documents or file groups, columns = questions)**
- Column types listed in the help center: date, duration, currency, number, verbatim, classify, free response. Types are suggested by Harvey from the question; display formats adjustable (Jun 2025). Sort/format follow type. [3P search summary of https://help.harvey.ai/articles/vault; 7 types not verified on page]. NEW
- Column features: conditional columns that use other columns' answers as context (Apr 15, 2026); persistent table instructions applied to every new column (May 27, 2026); reference file attached as column context (Jul 1, 2026); manual input columns (May 6, 2026); per-column language; per-column model revision (agent); select which columns run in a review workflow.
- Cell features: reasoning plus sentence-level citations per cell; in-line edit of any cell (Jul 15, 2026); verify; comments (Apr 15, 2026); multi-color flags (Mar 4, 2026); cell lock that blocks edit/re-run/overwrite (Aug 12, 2026); single-cell refresh (Jun 10, 2026); multi-select cells to verify/lock/flag (Nov 10, 2026); verified cells preserved on re-run (Jan 6, 2026); user-edited value overrides AI value (API doc).
- Row features: assign rows and filter by reviewer/flag; file groups (e.g. email thread plus attachments; folder auto-converted to a group); starring; homepage of all tables with filters; per-column filtering/sorting; fullscreen document previewer.
- Creation: guided Assistant-led flow where columns are described in plain language (Sep 9, 2026); Assistant suggests a review table and pre-fills instructions and a file (Jul 2026); independent tables from non-vault files (Jan 14, 2026); creatable from view-only vaults; move tables in/out of vaults.
- Ask over a table in a thread; use a table as a knowledge source in Assistant; ask the agent to produce a memo, summary or chart from it.
- Agent actions (Aug 19/Sep 17, 2026): reclassify, revise a column's prompt/format/model then re-run, bulk edit hundreds of cells, add/remove rows by criteria, import columns from an iManage load file, CSV or web search, group related docs, flag and route to a reviewer. Same permissions and ethical walls as the user.
- Sync (Nov 4, 2026): connected table flags new documents in its vault/folder; one click adds rows and runs extraction; reviewed rows unchanged.
- Sharing: with users, groups or workspace; email on completion or share (Jul 15, 2026). Exports: email when ready, dedicated exports view, reliable at any size (Jul 29, 2026); optional export column of source snippets (Jul 2025). Admin Exports page in Command Center (Nov 10, 2026).
- Scale (technical post, Oct 22, 2026): tables of thousands of documents; teams query hundreds of columns; load speedups 1.2x-5.8x by size; up to 5.5x (Oct 1, 2026 note).
- Review table API limits [S]: 10 requests/min; up to 25 files per add-row request (more if the workspace has a raised file-group limit); grouped rows need file grouping enabled; async run with status polling. Endpoints: get_metadata, review_table, get_row, add_row, get_files. NEW
- Pre-built vault review workflows: ten at Nov 2024; admins can publish a table as a reusable workflow (May 2025).

---

## 3. Agents, Workflows, Agent Builder, scheduling

Sources: https://www.harvey.ai/platform/agents; release notes Oct 14, 2026 and earlier; https://www.harvey.ai/blog/rebuilding-playbook-review-as-a-multi-agent-system; https://www.harvey.ai/blog/building-harveys-mcp-policy-engine

- **Plan, preview, nudges** [S]: user previews the plan, adjusts scope, approves before work starts; nudges ask for judgement mid-run and then continue; every step logged, every claim cited. MORE DETAIL (agrees with 01)
- **Agents page and tab** (Oct 14, 2026): new Agents page, redesigned sidebar, updated Library of agents/recent work/Spaces/resources. NEW
- **Agent Builder** (renamed from Workflow Builder; "Words to Workflows" Jul 2025): describe a workflow in plain language and Harvey drafts it; "Magic Builder" conversational editing of block-based agents (May 13, 2026). Block types: user input, AI action, logic, output [3P search summary of help center]. Steps can be optional/skippable (Dec 2025). Can embed vaults, regional knowledge sources, review tables, web search, local + vault + DMS files. Agents can create/edit Word, PowerPoint, Excel, PDF. Batch document editing in one workflow (Apr 8, 2026). Auto-recommendations to improve a workflow (Jan 28, 2026). Inline details, file/source uploads, review tables as context (Oct 28, 2026). NEW
- **Governance**: sharing levels Run / View / Edit / Full (Mar 11, 2026). As of Oct 14, 2026 agents work as soon as they are saved; admin approval is needed only at sharing levels the firm picks (earlier model: builder requests publication approval). Admins can export all workspace agents with last-run date and embedded file count; email notices for approvals/sharing. NEW
- **Scheduling and mobile**: scheduled agents [S]; mobile Agents tab to find, run, schedule and star agents (Oct 7, 2026). Schedule granularity, retry, failure notices [U].
- **Agents in other surfaces**: Word add-in runs text-based custom agents (Sep 16, 2026); Outlook agents sort mail by matter, file attachments to the right Vault, draft replies, start first-pass review, build custom agents like a daily briefing; user approval before send/file/change (FORUM Chicago post). Available now. NEW
- **Playbook review** (multi-agent): inputs are a contract plus a playbook where each rule has standard position, fallbacks, unacceptable deviations, guidance, and whether absence is allowed; also party represented, whose paper, round, strictness, precedents. An orchestrator spawns up to dozens of rule agents; edits merged, conflicts reconciled; outputs per-rule classification, tracked-change redlines, memo; follow-up modes (change position, accept some and re-run others). Redline-only mode for negotiated drafts. Web app run produces an editable redline (Aug 5, 2026). Playbook builder in Assistant (multi-source creation, rule refinement); admin page for all playbooks; roles/filters. Reported benchmark: risk classification 59% to 77%, redline rubric 53% to 87%, average latency 2.6 to 3.8 min [S, vendor]. NEW
- **Orchestration / templates**: Space templates (Oct 28, 2026); tasks with phases/reviewers (see 01 section 2.7). MORE DETAIL
- **Harvey Graph/Harvey II**: Oct 28, 2026 release gives agents matter/project context and memory of work habits. NEW
- **Tenet** (Aug 20, 2026): research-preview post-trained open-weight model; no product access date [S]. NEW
- **Not found**: concurrency/quota limits for agents, run history retention [U].

---

## 4. Knowledge

Sources: https://www.harvey.ai/platform/knowledge; release notes; Djøf and Italian posts.

- Regular drops of new jurisdictional sources: counts per release range 17 to 220+ (e.g. 220+ on Nov 3, 2026; 130+ Oct 2; 50 Oct 5). Cumulative total is [U]; the page says "500+" while 01 recorded 1,000+ elsewhere. MORE DETAIL
- Named additions since 01: Octus (credit, covenants, restructuring, US court filings); US patent literature source (prior art, invalidity, competitive analysis); Tirant lo Blanch for Spain, Mexico, Chile, Argentina, Brazil, Colombia; Wolters Kluwer US, Australia, New Zealand; SCC Online (India); Lovdata (Norway); Otto Schmidt (German business, tax, accounting); FromCounsel UK restructuring; EDGAR agentic iterative search across all filing types; Canada, Germany, Austria, Singapore, Sweden, Australia legacy sources; Djøf Forlag Danish legislation and preparatory works (announced Nov 11, 2026, start of next year, license holders of Jurabibliotek only, no extra charge). NEW
- Admin toggles to enable/disable public knowledge sources (Feb 2, 2026). NEW
- Vault knowledge bases (precedents, templates, playbooks); daily SharePoint folder sync into knowledge bases (Aug 2025). MORE DETAIL
- Integrations: Ask LexisNexis with document upload alongside (Nov 2025). NEW
- Filters per source, 5 sources per query: see 1.7/1.8.

---

## 5. Add-ins, mobile, email, integrations

**Word** (sources: https://www.harvey.ai/platform/ecosystem; release notes) 
- Agentic Word (Feb 4, 2026): agent plans, reasons, reviews. Formatting support incl. footnotes and indentation (May 21, 2026). Alternate suggestions shown on cards (Aug 19, 2026). Apply suggestions from a thread opened from history. Threads continue between web and Word (Unified History, Jun 3 and Sep 16, 2026). Citations link to source and document. Auto mode, ask/edit modes, Vault projects, web search, save to Vault (2025). Writing Styles, Model Selector, extra Knowledge Sources, dictation. Organization context for in-house so redlines reflect internal priorities (Jul 1, 2026). Convert-to-template and Fill-template workflows; Redact workflow; table filling. MORE DETAIL
- Create Outlook drafts from Word, agents, web threads (Oct 14, 2026). NEW

**Outlook**
- Agentic Outlook (Aug 10, 2026): reasons across emails and attachments, drafts replies, generates documents. Extra sources (firm documents, jurisdictional research, web) Oct 28, 2026. Inbox organizing tools (Sep 16, 2026). Threads continue in web. Dictation. Agents described in section 3. MORE DETAIL

**Email Harvey** (Jun 10, 2026): send a question by email and get an in-thread reply. NEW (named as "Email" in 01 but no date or detail)

**Mobile** (iOS, Android launched Mar 4 / May 27, 2026)
- Voice, scanning/photo upload with image recognition, vault sharing (iOS), audio recording with speaker-labelled transcripts saved to Vault, transcript search/label/edit/playback (Nov 4, 2026), Library, model selector, deep analysis, writing styles, Improve prompt, connectors, Agents tab, Harvey Guide, multi-source queries (2). MORE DETAIL

**Microsoft / DMS / other**
- Harvey inside Microsoft 365 Copilot and Cowork: ask questions, analyze documents, pull Vault content (Jun 16, 2026). NEW
- Microsoft Teams: search channels, chats, shared files (Oct 28, 2026). NEW
- SharePoint, OneDrive, Google Drive: upload, sync, agentic search (Sep 23, 2026). iManage: import/export, search (Sep 2, 2026), "Harvey in iManage" extension (Oct 2025), document-level client matter with ethical walls, SPM wall enforcement, two-way integration in early access (FORUM post). NetDocuments: integration Jan 28, 2026, browser extension. Gmail search (Sep 23, 2026). Box, Aderant iTimekeep billing narratives (Jul 29, 2026), Everlaw, Ansarada, Ironclad, PacerPro. NEW or MORE DETAIL
- Ethical walls: Intapp Walls for AI (Jul 23, 2026), import of client/matter names (Nov 4, 2026). MORE DETAIL

**Connector Library / MCP** (https://www.harvey.ai/blog/harvey-connector-library; https://www.harvey.ai/blog/building-harveys-mcp-policy-engine)
- Agent suggests connectors for the task; answers cite sources; write-back begins with DMS. Custom MCP ("BYO") connectors with admin access control (Oct 21, 2026). Each partner server gets a security review before connection. A policy engine outside the model evaluates every tool call and can allow, deny or pause for user confirmation; denies if it cannot decide; workspace settings can only add restrictions. A "Tool Pinner" snapshots approved tool descriptions and flags changes; a sanitizer strips hidden characters from tool results. The engine sees tool identifiers and call history, not prompt content. MORE DETAIL
- Not stated: per-user vs workspace-wide enablement, rate limits, plan requirement [U].

---

## 6. Spaces, collaboration, memory, Command Center, admin

**Spaces** (https://www.harvey.ai/platform/spaces; release notes)
- Rebuilt Spaces (Oct 14, 2026): central home for a matter/project; tag a Space to a client matter; attach a Space and client matter to a new thread's query; Space templates (Oct 28, 2026).
- Roles/access: Space Admin role (Jun 3, 2026); per-party access levels View / Edit / Run for each organization in a Shared Space (Jul 29, 2026); View-as-Collaborator preview (Apr 7, 2026); guest accounts, now provisionable via SCIM using Okta or Entra ID groups (Oct 21, 2026); internal Spaces tab for admins without membership (Jul 1, 2026); external-collaboration admin view with activity log (May 13, 2026); Space activity feed (Jul 29, 2026); Space Analytics.
- Notifications Hub with deep links (Oct 14, 2026). NEW (mostly)

**Memory** (Sep 9, 2026 user-level memory): saves drafting style, negotiating posture, jurisdiction and applies in later sessions; see 01 for review/delete and role controls. MORE DETAIL (date)

**Command Center** (launched Aug 5, 2026): adoption analytics, peer benchmarking, natural-language data queries; audit logs viewable, filterable, searchable and exportable without API (Oct 15, 2026); Exports page for Workspace History, Analytics and Vault exports until expiry (Nov 10, 2026); redesigned analytics dashboard (Apr 15, 2026). MORE DETAIL

**Admin and identity**: SCIM sync of users, roles, groups (Apr 29, 2026) plus attributes such as job title and practice area (Sep 16, 2026); self-service roles and permissions; user groups public/private; admin feature controls for opt-in features; workspace notices/guidance; custom branding; email notification settings; client matter (CM#) enforcement and sync; retention configuration; accessibility work (screen readers, keyboard) with audit pending; new login page that routes by work email. MORE DETAIL

---

## 7. Newly announced apps relevant to platform (brief)

- Intake early access waitlist, email-first requests (FORUM Chicago); Fact Graph early access with design partners; Harvey Graph shared matter map. MORE DETAIL on 01.
- Horizon Scanning appears in release notes Oct 21, 2026. MORE DETAIL

## 8. Gaps to resolve with a logged-in account
- Exact column-type behaviour, Vault export formats, review table row/column hard caps.
- Agent schedule options, run quotas.
- Model Selector per-mode availability (Deep Analysis, voice).
- Which items are plan-restricted. Public pages never state plan tiers.

## URLs read
https://www.harvey.ai/platform/agents; /platform/vault; /platform/ecosystem; /platform/spaces; /platform/knowledge; /blog; /blog/forum-chicago-product-announcements; /blog/review-table-agent-actions; /blog/what-the-harvey-agent-changes-about-legal-research; /blog/building-harveys-mcp-policy-engine; /blog/harvey-connector-library; /blog/making-review-tables-faster-and-more-reliable; /blog/rebuilding-playbook-review-as-a-multi-agent-system; /blog/post-training-update-harvey-tenet; /blog/the-brief-october-2026; /blog/harvey-adds-danish-legislation-and-its-preparatory-works-through-partnership-with-djof-forlag; https://help.harvey.ai/release-notes and /page/2 through /page/13; https://developers.harvey.ai/guides/review_tables. Search-only (login-gated): help.harvey.ai/articles/vault, using-review-tables, getting-started-with-harvey.
