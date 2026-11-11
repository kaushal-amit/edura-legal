# Harvey - Launch and Feature Changelog (refresh, 2025 to 2026-11-11)

Research date: 2026-11-11. Scope: Harvey product launches and feature updates from Jan 2025 through Nov 10, 2026, with emphasis on everything after the last entry in `01-product-inventory.md` section 5 (Nov 9, 2026). Functional descriptions only. No Harvey branding or marketing copy is reproduced.

## 0. Method and caveats

- **Primary index:** the public Harvey release-notes index at https://help.harvey.ai/release-notes (pages 1 to 14, read in full). It gives date, title and category for about 420 entries from Apr 2024 to Nov 10, 2026. Section 4 lists the 2025 to 2026 entries.
- **Release-note detail pages are login-gated.** Fetching `help.harvey.ai/release-notes/<slug>` redirects to Auth0. Functional detail for those entries therefore comes from the index title and category, or from Harvey blog posts, the monthly "The Brief" roundups (which link to help pages and name features), and press. Where a feature has no blog or press source, its "What it does" cell says "title only; detail not read".
- **Access tiers** are rarely stated in release notes. "Not stated" means the source does not say. Do not read it as "all customers".
- **Dates** are the release-note date, or the blog/press date where noted. Harvey's own roundups are dated but do not date each item.
- **Vendor claims** (accuracy, time saved, pass rates) are not verified. They are marked as vendor-stated where they appear.
- **Press sources:** Artificial Lawyer (Harvey II, Intake), NonBillable (multi-model, May 2025), IT Brief and Lawyers Weekly (May 2026 agents), search-snippet coverage from other trade outlets (not read in full). Items found only on aggregator or tracker sites are in section 6 and are unverified.
- Not checked: TechCrunch, Bloomberg Law, LawSites, Legaltech News full articles (not retrieved in this pass). The Bloomberg Government "$8 billion" piece was returned in search but not read.

---

## 1. Major launches with functional detail

### 1.1 Post-inventory: Oct 14 to Nov 11, 2026

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Nov 11 | Danish legislation via Djøf Forlag | Adds Danish consolidated acts, implementing executive orders, amendments and preparatory works (legislative history). Answers cite sources. Usable in Assistant, Agents, Vault, Workflows and the Word add-in alongside the user's own documents. Example uses named by Harvey: check a provision against its legislative history; trace a statute to its implementing regulation. | Lawyers holding a Djøf Jurabibliotek licence. Harvey says the legislative content is free from the start of next year. | https://www.harvey.ai/blog/harvey-adds-danish-legislation-and-its-preparatory-works-through-partnership-with-djof-forlag |
| Nov 10 | Exports Page for Admins | Governance: a central admin page for exports. Detail login-gated. | Admins (per title/category) | https://help.harvey.ai/release-notes (index; detail login-gated) |
| Nov 10 | Multi-Folder DMS Sync | Vault: syncs more than one DMS folder into a Vault. Extends the one-way folder sync (Mar 19, 2026) and the Nov 9 review table sync. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Nov 10 | Multi-select Cells | Review tables: select several cells at once for bulk actions. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Nov 9 | Expanded File Types and Upload Limits | Document processing: new file types and changed upload size or count limits. Exact new limits are login-gated and not read. | Not stated | https://help.harvey.ai/release-notes (index) |
| Nov 5 (FORUM Chicago) | Harvey Graph (shared context across matters) | Maps relationships across a firm's matters or projects so agents share one picture of the work and can hand tasks to one another instead of rebuilding context at each step. Inputs, outputs, UI and limits not described. Earlier Oct 19 blog covers accuracy. | Not stated; no rollout date | https://www.harvey.ai/blog/forum-chicago-product-announcements |
| Nov 5 (FORUM Chicago) | Agents in Outlook | Available now via the Outlook add-in. Sorts incoming email by matter or deal and files attachments into the right Vault. Drafts replies; proposes resolutions to scheduling conflicts inside the thread. On a new draft, suggests and starts a first-pass review that pulls context from connected systems. Users can build their own Outlook agents, e.g., a daily triage agent that works overnight. Nothing is sent, filed or changed without user approval. | Via Outlook add-in; plan tiers not stated | https://www.harvey.ai/blog/forum-chicago-product-announcements |
| Nov 5 (FORUM Chicago) | iManage two-way integration | Context flows from iManage into Harvey; finished work flows back to iManage, which stays the system of record. Firms' iManage ethical-wall policies carry over and are enforced in Harvey. | Early access; no date | https://www.harvey.ai/blog/forum-chicago-product-announcements |
| Nov 5 (FORUM Chicago) | Intake: email-native in-house requests | In-house users send contract requests by email to Legal, with no form or portal. Intake pulls deal background and past contracts, asks clarifying questions in the same thread, and routes work to a Contract Review Agent and a lawyer under the team's rules. Lawyer receives a first-pass redline with each change traced to precedents and standards. Reviewed contract returns to the requester's thread; after signature it feeds contract insights. | Early access for in-house teams; waitlist on the Intake page | https://www.harvey.ai/blog/forum-chicago-product-announcements |
| Nov 5 (FORUM Chicago) | Contract Intelligence updates | Post says updates were shown with Intake, covering request through to signature. Not described. | Not stated | https://www.harvey.ai/blog/forum-chicago-product-announcements |
| Nov 5 | Fact Graph (disputes, litigation, investigations) | Single growing fact record; every fact links to its source. Builds chronologies, summaries and other work product from the record and passes it between teams and stages. Built with design partners now. Covered in inventory; this post adds the record-passing framing. | Early access, waitlist on Facts & Chronologies page (status described as both open and waitlist) | https://www.harvey.ai/blog/fact-graph-for-litigation-disputes-internal-investigations |
| Nov 4 | Ansarada integration | Integration with the Ansarada data-room platform. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Nov 4 | Sync Client Matter Names (Ethical Walls) | Syncs client matter names into the ethical-wall setup. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Nov 4 | Mobile Audio Transcription Enhancements (v2) | Mobile audio transcription update (follows Aug 12 version). Detail login-gated. | Mobile users | https://help.harvey.ai/release-notes (index) |
| Nov 4 | Jus Mundi agent-to-agent partnership | Jus AI arbitration agent brought into Assistant, Agents, Vault and Workflows (partnership announcement). | Not stated | https://www.harvey.ai/blog/harvey-and-jus-mundi-announce-an-agent-to-agent-partnership |
| Nov 3 | 220+ new legal research sources | Adds research sources to Knowledge. Source list not read. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 30 | Translate documents and text from any thread with DeepL | Translates a document or selected text from within any Assistant thread. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Harvey II (release note) | Release-note entry for the Harvey II platform generation (see 1.2). | See 1.2 | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Gemini 4 Argon model access | Adds Gemini 4 Argon to the model selector. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Space Templates | Reusable Space templates (phases, tasks, collaborators) for recurring matters; ties to Legal Work Orchestration templates (early access). | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Microsoft Teams integration | Teams integration (the Connector Library lists Teams). Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Document-level client matters and ethical walls | Ethical walls and client matter assignment applied at document level rather than only at Vault or Space level. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Retention policy configurations | Governance: configurable retention policies. Detail login-gated. | Admins (per category) | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Ethical Walls - iManage SPM | iManage Security Policy Manager walls enforced in Harvey. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Query a Space from a New Thread | Start a thread that queries a Space's content directly. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 28 | Review Table Starring; Patent Research knowledge source; Templates in Library; Tirant lo Blanch Argentina/Brazil/Colombia | Smaller items; titles only. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 26 | New login page | UI change. | All | https://help.harvey.ai/release-notes (index) |
| Oct 21 | BYO (custom MCP) | Admins can bring their own MCP server as a connector. Connector Library context in inventory. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 21 | SCIM guest provisioning | Provision guest accounts via SCIM. | Admins | https://help.harvey.ai/release-notes (index) |
| Oct 21 | Horizon Scanning (release note) | Horizon Scanning release note; product detail in inventory section 3.2. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 15 | Audit Logs in Command Center | Audit log view in Command Center. | Admins | https://help.harvey.ai/release-notes (index) |
| Oct 14 | Harvey II UI refresh; Simplified navigation; New Agents page; Updated Library; Notifications Hub; Updated Spaces; Vault page and thread sharing refresh | Harvey II interface cluster. Notifications hub is a central notifications surface. Agents page replaces the previous agent entry points. Detail login-gated except as in 1.2. | Harvey II users | https://help.harvey.ai/release-notes (index) |
| Oct 14 | New models: Opus 5.5, Sonnet 5.5, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna | Model access entries for the model selector. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 14 | Custom Agents and Agent Builder (v2); Simplified governance for custom agents and workflows; Agent updates: smarter nudges and routing; Custom agent nudges | Agent Builder v2 (see 1.3). Nudges prompt the user for a judgment call; routing picks agents for the task. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 14 | Create Outlook email drafts from Harvey threads, Word and agents | Creates an Outlook draft email from an Assistant thread, a Word document or an agent output. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 14 | Agentic Vault File Organization | Agent organises Vault files. Title only; detail login-gated. Related: Agentic Vault Search (Aug 26). | Harvey II | https://help.harvey.ai/release-notes (index) |
| Oct 7 | Harvey MCP Policy Engine (technical post) | Policy layer outside the model that governs how agents call partner MCP tools. Per-call permit, deny or pause for user approval; rules consider the sequence of prior calls; detects agent loops; tool pinning flags changes to a connector's catalog for security review; fail-closed if the engine cannot decide. Policies written in Rego. Sanitizer strips selected hidden characters from tool results. Known limits: prompt injection remains open; pinning creates alert volume. | Who gets it not stated (part of rebuilt Connector Library) | https://www.harvey.ai/blog/building-harveys-mcp-policy-engine |
| Oct 7 | Improved Excel Understanding | Reads each cell's formula and saved value, and cites the exact cells relied on. | Not stated | https://help.harvey.ai/release-notes/improved-excel-understanding (index: https://help.harvey.ai/release-notes/page/2) |
| Oct 7 | Agents on Mobile | Run, schedule and star custom agents from a new Agents tab in the mobile app, or add an agent to a thread. | Mobile app users | https://help.harvey.ai/roadmap/agents-on-mobile (via The Brief Oct 2026) |
| Oct 7 | Continue Word and Outlook threads in the web app | Threads started in the add-ins continue in the web app. | Not stated | https://help.harvey.ai/release-notes (index) |
| Oct 7 | Motion to Dismiss workflow with LexisNexis | Drafts a cited motion to dismiss from one complaint; user approves grounds and research plan before drafting. Covered in inventory section 2.9. | Requires Ask LexisNexis or Lexis+ with Protégé (inventory) | https://www.harvey.ai/blog/motion-to-dismiss-workflow-lexisnexis |
| Oct 2 | Accessibility improvements | Screen-reader and keyboard-navigation improvements. | All | https://help.harvey.ai/release-notes (index) |
| Oct 1 | Octus knowledge source | Adds Octus content for leveraged finance and restructuring: credit analysis, private company financials, covenant and restructuring data, US court filings. | Not stated | https://help.harvey.ai/release-notes/octus-knowledge-source (via The Brief Oct 2026) |
| Oct 1 | Faster loading for review tables | Performance change. Technical detail in https://www.harvey.ai/blog/making-review-tables-faster-and-more-reliable (Oct 22). | All | https://help.harvey.ai/release-notes (index) |

### 1.2 Harvey II and Memory (Aug to Oct 2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Aug 18 (press); Oct 14 and Oct 28 (release notes) | Harvey II | A new generation of the platform that combines three parts: memory of how a lawyer works; matter-based Spaces that hold documents, tasks, permissions and activity together; and agents that start with the matter's context and the user's preferences. Refreshed UI brings matters, tasks, agents and lawyers together. Per press, Harvey will use third-party frontier models as they are released. No specific model named in the article. | Not stated; no early-access dates in the article | https://www.artificiallawyer.com/2026/08/18/next-gen-harvey-ii-launches-with-memory-at-its-core ; https://help.harvey.ai/release-notes (index: Oct 14 entries) |
| Aug 26 (blog) | Harvey Memory, Personal | Standing instructions, saved and applied to later work. Stores preferences from setup questions and mid-task instructions: recipient-specific formats, two-option decision formats with risk levels, jurisdictional distinctions (e.g., UK vs EU GDPR), flags for matters needing local counsel. Saved by asking Harvey to remember, or when a prompt signals a preference; a confirmation card shows what was saved. Users review, edit, search or delete memories in Personal Settings, or turn Memory off. When a memory shapes an answer, Harvey cites it like a source. Applies in Web App, Outlook, Word add-in, playbook runs and agents. Admins choose whether Memory is on for all users or a subset. Individual memories are not used to train models. No storage or retention limits stated. | Early access now; general availability "expected in the next couple of weeks" (per Aug 26 post). Press said general access in Q3; the Nov 11 status is not confirmed in the sources read. | https://www.harvey.ai/blog/memory-is-here-harvey-personalized |
| Sep 9 | Personalize Harvey with User-Level Memory (release note) | Release-note entry for personal memory across Assistant, Word, Playbooks and Harvey II. | As above | https://help.harvey.ai/release-notes/personalize-harvey-with-user-level-memory (index) |
| Aug 26 (release notes) | Agentic Vault Search | Answers a question across a full Vault or Space by locating relevant files and citing specific pages. | Vault and Harvey II | https://help.harvey.ai/release-notes/agentic-vault-search |
| Sep 16, 2026 (roadmap) | Template Library | Generates documents, client decks and memos in a team's branded format; saves templates. Listed as roadmap in The Brief (Sep 2026); later release note "Templates in Library" (Oct 28). | Not stated | https://help.harvey.ai/roadmap/template-library (via The Brief Sep 2026) |

### 1.3 Agents: pre-built agents, Agent Builder and Outlook agents (2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Mar 9, 2026 | Agent Builder (evolved from Workflow Builder) | Lets a user create agents for a team, practice area or internal process, then share them. User states an objective; the agent works out steps rather than following a fixed sequence. Teams can embed templates that show the required output shape. Agents can search and review a wide document set, such as company policies. Outputs listed: review tables of core terms and risks; diligence risk summaries and post-closing checklists; first-draft memos; lease summaries; document edits with user confirmation. Human-in-the-loop checkpoints ask for predefined critical inputs. Scheduled background runs are a stated future capability. Existing Workflow Builder workflows still supported. | Shared agents; permission levels not stated | https://www.harvey.ai/en-US/blog/introducing-agent-builder |
| May 5, 2026 | 500+ pre-built "use case Agents" | Over 500 pre-built agents for common legal workflows, usable without building. Practice areas not listed in the post body. Vendor says agents are tested against evaluation benchmarks. | Early access on May 5; to be available to customers on an ongoing basis "over the coming months" | https://www.harvey.ai/en-US/blog/built-by-lawyers-tailored-by-you |
| May 5, 2026 | Agent Builder (early access, customer-facing) | Turns pre-built agents into custom agents based on firm knowledge and working methods. Vendor-stated: more than 25,000 custom agents created by legal teams on Harvey by launch. | Early access (Harvey customers) | https://www.harvey.ai/en-US/blog/built-by-lawyers-tailored-by-you |
| May 13, 2026 | Build with Harvey (Magic Builder) in Workflow Builder; Workspace Agents Export; Edit Word Files in Custom Agents | Magic Builder builds a workflow from a description; export of agents at workspace level; custom agents can edit Word files. | Not stated | https://help.harvey.ai/release-notes/page/6 (index) |
| Jun 17, 2026 | Create and Edit PowerPoint and Excel Files in Custom Workflow Agents | Custom workflows produce and edit .pptx and .xlsx. | Not stated | https://help.harvey.ai/release-notes/create-edit-powerpoint-excel-files-in-custom-workflow-agents |
| Feb 18 to Apr 1, 2026 | Deep Analysis in Custom Workflows (Feb 18); Review Tables in Custom Workflows (Mar 4); Workflow Email Notifications (Mar 4); Knowledge Sources in Words to Workflows (Apr 1); Review Tables in Words to Workflows (Apr 1) | Workflow capabilities added in early 2026 (titles only in the index). | Not stated | https://help.harvey.ai/release-notes/page/7 ; /page/8 |
| Jul 15, 2026 | Playbook Creation Agent (Playbook editor and testing in Assistant) | Builds and refines Playbooks through a conversation with an agent in Assistant. Earlier: Agentic Playbook Creation in Assistant (Apr 8, 2026). | Not stated | https://help.harvey.ai/roadmap/playbook-editor-and-testing-in-assistant (via The Brief Jul 2026) |
| Jul 15, 2026 | Thread Experience Update for Agents | Review and approve an agent's plan before it runs; run several tasks at once; notification when results are ready. | Not stated | https://help.harvey.ai/roadmap/thread-experience-update (via The Brief Jul 2026) |
| Aug 10, 2026 | Agentic Outlook | Outlook add-in agent features. Title only; detail login-gated. Nov 5 FORUM post describes the Outlook agent set that followed. | Not stated | https://help.harvey.ai/release-notes/page/3 (index) |
| Sep 2, 2026 (blog) | Playbook review rebuilt as multi-agent system | Replaces the fixed prompt pipeline with an orchestrator. A lead agent assigns each playbook rule to a subagent, which can run dozens in parallel; each drafts edits on its own branch of the document. A reconciliation step merges non-conflicting edits and escalates conflicts to the lead. Outputs: risk classification per rule; tracked-change redlines tagged with the rule that produced them; memo per rule. Results stream in as each subagent finishes. Users can ask follow-ups, switch positions, or ask for reconsideration after applying some suggestions. Vendor evals: risk classification 59% to 77%; redline rubric 53% to 87%; average latency 2.6 to 3.8 minutes. Background review of incoming contracts is described as a future possibility, not shipped. | Not stated; no GA date | https://www.harvey.ai/blog/rebuilding-playbook-review-as-a-multi-agent-system |
| Sep 16 | Run custom agents in Harvey for Word; Custom Agents in Word | Agents from the Agents tab or by @-mention, using the open document plus Vault documents as context. | Not stated | https://help.harvey.ai/release-notes/run-custom-agents-in-the-word-add-in ; https://www.harvey.ai/blog/run-custom-harvey-agents-in-microsoft-word |
| Oct 14 | Agent Builder v2 and Agent Nudges | Agent Builder v2 (release note). Custom agent nudges ask the user for judgment at set points; routing chooses agents. | Not stated | https://help.harvey.ai/release-notes/agent-builder-v2 ; https://help.harvey.ai/release-notes/custom-agent-nudges |

### 1.4 Review tables, Vault and Spaces (Feb to Nov 2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Feb 11, 2026 | Increased file upload size limits | Assistant and Vault per-file limit raised to 500 MB (inventory cites this). | All | https://help.harvey.ai/release-notes/increased-file-upload-limits |
| Feb 4 to Feb 5, 2026 | Convert Vaults to Knowledge Bases (Feb 5); Vault File Upload UX (Feb 4) | A Vault can be converted to a Knowledge Base. | Not stated | https://help.harvey.ai/release-notes/page/9 |
| Feb 16, 2026 | Automatically convert folders into groups in review tables | Folder structure becomes review-table groups. | Not stated | https://help.harvey.ai/release-notes/page/8 |
| Feb 18, 2026 | Use a review table as a knowledge source; Improve prompts over a review table | A review table can be queried as a Knowledge source; prompt improvement for ask-over-table. | Not stated | https://help.harvey.ai/release-notes/page/8 |
| Mar 4, 2026 | Multi-color flagging for review tables | Flag cells in several colours. | Not stated | https://help.harvey.ai/release-notes/multi-color |
| Mar 19, 2026 | Folder uploads and one-way sync | Upload a folder into a Vault; one-way sync from a source folder. Extended by Multi-Folder DMS Sync (Nov 10). | Not stated | https://help.harvey.ai/release-notes/folder-uploads |
| Mar 10, 2026 | Vault page redesign | UI redesign of the Vault page. | All | https://help.harvey.ai/release-notes/vault-page-redesign |
| Apr 8, 2026 | Client matter-level Vault retention | Retention set per client matter on a Vault. | Not stated | https://help.harvey.ai/release-notes/client-matter-level-vault-retention |
| Apr 15, 2026 | Conditional columns; Comments in review tables; Manual input columns (May 6); Table instructions (May 27); Attach file as column context (Jul 1); Add files to column from anywhere (Jul 13); Assistant auto-populates review table instructions and files (Jul 13) | Review-table column logic and context: conditional columns; comments on cells; manual input columns; instructions per table; reference file (e.g., template or regulatory standard) attached so every row is checked against it. | Not stated | https://help.harvey.ai/release-notes/page/7 ; /page/6 ; /page/5 ; /page/4 |
| Apr 15, 2026 | Exportable Vault file log | Export a log of uploads with file metadata. | Not stated | https://help.harvey.ai/release-notes/exportable-upload-log-with-file-metadata |
| Apr 22, 2026 | Export to Vault as destination | Save workflow or assistant output into a Vault as a destination. | Not stated | https://help.harvey.ai/release-notes/export-to-vault-as-destination |
| Jun 10, 2026 | Cell-level refresh in review tables | Re-run one cell rather than the whole table. | Not stated | https://help.harvey.ai/release-notes/cell-level-refresh-in-review-tables |
| Jul 7, 2026 | Advanced Vault Controls | View-only users cannot download, duplicate, or see review prompts in Vaults, Knowledge Bases and Review Tables. | Applies to view-only users | https://help.harvey.ai/release-notes/advanced-vault-controls |
| Jul 22, 2026 | Vault Recycle Bin | Deleted Vault items go to a recycle bin before permanent removal. | Not stated | https://help.harvey.ai/release-notes/vault-recycle-bin |
| Jul 29, 2026 | Improved review table exports | Export improvements. Detail login-gated. | Not stated | https://help.harvey.ai/release-notes/page/4 |
| Aug 12, 2026 | Cell lock in review tables | Lock a cell so re-runs do not overwrite it. | Not stated | https://help.harvey.ai/release-notes/cell-lock-in-review-tables |
| Aug 19, 2026 | Review Table Agent Actions: bulk edits, metadata import | Agent restructures review tables from a plain-language description; bulk cell edits; auto-grouping; importing document metadata. (Blog Sep 17, 2026 "Build and update review tables with the Harvey agent".) | Harvey II | https://help.harvey.ai/release-notes/review-table-agent-actions ; https://www.harvey.ai/blog/review-table-agent-actions |
| Sep 9, 2026 | New Review Table Creation Flow | Build a table from plain-language column descriptions instead of an empty grid. | Not stated | https://help.harvey.ai/roadmap/new-review-table-creation-flow |
| Sep 9, 2026 | Review Table Homepage | One page listing tables you built or that were shared with you; filter, sort, search. | Harvey II | https://help.harvey.ai/roadmap/review-table-homepage |
| Sep 23, 2026 | Review Table Refresh | Full-screen document previewer; condensed cell popover with key actions; per-column filter and sort. | Not stated | https://help.harvey.ai/release-notes/review-table-refresh |
| Oct 22, 2026 (tech post) | Faster and more reliable review tables | Performance and reliability changes. | All | https://www.harvey.ai/blog/making-review-tables-faster-and-more-reliable |
| Nov 4 | Review Tables Sync | Adds new documents from a connected folder or vault as rows and extracts answers; already-reviewed rows unchanged. Covered in inventory (Nov 9 blog). | Not stated | https://www.harvey.ai/blog/review-table-sync |
| Nov 10 | Multi-select Cells | Select several review-table cells at once. | Not stated | https://help.harvey.ai/release-notes (index) |
| Vault / Spaces (Mar 4, 2026) | Shared Spaces (release note) | Shared Spaces listed as a Mar 4, 2026 release (inventory says early access Feb 19, 2026). Matter spaces with client and outside-counsel sharing. | Firms and clients | https://help.harvey.ai/release-notes/shared-spaces |
| Mar 4, 2026 | External sharing | Share to external parties. | Not stated | https://help.harvey.ai/release-notes/external-sharing-release |
| Apr 7, 2026 | View as Collaborator | Preview what a collaborator sees. | Not stated | https://help.harvey.ai/release-notes/view-as-collaborator |
| Apr 15, 2026 | Guest Accounts | External collaborators without a full seat, scoped to chosen Spaces. | Not stated | https://help.harvey.ai/release-notes/guest-accounts |
| May 13, 2026 | External Collaboration Management; New Share Modal; Space Analytics | Admin management of external collaborators; redesigned share dialog; activity and membership analytics per Space. | Not stated | https://help.harvey.ai/release-notes/page/6 |
| Jun 3, 2026 | Space Admin | Space-level admin role. | Not stated | https://help.harvey.ai/release-notes/space-admin |
| Jul 1, 2026 | Internal Space Admin Management | Central admin tab for activity and membership of every internal Space. | Admins | https://help.harvey.ai/release-notes/internal-space-admin-management |
| Jul 29, 2026 | Spaces Activity Feed; Per Party Access Levels | Activity feed per Space; access levels set per party (firm, client, counsel). | Not stated | https://help.harvey.ai/release-notes/page/4 |
| Jul 23, 2026 | Ethical Walls - Intapp Walls for AI | Intapp walls enforced in Harvey AI features. | Not stated | https://help.harvey.ai/release-notes/ethical-walls-intapp-walls-for-ai |
| Sep 2, 2026 | Client Matter Enhancements | Assign a Playbook to a client matter; search matters by name or description; require lawyers to acknowledge a client's AI policy before working on the matter. | Harvey II | https://help.harvey.ai/release-notes/client-matter-enhancements |
| Sep 16, 2026 | User Attribute Sync via SCIM | Job title, practice area and location synced from Entra ID or Okta for Command Center reporting. | Admins | https://help.harvey.ai/release-notes/user-attribute-sync-via-scim |
| Jul 2026 | Organization Context for In-House Teams | In-house admins set org-wide context once; Word redlines reflect internal priorities and positions. | In-house admins | https://help.harvey.ai/release-notes/organization-context-for-in-house-teams |

### 1.5 Connectors, DMS, search and the add-ins (2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Sep 2, 2026 | iManage Search | Plain-language search across iManage content; answers cite source documents; works in web app and Word add-in. | Not stated | https://help.harvey.ai/release-notes/imanage-search |
| Sep 23, 2026 | Agentic Search for DMS: SharePoint and Google Drive | Agentic search (inventory covers it in Assistant and Word) now covers SharePoint and Google Drive as sources. Oct 2026 brief adds OneDrive. | Not stated | https://help.harvey.ai/release-notes/agentic-search-for-dms-sharepoint-and-google-drive |
| Sep 23, 2026 | Gmail Search | Searches Gmail messages, threads and labels from within a Harvey thread. | Not stated | https://help.harvey.ai/release-notes/gmail-search |
| Sep 30, 2026 | PacerPro integration: Vault sync | Syncs a litigation Vault to a federal court docket. Existing filings load when the Vault is created; new filings arrive in a daily sync. | Not stated | https://help.harvey.ai/release-notes/pacerpro-vault-sync |
| Sep 30, 2026 | Import Ironclad files into Harvey | Imports executed agreements from Ironclad into Vault or Assistant for Q&A, key-term extraction and review tables. Inventory marks it as possibly pending. | Not stated | https://help.harvey.ai/release-notes/ironclad-vault-file-uploads |
| Oct 21, 2026 | BYO MCP (custom MCP connectors) | Admins add custom MCP servers for internal systems. | Not stated | https://help.harvey.ai/release-notes/bring-your-own-mcp-byomcp |
| Oct 2026 | Connector Library now available | Connector library generally available (blog Oct 21); release note first dated Sep 30. | Admins control per-connector access | https://www.harvey.ai/blog/harvey-connector-library |
| Jun 16, 2026 | Harvey for Microsoft 365 Copilot and Cowork | Legal Q&A, document analysis and Vault search inside Microsoft 365 Copilot; multi-step workflows in Cowork. | Not stated | https://help.harvey.ai/release-notes/microsoft-copilotcowork-integration |
| Jul 15, 2026 | Dictate prompts in Word and Outlook add-ins | Voice dictation in both add-ins, same transcription as Assistant. | Not stated | https://help.harvey.ai/release-notes/dictate-prompts-in-word-outlook-add-ins |
| Jul 29, 2026 | Aderant integration | Integration with Aderant (inventory lists it as a product partner). | Not stated | https://help.harvey.ai/release-notes/aderant-integration |
| Jul 29, 2026 | Notepad (Assistant) | Notepad-style draft area in Assistant for outlines developed into documents (inventory mentions as Draft editor). | Not stated | https://help.harvey.ai/release-notes/notepad |
| Aug 26 to Sep 16, 2026 | Word add-in: Alternate suggestions (Aug 19); Apply suggestions from history (Sep 2); Continue threads (Sep 16); Unified history (Jun 3) | Alternate suggestions show Harvey's clause options side by side on the suggestion card. Apply from history reopens an earlier draft's thread and applies skipped suggestions. | Not stated | https://help.harvey.ai/release-notes/alternate-suggestions-in-the-harvey-for-word-add-in ; /apply-suggestions-from-history-in-the-harvey-for-word-add-in |
| Sep 16, 2026 | New tools in Outlook add-in to organize your inbox | Inbox organisation tools in Outlook. | Not stated | https://help.harvey.ai/release-notes/new-tools-in-the-harvey-for-outlook-add-in-to-organize-your-inbox |
| Oct 14, 2026 | Create Outlook drafts from Harvey threads, Word and agents | Outlook draft email created from Assistant threads, Word and agents. | Not stated | https://help.harvey.ai/release-notes (index) |

### 1.6 Assistant, Knowledge and models (2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Feb 4, 2026 | Agentic Word; New web search provider for Knowledge sources; Homepage refresh | Agentic editing in Word (Feb 4). New web-search provider for Knowledge (Feb 4). Assistant homepage refresh. | Not stated | https://help.harvey.ai/release-notes/page/9 |
| Mar 5, 2026 | GPT-5.4 model | Model selector entry. | Not stated | https://help.harvey.ai/release-notes/gpt-5-4-now-available-in-harvey |
| Mar 18 to Apr 8, 2026 | Improved Magic Prompt; Custom writing styles (Mar 18); Batch document editing (Apr 8); Edit Word files in Assistant (Mar 25); Create and edit PowerPoint and Excel files in Assistant (Apr 15); Create and edit PDF files in Assistant (May 6) | Assistant can edit and create Word, PDF, PPT and Excel outputs; batch editing across documents; writing styles applied to output. | Not stated | https://help.harvey.ai/release-notes/page/8 ; /page/7 ; /page/6 |
| Apr 15, 2026 | Shaped web search | Web search via a provider; detail login-gated. | Not stated | https://help.harvey.ai/release-notes/shaped-web-search |
| Apr 15, 2026 | Edit and in-document citations (Word) | Citations inserted into a Word document. | Not stated | https://help.harvey.ai/release-notes/in-document-citations |
| Apr 15, 2026 | Improved redline detection on PDFs | Detects redlines in PDFs. | Not stated | https://help.harvey.ai/release-notes/redline-detection-improvements |
| Apr 24, 2026 | Opus 4.7 and GPT-5.5 model access | Model entries. | Not stated | https://help.harvey.ai/release-notes/opus-4-7-and-gpt-5-5-now-available-in-harvey |
| May 6, 2026 | Deep analysis on mobile | Deep Analysis on the mobile app. | Mobile | https://help.harvey.ai/release-notes/deep-analysis-on-mobile |
| Jun 1, 2026 | Opus 4.8 model access | Model entry. | Not stated | https://help.harvey.ai/release-notes/opus-4-8-now-available-in-harvey |
| Jun 3, 2026 | Support for PST files | Upload PST email archives to Assistant and Vault. | Not stated | https://help.harvey.ai/release-notes/support-for-pst-files |
| Jun 10, 2026 | Email Harvey | Email a question to Harvey and receive a response in the inbox. | Not stated | https://help.harvey.ai/release-notes/email-ask-harvey-ai |
| Jun 30, 2026 | Claude Sonnet 5 model access | Model entry. | Not stated | https://help.harvey.ai/release-notes/claude-sonnet-5-now-available-in-harvey |
| Jul 13, 2026 | GPT-5.6 Sol model access | Model entry. | Not stated | https://help.harvey.ai/release-notes/gpt-5-6-sol-now-available-in-harvey |
| Jul 15, 2026 | Audio file transcription (Assistant and Vault) | Transcribes uploaded audio into an editable transcript with speaker labels. | Not stated | https://help.harvey.ai/roadmap/audio-file-support (via The Brief Jul 2026) |
| Jul 15, 2026 | Thread Experience Update | See 1.3. | Not stated | https://help.harvey.ai/roadmap/thread-experience-update |
| Jul 27, 2026 | Opus 5 model access | Model entry. | Not stated | https://help.harvey.ai/release-notes/opus-5-now-available-in-harvey |
| Aug 3, 2026 | Fable 5 model access | Model entry (name as given in release notes). | Not stated | https://help.harvey.ai/release-notes/fable-5-model-access |
| Aug 5, 2026 | Mistral model access; DeepL translation support | Model entry; translation support in Agents. | Not stated | https://help.harvey.ai/release-notes/mistral-model-access ; /deepl-translation-support |
| Aug 20, 2026 | Harvey Tenet research preview (blog) | Harvey's first post-trained open-weight model, a research preview built on an external base model, tuned for long-horizon legal work. Harvey reports nearly twice the completions of its base on Harvey's Legal Agent Benchmark holdout; state of the art on LAB Contracts. Reported gains on outside benchmarks (APEX Agents, Redline Bench). Harvey says results are early and a technical report is forthcoming. Not stated as a product feature yet; Harvey says capabilities will be incorporated "over time". | Research preview; access not stated | https://www.harvey.ai/blog/post-training-update-harvey-tenet |
| Aug 12, 2026 | Mobile audio transcriptions; Spanish localization; 40+ sources | Mobile audio transcription (v1; v2 Nov 4). Spanish interface and response language. | Mobile; users who set language | https://help.harvey.ai/release-notes/page/3 |
| Aug 12 to Aug 19, 2026 | Enhanced multi-source queries | One query can draw on up to five knowledge sources at once. | Not stated | https://help.harvey.ai/release-notes/enhanced-multi-source-queries |
| Sep 18, 2026 | Fable 5.1 and GPT-6 Astra model access | Model entries. Oct 2026 brief describes Fable 5.1 as aimed at document-heavy litigation and dispute work, and GPT-6 Astra as surfacing unsupported assumptions and turning gaps into drafting positions (vendor-described). | Not stated | https://help.harvey.ai/release-notes/fable-51-model-access ; /gpt-6-astra-model-access |
| Sep 21, 2026 | Custom Knowledge Source Filters | Save preferred knowledge-source filters, including web search, and set one as the default for each source. | Not stated | https://help.harvey.ai/release-notes/custom-knowledge-source-filters |
| Sep 30, 2026 | English, German, Italian and Portuguese localization | Responses in English (UK), German, Italian or Portuguese (Brazil or Portugal) per preferred language. | Users who set a preferred language | https://help.harvey.ai/release-notes/english-german-italian-portuguese-language-localization |
| Jul 9, 2026 | Language localization in the web app (French) | Interface and responses in French; more languages planned. | Users who set language | https://help.harvey.ai/release-notes/translated-app-ui |
| Oct 14, 2026 | Model access bundle | Opus 5.5, Sonnet 5.5, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna (see 1.1). | Not stated | https://help.harvey.ai/release-notes (index) |

### 1.7 Mobile (2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Mar 4, 2026 | Harvey Mobile for iOS and Android | Phone and tablet app: voice prompting, Magic Prompt, document scanning with the camera, audio transcription, Vault access. (Sep 2025 announcement per Top 5 post.) | iOS and Android | https://help.harvey.ai/release-notes/harvey-on-ios-and-android ; https://www.harvey.ai/blog/mobile-voice-announcement |
| May 27, 2026 | Harvey Mobile for Android | Android app release (index). | Android | https://help.harvey.ai/release-notes/harvey-mobile-for-android |
| Apr 15, 2026 | Library on iOS; Model selector on mobile | Library and model selection on mobile. | Mobile | https://help.harvey.ai/release-notes/library-on-mobile ; /model-selector-on-mobile |
| Jun 17, 2026 | Take and upload photos on iOS | Photograph handwritten notes, exhibits or diagrams and upload for analysis. | iOS | https://help.harvey.ai/release-notes/take-and-upload-photos-on-ios |
| Jul 8, 2026 | Vault sharing on iOS | Share a Vault from the iOS app. | iOS | https://help.harvey.ai/release-notes/vault-native-sharing-on-ios |
| Sep 23, 2026 | Live prompt dictation on mobile | Dictates prompts of any length with real-time transcription. | Mobile | https://help.harvey.ai/release-notes/live-dictation-on-mobile |
| Sep 30, 2026 | Connectors on mobile | Query connected sources from the phone; answers cited. | Mobile | https://help.harvey.ai/release-notes/connectors-on-ios |
| Oct 7, 2026 | Agents on mobile | See 1.1. | Mobile | https://help.harvey.ai/release-notes/agents-on-mobile |

### 1.8 Governance, admin and security (2025 to 2026)

| Date | Feature | What it does (functional) | Access | Source |
|---|---|---|---|---|
| Mar 25, 2026 | Usage and Query History APIs v2 | API access to usage and query history. | Admins / API users | https://help.harvey.ai/release-notes/usage-and-query-history-apis-v2 |
| Apr 15, 2026 | Admin analytics dashboard improvements | Dashboard updates. | Admins | https://help.harvey.ai/release-notes/admin-analytics-dashboard-improvements |
| Apr 29, 2026 | SCIM | User provisioning via SCIM (the inventory notes SCIM only from Command Center). | Admins | https://help.harvey.ai/release-notes/scim |
| Aug 5, 2026 | Command Center (release note) | Governance-category release note for Command Center; detail login-gated. Inventory section 2.5 describes the module. | Admins | https://help.harvey.ai/release-notes/command-center |
| Aug 17, 2026 | New certifications and badges in Harvey Academy | Training badges. | All | https://help.harvey.ai/release-notes/new-certifications-and-badges-in-harvey-academy |
| Jun 17, 2026 | Harvey Academy certification: AI analysis for legal workflows | Training certification on prompt design for large-scale document analysis and verifying results. | All | https://help.harvey.ai/release-notes/harvey-academy-certification-ai-analysis-for-legal-workflows |
| Oct 31, 2025 | Admin feature controls | Admins control which features are on. | Admins | https://help.harvey.ai/release-notes/admin-feature-controls |

---

## 2. Model and platform timeline (2025 to 2026)

- May 14, 2025 (press, NonBillable): Harvey moved to multi-model. Anthropic and Google models added beside OpenAI; task routing to the best model per legal task; user model selector; public BigLaw Bench leaderboard. Press dates the post May 14, 2025.
- Jun 30, 2025 (release note): Multi-Model Support.
- Aug 7, 2025: GPT-5 model availability. Sep 30, 2025: Claude Sonnet 4.5. Nov 13, 2025: GPT-5.1. Dec 11, 2025: GPT-5.2.
- Feb 17, 2026: Opus 4.6 and Sonnet 4.6. Mar 5, 2026: GPT-5.4. Apr 24, 2026: Opus 4.7 and GPT-5.5. Jun 1, 2026: Opus 4.8. Jun 30, 2026: Sonnet 5. Jul 13, 2026: GPT-5.6 Sol. Jul 27, 2026: Opus 5. Aug 3, 2026: Fable 5. Aug 5, 2026: Mistral. Sep 18, 2026: Fable 5.1 and GPT-6 Astra. Oct 14, 2026: Opus 5.5, Sonnet 5.5, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna. Oct 28, 2026: Gemini 4 Argon.
- Aug 20, 2026: Harvey Tenet research preview (section 1.6).
- Harvey LAB (Legal Agent Benchmark): named in the Sep 9, 2026 funding post; roughly 1,200 tasks per tracker (unverified).
- Oct 29, 2026: LAB extended to US case law (blog post "Extending Legal Agent Bench to U.S. Case Law").

---

## 3. Partnership and customer announcements (not product features)

Listed for completeness. These add content or distribution, not new functional capability, unless a row in section 1 says otherwise.

- Nov 11, 2026: Djøf Forlag (Danish legislation; functional content listed in 1.1).
- Nov 9, 2026: Wolters Kluwer Australia CCH iKnowConnect expanded partnership.
- Nov 9, 2026: Addleshaw Goddard firmwide collaboration.
- Nov 6, 2026: Commercial Bank of Dubai selects Harvey for in-house legal.
- Nov 4, 2026: Lopezmarqués adopts Harvey.
- Nov 3, 2026: Cozen O'Connor across practice groups; Spencer West firmwide.
- Oct 29, 2026: "Aida Joins Harvey" (announcement; details not read).
- Oct 27, 2026: Latham & Watkins fund-formation collaboration.
- Oct 21, 2026: CVS Health across corporate affairs.
- Sep 3, 2026: Everlaw partnership.
- Jul 23, 2026: Microsoft collaboration expanded.

---

## 4. Full dated release-note index (Jan 2025 to Nov 10, 2026)

Source for every line: https://help.harvey.ai/release-notes (pages 1 to 14). Category in parentheses where the index shows one. Functional detail for items not covered in sections 1 to 3 is "title only; detail login-gated".

### 2026-11
- Nov 10 Exports Page for Admins (Governance)
- Nov 10 Multi-Folder DMS Sync (Vault)
- Nov 10 Multi-select Cells (Review Tables)
- Nov 9 Expanded File Types and Upload Limits (Document Processing)
- Nov 9 Review Table Sync (Vault; inventory section 2.2)
- Nov 4 Ansarada Integration (Integrations)
- Nov 4 Sync Client Matter Names (Ethical Walls) (Integrations)
- Nov 4 Review Tables Sync (Review Tables)
- Nov 4 Mobile Audio Transcription Enhancements (Mobile)
- Nov 3 220+ New Legal Research Sources (Knowledge)

### 2026-10
- Oct 30 Translate Documents and Text from Any Thread with DeepL (Assistant)
- Oct 28 Tirant lo Blanch Knowledge Sources for Argentina, Brazil and Colombia (Knowledge)
- Oct 28 Gemini 4 Argon Model Access (Model Updates)
- Oct 28 Space Templates (Collaboration & Sharing)
- Oct 28 Harvey II (Harvey II)
- Oct 28 Review Table Starring (Review Tables)
- Oct 28 Query a Space from a New Thread (Collaboration & Sharing)
- Oct 28 Agent Builder Enhancements (Agents)
- Oct 28 Document-Level Client Matters & Ethical Walls (Integrations)
- Oct 28 Microsoft Teams Integration (Integrations)
- Oct 28 Additional Sources in Harvey for Outlook (Outlook add-in)
- Oct 28 Retention Policy Configurations (Governance)
- Oct 28 Ethical Walls - iManage SPM (Integrations)
- Oct 28 Templates in Library (Library)
- Oct 28 Patent Research Knowledge Source (Knowledge)
- Oct 26 New Login Page (User Experience)
- Oct 21 Horizon Scanning (Knowledge)
- Oct 21 17 New Legal Research Sources (Knowledge)
- Oct 21 BYO (Custom MCP) (Integrations)
- Oct 21 SCIM Guest Provisioning (Governance)
- Oct 15 20+ New Legal Research Sources (Knowledge)
- Oct 15 Audit Logs in Command Center (Governance)
- Oct 14 Notifications Hub (Collaboration & Sharing; Harvey II)
- Oct 14 Simplified Navigation, New Agents Page, and Updated Library (Agents; Harvey II)
- Oct 14 Create Outlook email drafts from Harvey threads, Word, and agents (Assistant; Outlook; Word)
- Oct 14 Harvey II UI Refresh (Harvey II; Review Tables; UX)
- Oct 14 New Models: Opus 5.5, Sonnet 5.5, GPT-6.1 Sol, GPT-6 Sol, GPT-6 Luna (Model Updates)
- Oct 14 Custom Agents and Agent Builder (Agents; Harvey II)
- Oct 14 Simplified Governance for Custom Agents and Workflows (Agents; Harvey II)
- Oct 14 Agents Updates: Smarter Nudges and Routing (Agents; Harvey II)
- Oct 14 Custom Agent Nudges (Agents; Harvey II)
- Oct 14 Tagging a Space to Client Matter (Integrations; Harvey II)
- Oct 14 Agentic Vault File Organization (Vault; Assistant; Harvey II)
- Oct 14 Updated Spaces (Collaboration & Sharing; Harvey II)
- Oct 14 Vault Page and Thread Sharing Refresh (Harvey II; Vault)
- Oct 7 Motion to Dismiss Workflow with LexisNexis (Integrations)
- Oct 7 Improved Excel Understanding (Document Processing)
- Oct 7 Continue Word and Outlook Threads in the Web App (Word; Outlook)
- Oct 7 Agents on Mobile (Mobile)
- Oct 5 50 New Legal Research Sources (Knowledge)
- Oct 2 Accessibility Improvements (UX)
- Oct 2 130+ New Legal Research Sources (Knowledge)
- Oct 1 Octus Knowledge Source (Knowledge)
- Oct 1 Faster Loading for Review Tables (Review Tables)

### 2026-09
- Sep 30 Connectors on Mobile (Mobile)
- Sep 30 English, German, Italian & Portuguese Language Localization (UX)
- Sep 30 PacerPro Integration: Vault Sync (Vault; Integrations)
- Sep 30 Harvey Connector Library (Integrations)
- Sep 30 Import Ironclad Files into Harvey (Integrations)
- Sep 23 Agentic Search for DMS: SharePoint and Google Drive (Integrations)
- Sep 23 Live Prompt Dictation on Mobile (Mobile)
- Sep 23 Gmail Search (Integrations)
- Sep 23 Review Table Refresh (Review Tables)
- Sep 21 Custom Knowledge Source Filters (Knowledge)
- Sep 18 Fable 5.1 Model Access (Model Updates)
- Sep 18 GPT-6 Astra Model Access (Model Updates)
- Sep 16 Run Custom Agents in the Harvey for Word Add-In (Word)
- Sep 16 Continue Threads in the Harvey for Word Add-In
- Sep 16 User Attribute Sync via SCIM (Governance)
- Sep 16 New Tools in the Harvey for Outlook Add-In to Organize Your Inbox (Outlook)
- Sep 16 Chile Tirant lo Blanch Knowledge Source (Knowledge)
- Sep 9 Personalize Harvey with User-Level Memory (Assistant; Word; Harvey II; Playbooks)
- Sep 9 New Review Table Creation Flow (Review Tables)
- Sep 9 Review Table Homepage (Harvey II; Review Tables)
- Sep 2 130+ New Legal Research Sources (Knowledge)
- Sep 2 Client Matter Enhancements (Integrations; Harvey II)
- Sep 2 iManage Search (Assistant; Integrations)
- Sep 2 Apply Suggestions From History in Word (Word)

### 2026-08
- Aug 26 Agentic Vault Search (Vault; Harvey II)
- Aug 19 Review Table Agent Actions: Bulk Edits, Metadata Import, & More (Harvey II; Review Tables)
- Aug 19 Alternate Suggestions in the Harvey for Word Add-in (Word)
- Aug 19 20+ New Legal Research Sources (Knowledge)
- Aug 19 Enhanced Multi-Source Queries (Knowledge)
- Aug 17 New Certifications and Badges in Harvey Academy (UX)
- Aug 12 Mobile Audio Transcriptions (Mobile)
- Aug 12 Redline-Only Playbook Reviews (Playbooks)
- Aug 12 Spanish Language Localization (UX)
- Aug 12 40+ New Legal Research Sources (Knowledge)
- Aug 12 Cell Lock in Review Tables (Review Tables)
- Aug 10 Agentic Outlook (Outlook)
- Aug 5 Mexico Tirant lo Blanch Knowledge Source (Knowledge)
- Aug 5 DeepL Translation Support (Agents)
- Aug 5 Mistral Model Access (Model Updates)
- Aug 5 Command Center (Governance)
- Aug 5 Multi-Source Query on Mobile (Mobile)
- Aug 5 Run Playbook Reviews in Harvey's Web App (Playbooks)
- Aug 3 Fable 5 Model Access (Model Updates)

### 2026-07
- Jul 31 40 New Legal Research Sources (Knowledge)
- Jul 29 Restructuring & Insolvency with FromCounsel (Knowledge)
- Jul 29 Spain Tirant lo Blanch Knowledge Source (Knowledge)
- Jul 29 Improved Review Table Exports
- Jul 29 Aderant Integration (Integrations)
- Jul 29 Otto Schmidt Knowledge Source (Knowledge)
- Jul 29 Notepad (Assistant)
- Jul 29 Spaces Activity Feed (Collaboration & Sharing)
- Jul 29 Per Party Access Levels (Collaboration & Sharing)
- Jul 27 Opus 5 Now Available in Harvey (Model Updates)
- Jul 24 20+ New Legal Research Sources (Knowledge)
- Jul 23 Ethical Walls - Intapp Walls for AI (Integrations)
- Jul 23 Wolters Kluwer US Content for Legal Research (Knowledge)
- Jul 22 Vault Recycle Bin (Vault)
- Jul 21 40+ New Legal Research Sources (Knowledge)
- Jul 15 Playbook Builder Updates (Playbooks)
- Jul 15 Audio File Transcription (Assistant; Document Processing)
- Jul 15 Thread Experience Update (Assistant)
- Jul 15 Review Table Email Notifications (Vault; Review Tables)
- Jul 15 Edit Any Review Table Cell In-Line (Review Tables)
- Jul 15 Dictate Prompts in the Word & Outlook Add-Ins (Outlook; Word)
- Jul 13 GPT-5.6 Sol (Model Updates)
- Jul 13 Add Files to Review Table Columns from Anywhere (Review Tables)
- Jul 13 Assistant Auto-Populates Review Table Instructions and Files (Review Tables)

### 2026-07 (continued) and 2026-06
- Jul 10 45+ New Legal Research Sources (Knowledge)
- Jul 9 Language Localization in the Web App (UX)
- Jul 8 Vault Sharing on iOS (Mobile)
- Jul 7 Advanced Vault Controls (Vault)
- Jul 1 Attach a File as Column Context (Review Tables)
- Jul 1 Organization Context for In-House Teams (Word)
- Jul 1 Internal Space Admin Management (Collaboration & Sharing)
- Jul 1 Taxonomy Updates in Library (Library)
- Jul 1 50+ New Legal Research Sources (Knowledge)
- Jul 1 Library on Android (Mobile)
- Jul 1 Improve Prompts (Magic Prompt) on Android (Mobile)
- Jun 30 Claude Sonnet 5 Now Available in Harvey (Model Updates)
- Jun 24 Workspace Admin Management for Playbooks (Playbooks)
- Jun 24 80+ New Legal Research Sources (Knowledge)
- Jun 17 Harvey Academy Certification: AI Analysis for Legal Workflows (UX)
- Jun 17 Create and Edit PowerPoint and Excel Files in Custom Workflow Agents (Agents)
- Jun 17 Model Selector on Android (Mobile)
- Jun 17 Take and Upload Photos on iOS (Mobile)
- Jun 17 Deep Analysis on Android (Mobile)
- Jun 16 Harvey for Microsoft 365 Copilot (Integrations)
- Jun 15 70+ New Legal Research Sources (Knowledge)
- Jun 10 Cell-Level Refresh in Review Tables (Review Tables)
- Jun 10 Email Harvey (Assistant)
- Jun 3 Space Admin (Collaboration & Sharing)
- Jun 3 US Case Law Knowledge Source (Knowledge)
- Jun 3 Support for PST Files (Assistant; Document Processing; Vault)
- Jun 3 Bulk Upload Prompts in Library (Library)
- Jun 3 Harvey for Word: Unified History (Word)
- Jun 1 Opus 4.8 Now Available in Harvey (Model Updates)

### 2026-05
- May 28 Playbook Review Updates (Not listed)
- May 28 Playbook Editor Interface Updates (Not listed)
- May 28 160+ New Legal Research Sources (Knowledge)
- May 27 Harvey Mobile for Android (Mobile)
- May 27 Improved Redlining Quality and Context (Word)
- May 27 Table Instructions for Review Tables (Review Tables)
- May 21 Writing Styles and Model Selector in Harvey for Word (Word)
- May 21 SCC Online Integration (Knowledge; Integrations)
- May 21 Improved Formatting Support with Agentic Word (Word)
- May 20 Improve Prompts with Harvey (Magic Prompt) on iOS (Mobile)
- May 14 Harvey Law Schools: Preparing for Legal Work Course (UX)
- May 13 External Collaboration Management (Collaboration & Sharing)
- May 13 New Share Modal (Collaboration & Sharing; Review Tables)
- May 13 Space Analytics (Collaboration & Sharing)
- May 13 Build with Harvey (Magic Builder) in Workflow Builder (Agents)
- May 13 Workspace Agents Export (Agents)
- May 13 Edit Word Files in Custom Agents (Agents)
- May 6 Add Manual Input Columns to Review Tables (Review Tables)
- May 6 Create and Edit PDF Files in Assistant (Assistant)
- May 6 Custom Writing Styles on Mobile (Mobile)
- May 6 Deep Analysis on Mobile (Mobile)

### 2026-04
- Apr 29 70+ New Legal Research Sources (Knowledge)
- Apr 29 Playbooks Revamp: Agentic Review (Playbooks)
- Apr 29 Library: All Tab (Assistant)
- Apr 29 Lovdata Knowledge Source (Knowledge)
- Apr 29 SCIM (Governance)
- Apr 29 Enhanced Image Understanding (Document Processing)
- Apr 24 Opus 4.7 and GPT-5.5 Now Available in Harvey (Model Updates)
- Apr 22 Export to Vault as Destination (Vault)
- Apr 20 Additional Knowledge Sources in Harvey for Word (Word)
- Apr 15 Extract File Context for Column Generation (Review Tables)
- Apr 15 Edit & In-Document Citations (Word)
- Apr 15 Comments in Review Tables (Review Tables)
- Apr 15 Library on iOS (Mobile)
- Apr 15 Model Selector on Mobile (Mobile)
- Apr 15 Conditional Columns in Review Tables (Review Tables)
- Apr 15 Create and Edit PowerPoint and Excel Files (Assistant)
- Apr 15 Shaped Web Search (Knowledge)
- Apr 15 Exportable Vault File Log (Vault)
- Apr 15 Wolters Kluwer Australia Knowledge Source (Knowledge)
- Apr 15 Wolters Kluwer New Zealand Knowledge Source (Knowledge)
- Apr 15 Improved Redline Detection on PDFs (Document Processing)
- Apr 15 Guest Accounts (Collaboration & Sharing)
- Apr 15 Admin Analytics Dashboard Improvements (Governance)
- Apr 8 Support for Harvey Guide on Mobile (Mobile)
- Apr 8 Client Matter-Level Vault Retention (Vault)
- Apr 8 Batch Document Editing (Assistant)
- Apr 8 Agentic Playbook Creation in Assistant (Playbooks)
- Apr 7 View As Collaborator (Collaboration & Sharing)
- Apr 2 45+ New Legal Research Sources (Knowledge)
- Apr 1 Australia and India Knowledge Source Consolidation (Knowledge)
- Apr 1 Review Tables in Words to Workflows (Agents; Review Tables)
- Apr 1 Knowledge Sources in Words to Workflows (Agents)
- Apr 1 Improved Spreadsheet Rendering (Document Processing)
- Apr 1 Review Table Cell Improvements (Review Tables)

### 2026-03
- Mar 25 Edit Word Files in Assistant (Assistant)
- Mar 25 Usage and Query History APIs v2 (Governance)
- Mar 25 Changes to Knowledge Sources Configuration (Knowledge)
- Mar 25 Changes to EUR-Lex Knowledge Source (Knowledge)
- Mar 25 21 New Legal Research Sources (Knowledge)
- Mar 24 New in Harvey Academy (UX)
- Mar 19 Folder Uploads and One-Way Sync (Vault)
- Mar 18 Improved Magic Prompt (Assistant)
- Mar 18 Custom Writing Styles (Assistant)
- Mar 18 20+ New Legal Research Sources (Knowledge)
- Mar 18 Box Integration (Integrations)
- Mar 11 Simplified Sharing in Agent Builder (Agents)
- Mar 11 Library Refresh (Assistant; Library)
- Mar 10 Vault Page Redesign (Vault)
- Mar 9 Ask Over Review Improvements (Review Tables)
- Mar 5 GPT-5.4 Now Available in Harvey (Model Updates)
- Mar 5 35+ New Legal Research Sources (Knowledge)
- Mar 4 Multi-Color Flagging for Review Tables (Review Tables)
- Mar 4 Direct Integration with FromCounsel (Knowledge)
- Mar 4 Workflow Email Notifications (Agents)
- Mar 4 Review Tables in Custom Workflows (Agents; Review Tables)
- Mar 4 Harvey Mobile (Mobile)
- Mar 4 Shared Spaces (Collaboration & Sharing)
- Mar 4 External Sharing (Collaboration & Sharing)

### 2026-02
- Feb 25 Vault Email Notifications (Vault; Review Tables)
- Feb 20 Suggestions in Assistant Threads (Agents)
- Feb 18 Upload Password Protected Files in Vault (Vault)
- Feb 18 Improve Prompts Over a Review Table (Review Tables)
- Feb 18 60 New Legal Research Sources (Knowledge)
- Feb 18 Use a Review Table as a Knowledge Source (Review Tables)
- Feb 18 Deep Analysis in Custom Workflows (Agents)
- Feb 17 Opus 4.6 and Sonnet 4.6 Now Available in Harvey (Model Updates)
- Feb 16 Automatically Convert Folders into Groups in Review Tables (Review Tables)
- Feb 16 55+ New Legal Research Sources (Knowledge)
- Feb 11 Create Review Tables From View-Only Vaults (Vault; Review Tables)
- Feb 11 Increased File Upload Size Limits (Assistant; Vault)
- Feb 5 Convert Vaults to Knowledge Bases (Vault)
- Feb 4 30+ New Legal Research Sources
- Feb 4 Homepage Refresh (Assistant; Knowledge)
- Feb 4 Agentic Word (Word)
- Feb 4 New Provider for Web Search and Knowledge Sources (Knowledge)
- Feb 4 Vault File Upload UX Improvements (Vault)
- Feb 2 Knowledge Source Admin Toggles (Knowledge)

### 2026-01
- Jan 28 Improve Workflows Automatically (Agents)
- Jan 28 Moving and Sharing Review Tables (Vault; Review Tables)
- Jan 28 Support for New File Types (Assistant; Vault)
- Jan 28 NetDocuments Integration (Integrations)
- Jan 27 Harvey Academy (UX)
- Jan 23 Expanded Harvey Library Prompts (Library)
- Jan 21 150+ New Legal Research Sources (Knowledge)
- Jan 21 Improvements to Harvey for Word UI (Word)
- Jan 15 Create Review Tables From Knowledge Bases or Sandbox Vaults (Vault; Review Tables)
- Jan 14 Independent Review Tables (Assistant; Review Tables)
- Jan 14 48 New Legal Research Sources (Knowledge)
- Jan 14 Review Table Nudge from Assistant (Assistant; Review Tables)
- Jan 14 EDGAR Knowledge Source Enhancements (Knowledge)
- Jan 7 Workflow Builder Table Redesign (Agents)
- Jan 7 File Groups in Review Tables (Review Tables)
- Jan 6 Preserve Verified Cells on Re-Runs (Review Tables)

### 2025-12
- Dec 22 New German Knowledge Source (Knowledge)
- Dec 22 50+ New Legal Research Sources (Knowledge)
- Dec 19 Understanding Tables Inside Documents (Agents)
- Dec 18 UI Refresh (UX)
- Dec 18 Auto Mode in Word (Word)
- Dec 17 Gyldendal Rettsdata Integration (Knowledge)
- Dec 15 Unified Vault and Assistant Query Creation (Assistant; Vault; Review Tables)
- Dec 11 GPT-5.2 Now Available in Harvey (Model Updates)
- Dec 10 Sort and Organize Files in Vault (Vault; Review Tables)
- Dec 6 Language Selection for Review Columns (Review Tables)
- Dec 4 Use @ to Mention Sources in Assistant (Assistant)
- Dec 3 Embed Vaults and Regional Knowledge Sources in Workflow Builder (Agents)
- Dec 2 Optional Steps in Custom Workflows (Agents)

### 2025-11
- Nov 26 Harvey Guide in Assistant (Assistant)
- Nov 26 Upload Documents Alongside Ask LexisNexis (Integrations; Knowledge)
- Nov 25 Upload Password Protected Files (Assistant)
- Nov 25 Improved Output Localization (Assistant)
- Nov 24 Vault Naming Updates (Vault)
- Nov 13 GPT-5.1 Now Available in Harvey (Model Updates)
- Nov 5 Query Across Multiple Knowledge Sources (Assistant)
- Nov 5 Improved Sources Experience (Assistant)
- Nov 5 Agentic Search (Assistant)
- Nov 5 Deep Analysis with Any Source (Knowledge)
- Nov 5 User Groups (Governance)
- Nov 3 Flexible Query Organization (Vault)

### 2025-10
- Oct 31 Admin Feature Controls (Governance)
- Oct 28 Comments in Word Documents Now Supported (Assistant)
- Oct 21 Web in Custom Workflows (Agents)
- Oct 21 Local and Vault Files in Workflows (Agents)
- Oct 17 Convert to a Template Workflow in Word (Word)
- Oct 16 Transfer Ownership of Vaults (Vault)
- Oct 15 Harvey in iManage Extension (Knowledge)
- Oct 15 Localized Knowledge Sources: Canada, Germany, Austria (Knowledge)
- Oct 15 Web Search Pop Up Warning (Knowledge)
- Oct 14 Knowledge Source UI Improvements (Knowledge)
- Oct 10 Fill a Template Workflow in Word (Word)
- Oct 10 Ask LexisNexis (Knowledge)
- Oct 9 Managing Embedded Files in Custom Workflows (Agents)
- Oct 6 Harvey for Outlook (GA) (Outlook)
- Oct 6 GPT-5 Now Live for Assistant Q&A (Model Updates)
- Oct 3 Redact Workflow in Harvey for Word (Word)

### 2025-09
- Sep 30 Claude Sonnet 4.5 Now Available in Harvey (Model Updates)
- Sep 26 Harvey for Word Enhancements (Word)
- Sep 25 Updated Workflow Builder Permissions (Agents)
- Sep 22 Increased Vault Limits (Vault)
- Sep 19 Harvey for Word Enhancements (Word)
- Sep 12 iManage Integration (Knowledge)
- Sep 12 Fill and Edit Tables in Word (Word)
- Sep 12 Upload Emails with Attachments (Knowledge)
- Sep 11 Faster Uploads & Processing in Vault (Vault)
- Sep 11 Voice to Prompt (Assistant)
- Sep 5 Deprecation of "Analyze a Redlined Document" Workflow (Agents)

### 2025-08
- Aug 29 Upload Images for Analysis (Knowledge)
- Aug 29 Deep Analysis at Harvey (Assistant)
- Aug 28 Workflow Builder Enhancements (Agents)
- Aug 28 Automated SharePoint Folder Sync (Knowledge)
- Aug 28 Custom Export Formats for Word (Governance)
- Aug 25 Edit Full Documents with the Word Add-in (Word)
- Aug 21 Ask Questions Directly in Review Tables (Assistant; Review Tables)
- Aug 15 A New Assistant Experience (Assistant)
- Aug 7 Model Availability: GPT-5 (Model Updates)
- Aug 6 New Playbook Roles, Filters, and Admin Controls (Playbooks)
- Aug 1 Assistant & Vault in the Word Add-In (Word)

### 2025-07
- Jul 31 Australia Data Processing (Knowledge)
- Jul 26 Create a Playbook Workflow (Agents)
- Jul 25 Export Review Table Citations (Review Tables)
- Jul 24 Words to Workflows (Agents)
- Jul 11 Assign, Flag, and Filter in Vault Review Tables (Review Tables)
- Jul 3 Draft Editor in Assistant Workflows (Agents)

### 2025-06
- Jun 30 Multi-Model Support (Model Updates)
- Jun 27 Improved Document Extraction with Upgraded OCR (Knowledge)
- Jun 24 Introducing Workflow Builder (Agents)
- Jun 20 Improved Exports for Assistant and Draft Workflows (Assistant)
- Jun 19 Document Upload Nudge (Assistant)
- Jun 14 Custom Branding and New Sidebar (UX)
- Jun 14 SharePoint Multi-Tenant Support (Knowledge)
- Jun 14 CM# Integrity Enhancements (UX)
- Jun 12 Display Formats in Vault Review Tables (Review Tables)
- Jun 12 Cell Editing and Verification (Review Tables)
- Jun 11 Filters on the Workflows Page (UX)
- Jun 6 Formatting in Assistant Composer (Assistant)
- Jun 4 Select Columns for Review Workflows (Vault)

### 2025-05
- May 29 Custom Vault Review Workflows (Vault; Review Tables)
- May 29 Knowledge Source: Australia (Knowledge)
- May 22 Assistant Workflow Enhancements (Agents)
- May 22 Introducing Magic Prompt in Assistant (Assistant)
- May 21 Vault UI Updates: Smarter Cards and Sidebar Controls (Vault)
- May 15 Playbooks in Microsoft Word Add-In (Word)
- May 15 Override Review Workflow Columns in Vault (Review Tables)
- May 15 Admin-Managed User Profiles (Governance)
- May 15 Redlines Recognition in Vault (Vault)
- May 8 Web Search in Assistant (Assistant)
- May 8 Improved Client Matter # Selection (UX)
- May 1 Global Search in Sidebar (UX)

### 2025-04
- Apr 17 Custom Workspace Guidance and Notices (Governance)
- Apr 17 Localized Vault Review Outputs (Review Tables)
- Apr 17 Assist Mode UI and Interaction Enhancements (Assistant)
- Apr 10 Easier Vault Uploads and New "Save to Vault" Option in Assistant (Vault)
- Apr 3 Model Availability: GPT-4.1 (Model Updates)
- Apr 2 Knowledge Source: EUR-Lex (EU Law) (Knowledge)
- Apr 1 Knowledge Source: EDGAR (U.S. Securities Filings) (Knowledge)

### 2025-03
- Mar 31 Knowledge Source: Singapore (Knowledge)
- Mar 27 Assistant Workflows (Agents)
- Mar 26 Introducing Vault Knowledge Bases (Vault)
- Mar 13 Self-Service Permissions (Governance)
- Mar 6 Assistant Now Supports Redlines in Uploaded Documents (Assistant)
- Mar 1 Vault Usability and Speed Improvements (Vault; Review Tables)
- Mar 1 Vault Enhancements: Unlimited Projects and Columns (Vault; Review Tables)

### 2025-02
- Feb 6 Assistant and Vault Sharing (Collaboration & Sharing)
- Feb 5 Vault Workflows Now on Workflows Page (Agents)

### 2025-01
- Jan 31 Harvey Library Content Refresh (Library)
- Jan 30 Google Drive Integration (Knowledge)
- Jan 30 NetDocuments Browser Extension Compatibility (Knowledge)
- Jan 17 Assistant UI Update (Assistant)
- Jan 9 SharePoint Integration (Knowledge)
- Jan 9 User Profiles: Personalized Filtering and Output Preferences (Governance)
- Jan 5 Knowledge Source: Sweden (Knowledge)

Note on the index: the summariser deduplicated repeated entries. A few dates in the index are out of order (for example Feb 25 listed after Feb 11 entries), which is why a few lines appear in unusual positions above. Dates are as shown on the index.

---

## 5. Not in earlier inventory (new functional capabilities)

Only capabilities that the inventory (`01-product-inventory.md`) does not describe, or describes differently.

1. **Harvey II** as a named platform generation (Aug 18, 2026; UI refresh Oct 14). Combines personal memory, matter Spaces and agents; refreshed navigation; Notifications Hub; New Agents page; Updated Library.
2. **Memory, personal, in detail** (Aug 26, 2026): standing instructions; memory citations in answers; confirmation card; admin on/off by user subset; memories applied to Outlook, Word, playbooks and agents. Three-phase plan: matter/space memory and organisation memory not released.
3. **Agent Builder and pre-built agents** (Mar 9 and May 5, 2026): 500+ pre-built use-case agents; objective-based agent creation; human checkpoints; templates; reuse and sharing; early access at launch. The inventory describes Agent Builder only as self-serve with an 18,000 custom-workflow claim.
4. **Agent nudges and routing** (Oct 14): agents ask for judgment at set points; routing picks agents.
5. **Multi-agent playbook review** (Sep 2, 2026): orchestrator plus parallel per-rule subagents; per-rule memo; streaming results; vendor eval figures.
6. **Playbook creation agent** (Apr 8 and Jul 15, 2026): playbooks built and tested by conversation in Assistant; redline-only playbook reviews (Aug 12); playbook review run in the web app (Aug 5).
7. **Outlook agents** (Aug 10 and Nov 5, 2026): inbox sort by matter, attachment filing to Vault, first-pass review triggered on new drafts, user-built overnight triage agent, drafts from threads (Oct 14).
8. **Intake by email** (Nov 5, 2026, early access): contract requests raised by email, clarifying questions in-thread, routing to a Contract Review Agent and a lawyer, redline returned in-thread.
9. **iManage two-way sync** (Nov 5, 2026, early access): finished work written back to iManage; walls carried over.
10. **MCP Policy Engine** (Oct 7, 2026): per-call permit, deny or approval; trajectory rules; agent-loop detection; tool pinning; fail-closed (technical post). Inventory mentions only the Connector Library's review process.
11. **Agentic search over SharePoint, Google Drive, OneDrive and Gmail** (Sep 23 to Oct 2026); iManage Search (Sep 2).
12. **PacerPro Vault sync** (Sep 30, 2026): litigation Vault synced to a federal docket with daily new-filing sync.
13. **Ansarada, Aderant, Box, NetDocuments, Ironclad, Microsoft Teams, SCC Online, Lovdata, Wolters Kluwer Australia and New Zealand, Octus, Patent research, Gyldendal, Djøf (Danish)** as connectors or knowledge sources (dates in section 4). The inventory lists several of these as partners but does not date them.
14. **Review table features** beyond what the inventory covers: conditional columns; comments; manual input columns; table instructions; file as column context; multi-select cells (Nov 10); cell lock; cell-level refresh; starring; email notifications; new creation flow from plain-language column descriptions; review-table homepage; table as knowledge source.
15. **Vault controls**: Advanced Vault Controls (view-only users blocked from download, duplicate and seeing review prompts); Vault recycle bin (Jul 22); folder uploads and one-way sync (Mar 19); multi-folder DMS sync (Nov 10); exports page for admins (Nov 10); client matter-level Vault retention (Apr 8); convert Vaults to Knowledge Bases (Feb 5).
16. **Spaces governance**: per-party access levels; Spaces activity feed; space analytics; external collaboration management; space admin; document-level client matters and ethical walls (Oct 28); client matter enhancements requiring acknowledgment of a client AI policy (Sep 2).
17. **Word add-in**: alternate suggestions shown side by side; apply suggestions from history; unified history; continue threads; organisation context for in-house admins; in-document citations; run custom agents in Word; dictation; auto mode; writing styles.
18. **Assistant**: Notepad; batch document editing; create and edit PDF, PPT and Excel; email Harvey; voice to prompt; PST support; audio transcription with speaker labels; DeepL translation of documents and text; @ mention of sources; custom knowledge-source filters with defaults (Sep 21).
19. **Mobile**: Harvey Mobile (Android, May 27, 2026); live dictation; connectors on mobile; photos to analysis on iOS; Vault sharing on iOS; agents on mobile (Oct 7); deep analysis on mobile and Android.
20. **Localization**: Spanish (Aug 12), French (Jul 9), English-UK, German, Italian and Portuguese responses (Sep 30). The inventory says languages are not stated.
21. **Models**: Opus 4.6 through Opus 5.5; Sonnet 4.5 through 5.5; GPT-5 through GPT-6 Luna; Fable 5 and 5.1; Mistral; Gemini 4 Argon; Harvey Tenet research preview (open-weight, Aug 20). Inventory has no model list.
22. **Danish legislation via Djøf Forlag** (Nov 11, 2026): new jurisdiction content; licence-gated; free from next year per Harvey.
23. **Harvey Graph as shared cross-matter context for agent handoffs** (Nov 5 framing): inventory describes Harvey Graph only as an accuracy and case-law graph.
24. **Harvey for Outlook add-in** GA (Oct 6, 2025) and additional sources (Oct 28, 2026): inventory mentions the add-in without dates.
25. **Academy and certification**: Harvey Academy (Jan 27, 2026); law-school course (May 14, 2026); certifications and badges (Aug 17, 2026).

---

## 6. Discrepancies, unverified items, and open questions

- **Shared Spaces timing:** inventory says early access Feb 19, 2026. Release notes list "Shared Spaces" on Mar 4, 2026. Harvey's top-5 2025 post lists Shared Spaces as Dec 2025 ("earlier this month"). Three different dates; the Dec 2025 post is the earliest.
- **Connector Library timing:** inventory dates GA Oct 21, 2026. The release-note index has "Harvey Connector Library" on Sep 30, 2026; the Oct 21 blog says "now available".
- **Memory GA:** the Aug 26 post says general availability "in the next couple of weeks"; press (Aug 18) said Q3 general access. No GA confirmation found as of Nov 11, 2026. Treat as early access until checked in-app.
- **Harvey II availability:** no tier or early-access date found in the Artificial Lawyer article or the Oct release notes.
- **Intake status:** the Oct 28 blog says Intake is a launch with a waitlist; the Nov 5 FORUM post says "now in early access". Consistent with early access.
- **Fact Graph status:** Nov 5 post says early access and also a waitlist. Status unclear.
- **Shared-space memory and organisation memory:** not released (Aug 26 post).
- **Login-gated detail pages:** about 80 release-note entries from Jul 2026 to Nov 10, 2026 have titles only in this research. Re-run with an authenticated help-center session to fill functional detail.
- **Unverified tracker items (not in the tables above):** a tracker reports Harvey acquired Guardrails AI; Grupo Financiero Inbursa adopted Harvey; a Sep 24, 2026 Globe and Mail item reports a $50M pension-fund investment; one tracker lists the Sep 2026 round at $15.6B. None confirmed on Harvey's own pages. Not used.
- **Model names:** release notes name models such as "Fable 5", "Fable 5.1", "GPT-6 Astra", "GPT-6 Luna" and "Gemini 4 Argon". They are reproduced as Harvey names them. Their provider and availability are not confirmed beyond the release-note entries.
- **Vendor metrics:** playbook review evals (59% to 77%; 53% to 87%), Tenet benchmark claims, and the 25,000 custom-agents figure are vendor-stated and not independently checked.
- **Press not read:** TechCrunch, Bloomberg Law and LawSites full articles for 2026 product news were not retrieved in this pass.

---

## URLs read (this pass)

Index and roundups:
- https://www.harvey.ai/blog (index, page 1)
- https://www.harvey.ai/newsroom
- https://help.harvey.ai/release-notes and https://help.harvey.ai/release-notes/page/2 through /page/14
- https://www.harvey.ai/blog/the-brief-october-2026 ; https://www.harvey.ai/blog/the-brief-september-2026 ; https://www.harvey.ai/blog/the-brief-july-2026

Blog and technical posts:
- https://www.harvey.ai/blog/forum-chicago-product-announcements
- https://www.harvey.ai/blog/memory-is-here-harvey-personalized
- https://www.harvey.ai/blog/rebuilding-playbook-review-as-a-multi-agent-system
- https://www.harvey.ai/blog/building-harveys-mcp-policy-engine
- https://www.harvey.ai/blog/post-training-update-harvey-tenet
- https://www.harvey.ai/blog/top-5-product-releases-of-2025
- https://www.harvey.ai/blog/harvey-adds-danish-legislation-and-its-preparatory-works-through-partnership-with-djof-forlag
- https://www.harvey.ai/en-US/blog/built-by-lawyers-tailored-by-you
- https://www.harvey.ai/en-US/blog/introducing-agent-builder
- https://www.harvey.ai/blog/and https://www.harvey.ai/blog/harvey-and-jus-mundi-announce-an-agent-to-agent-partnership (search snippet; the Jus Mundi item was not fetched directly)

Press (fetched or read in search results):
- https://www.artificiallawyer.com/2026/08/18/next-gen-harvey-ii-launches-with-memory-at-its-core
- https://www.nonbillable.co.uk/news/harvey-google-anthropic-major-legal-ai-shift (dated May 14, 2025 in article)
- https://itbrief.co.uk/story/harvey-launches-500-legal-ai-agents-builder-tool (search snippet)
- https://artificiallawyer.com/2026/10/14/harvey-launches-intake-for-inhouse-teams (search snippet)
