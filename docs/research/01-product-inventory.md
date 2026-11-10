# Harvey (harvey.ai) - Product Feature Inventory

Research date: 2026-11-11. Compiled from public harvey.ai pages, help center search snippets, and the Harvey blog/newsroom. All product claims are the vendor's own unless marked otherwise.

**Labels used:** [S] = stated on the cited page. [I] = inferred by the researcher. [U] = unclear or not stated. [3P] = third-party source, unverified.

**Note on structure:** The request named "Assistant" and "Workflows" as products. On the current site, Assistant and Workflows do not appear in the main navigation. Harvey's current nav is Platform (Agents, Vault, Knowledge, Spaces, Command Center, Memory, Legal Work Orchestration), Apps (Contract Intelligence, Horizon Scanning, Intake, Facts & Chronologies), and Connect (Connector Library, Ecosystem). Assistant and Workflows are described mainly in the help center and blog. The help center requires login, so help-center content here comes from search snippets only.

---

## 1. Company and positioning

- Source: https://www.harvey.ai/ ; https://www.harvey.ai/platform
- [S] AI platform for legal and professional services. One collaborative workspace where lawyers and agents share context.
- [S] Scale claims: 3,500+ legal organizations, 200,000+ lawyers, 85+ countries, 80%+ of AmLaw 100 firms, 1,100+ EMEA customers across 50+ EMEA countries (EMEA figure from https://www.harvey.ai/blog/harvey-expands-italian-coverage-across-legislation-case-law-and-commentary).
- [S] Usage claims: 850,000+ queries per day; 50M+ files processed per day; 700k+ daily agent tasks; 92% average monthly usage (self-reported).
- [S] Time-saved claim: typical user saves 25+ hours per month; power users 35-50+ hours (https://www.harvey.ai/solutions/in-house).
- [S] Funding: $550M at $15.5B valuation, announced Sep 9, 2026 (https://www.harvey.ai/blog/harvey-raises-dollar550m-at-a-dollar155b-valuation-to-help-legal-teams-own-their-intelligence).
- [S] Regional app instances: US (app.harvey.ai), EU (eu.app.harvey.ai), AU (au.app.harvey.ai).
- [S] Other claims in that funding post: first post-trained open-weight model, and "Harvey LAB" (Legal Agent Benchmark). Neither is described in detail.

---

## 2. Platform modules

### 2.1 Agents (Harvey Agent, Agent Builder, Scheduled Agents)

- Source: https://www.harvey.ai/platform/agents ; blog posts listed in section 5.
- Purpose [S]: describe a legal task in plain language. Harvey plans it, does the work, and returns a cited, review-ready output. Lawyers keep control of the plan and final review.
- Capabilities [S]:
  - Plan preview: the user previews the plan, adjusts scope, and approves before work starts.
  - Parallel execution: multiple agents split a large task and run concurrently. The user can hand off one task or ten.
  - Scheduled Agents: recurring reports, updates, and reviews on a chosen schedule.
  - Agent Builder: build custom agents from the firm's own knowledge, playbooks, and preferences. Custom agents can be @-mentioned in queries or run from the Agents tab.
  - "Nudges": prompts asking for the user's judgment when needed.
  - Step-level audit logging. Every claim carries a citation and every step is logged.
- Inputs [S]: documents, images, video, audio; connected systems and internal knowledge.
- Outputs [S]: reports, presentations, interactive pages, or other formats the task needs. Every claim is cited.
- Routing [U]: the page says Harvey "coordinates multiple agents" but does not describe the routing logic. The Harvey Graph blog post (section 5) describes a main Harvey Agent that plans and orchestrates, with custom agents for specialized tasks [S].
- Example use cases [S]: regulatory briefings, deposition preparation, deal point analysis, contract drafting from precedent, case strategy development.
- Limits [U]: no file-size, file-count, or context limits stated on the page.
- Agent Builder access [3P/help snippet]: the Harvey Agent Builder, formerly "Workflow Builder," is self-serve for Innovation and Knowledge teams but enabled by request through the customer success team. Harvey reports 18,000+ custom workflows built since June 2025 (search snippet citing Harvey's blog and release notes; not verified on the live pages).

### 2.2 Vault

- Source: https://www.harvey.ai/platform/vault ; help center snippet on Vault limits.
- Purpose [S]: organize large document sets in one secure place and extract insights with a query.
- Storage and limits [S/help snippet]: up to 100,000 files per vault and 100 GB per vault (help center, current article). Up to 10,000 files per thread (help center). Older help pages cite a 50-file-per-thread limit and 1 million Excel cells, so limits have changed over time [U].
- Upload limit [help snippet]: Assistant and Vault per-file cap raised from 100 MB to 500 MB (release note dated Feb 11, 2026). Vault total size limits unchanged.
- Content [S]: files, email correspondence, saved queries, and content synced from DMS.
- Capabilities [S]:
  - Review tables: extract and compare data points across many documents in a grid. Each answer is cited to its source.
  - Review table sync (https://www.harvey.ai/blog/review-table-sync, Nov 9, 2026): the table flags when new documents arrive in a connected vault or folder. "Sync" adds them as rows and extracts answers. Already-reviewed rows stay unchanged. Sources named: data rooms (Ansarada as an example) and iManage. Limits [U].
  - Deep analysis reports across a vault's content, described as "well-cited" [S].
  - Querying and synthesis over review tables: summarize, compare, isolate findings.
  - Agentic search and organization (https://www.harvey.ai/blog/agentic-vault-search-and-organization, Sep 8, 2026): the user delegates file search and organization to an agent.
  - Agent actions on review tables: the agent can create and maintain them (https://www.harvey.ai/blog/review-table-agent-actions, Sep 17, 2026).
- Integrations [S]: DMS sync with iManage, SharePoint, Google Drive. Used across Assistant, Workflows, the mobile app, and the Word and Outlook add-ins.
- Permissions [S]: access control for who can view or edit vaults and knowledge bases. Sharing with internal and external users.
- Encryption, certifications, and retention for Vault: not described on the page. See section 9 for platform-wide claims.
- Use cases [S]: transactional due diligence (for example, change-of-control provisions), litigation prep, knowledge management, precedent extraction, discovery organization, collaborative review.
- Performance claims [S, vendor]: 96% key-term extraction accuracy and 95% review-time reduction for a batch of trading agreements at Bridgewater. A Fischer executive reports more than 80% review-time cut in an M&A deal.
- UI elements [S]: review table with columns; "Request a Demo" CTAs; no detailed UI description beyond screenshots.

### 2.3 Knowledge

- Source: https://www.harvey.ai/platform/knowledge ; https://www.harvey.ai/platform/ecosystem ; help and blog snippets.
- Purpose [S]: legal, regulatory, and tax research grounded in licensed data partners, public sources, and firm knowledge.
- Named knowledge sources [S]:
  - Licensed legal databases: LexisNexis (Ask LexisNexis, with Shepard's Citations), Gyldendal Rettsdata, FromCounsel, SCC Online, Wolters Kluwer, Otto Schmidt, Lefebvre, Tirant lo Blanch. The partner list also includes Wolters Kluwer Australia's CCH iKnowConnect (Nov 9, 2026 newsroom item).
  - Filings: EDGAR (SEC filings and public company disclosures).
  - EU law: EUR-Lex (EU regulations, CJEU decisions).
  - Web: real-time web sources.
  - "500+" or "1,000+" legal sources worldwide (the two pages give different counts) [U].
  - Customer knowledge bases: Vault Knowledge Bases for proprietary precedents, templates, and playbooks.
- Italian coverage (Oct 30, 2026; https://www.harvey.ai/blog/harvey-expands-italian-coverage-across-legislation-case-law-and-commentary) [S]:
  - Legislation: Gazzetta Ufficiale acts from 1946, with prior versions of amended provisions shown. Regional law from 1986, selected EU law from 1960.
  - Case law: Court of Cassation (all civil and criminal divisions, complete from 2017, back to 1980, with official summaries). Constitutional Court from 1956. TAR, Council of State, CJEU, and ECtHR decisions. A growing set of first-instance, appeal, and tax court decisions.
  - Commentary: Il Foro Italiano archive from 1981; four annotated codes; journals; JusDi daily.
  - Administrative guidance: Revenue Agency circulars and rulings from 1974; INPS, INAIL, and Labour Inspectorate circulars; Data Protection Authority materials from 1998.
  - Included at no extra cost in Assistant, Vault, Workflows, the Word add-in, and Agents.
- US case law [S, Harvey Graph]: a knowledge graph mapping US case law across federal and appellate courts and all 50 states, with citation relationships and subsequent treatment (https://www.harvey.ai/blog/improving-agent-accuracy-with-harvey-graph).
- Tax: named in the platform description as a research area. Specific tax sources [U], except the Italian Revenue Agency material above.
- Languages [U]: not stated on the page. Partner names suggest Norwegian/Danish, German, French, Spanish, Italian, Japanese, and Australian content [I].
- Jurisdictions [S, partial]: US, EU, UK (Magic Circle and London offices), Australia (DTA, OAIC, ACMA, legislation.gov.au in the Horizon Scanning sample), Italy, Japan (Mori Hamada, Anderson Mori customers), Mexico (Creel Garcia, América Móvil customers), Norway/Denmark (Gyldendal Rettsdata partner). Coverage by jurisdiction is not published as a list.
- Limits [U]: no coverage-gap or accuracy caveats on the page.

### 2.4 Spaces (shared workspaces, ethical walls)

- Source: https://www.harvey.ai/platform/spaces ; https://www.harvey.ai/platform/shared-spaces (linked from body copy) ; blog snippet dated Feb 19, 2026.
- Status [S]: early access in Feb 2026, with general availability expected in March (year not stated in the snippet, so it is probably 2026) [I].
- Purpose [S]: governed shared workspaces for law firms, clients, outside counsel, and in-house business teams.
- Permissions [S]: set at the resource level, not just the Space level. "Nothing reaches a collaborator without explicit admin approval from both sides."
- Guest accounts [S]: external collaborators access selected Spaces with scoped permissions and no full Harvey platform access.
- Ethical walls [S]: Intapp integration enforces walls automatically. The Oct 29, 2026 iManage post says walls carry over from iManage. The security page says Harvey syncs and enforces the firm's existing wall policies and does not create or edit them.
- Audit [S]: access grants, resource shares, queries, and approvals are logged in real time. Admins see activity across all Spaces, users, and shared resources.
- Space Analytics [S]: who is active and what they are running.
- Shared features [S]: Shared Vaults and Artifacts; Shared Workflows (NDA review, regulatory assessments, diligence queries); Playbooks (reusable methodology packaged as consistent outputs).
- Example uses [S]: matter workspace; institutional knowledge base; M&A due diligence with a live review table; NDA review at scale; LPA and side-letter library; regulatory filing workspace.
- Roadmap [S, unscheduled]: advanced collaboration analytics, intelligent notifications, richer per-workflow customization.

### 2.5 Command Center

- Source: https://www.harvey.ai/platform/command-center
- Purpose [S]: adoption analytics and benchmarking for Innovation and Legal Ops teams.
- Capabilities [S]:
  - Adoption tracked by feature and by user, including power-user identification.
  - Adoption broken down by practice group, role, region, and other attributes.
  - Peer benchmarking against similar organizations.
  - Natural-language questions over the organization's data. Past queries can be reviewed. Answers can become reports, presentations, dashboards, or interactive pages.
  - Recommendations for Harvey capabilities to enable.
  - Access management: grant or change user and role access.
  - SCIM user profile sync: profile attributes sync into Harvey.
  - Command Center Agent: builds a custom ROI calculator from user-supplied assumptions.
- Specific metric definitions [U].

### 2.6 Memory

- Source: https://www.harvey.ai/platform/memory ; https://www.harvey.ai/platform/agents
- Purpose [S]: remembers user preferences so users do not repeat instructions.
- Remembered items [S]: drafting conventions (preferred terms, spelling variant, date format); jurisdiction-specific practice and review routing; document structure and house style; output preferences (for example, summary-first or risk-ranked).
- Controls [S]: users set preferences upfront or save them during work. Memories apply across the web app, Outlook, the Word add-in, and playbook runs. Users can review, edit, or delete memories in one place.
- Admin controls [S]: admins can grant Memory by role.
- Scope [S]: personal preferences and approach, not client or matter details.
- Privacy [S, vendor]: memories are not used to train models. Retention periods and whether Memory is opt-in are not stated [U].
- Harvey Graph survey [S, vendor]: 93% of respondents said memory makes Harvey more useful; 50% said they repeat less context.

### 2.7 Legal Work Orchestration (New)

- Source: https://www.harvey.ai/platform/legal-work-orchestration ; https://www.harvey.ai/blog/legal-work-orchestration (Oct 15, 2026)
- Purpose [S]: move matters from static checklists to workflows where agents execute defined steps and lawyers review at gates.
- Capabilities [S]:
  - Space templates: define a recurring matter once (phases, tasks, playbooks, agents, collaborators, review gates). New matters start from the template. Early access.
  - Tasks: each has scope, inputs, and a reviewer. Assignable to an agent, a colleague, or a client.
  - Status view of completed and remaining work, organized by phase.
  - Comments: tag a teammate, client, or Harvey.
  - Notifications with deep links to tasks and resources.
  - Email management: update tasks by replying to Harvey in an email thread.
  - Partner approval completes a task and unlocks the next step.
- Available now [S]: tasks, task comments, and notifications rolling out. Templates in early access.
- Roadmap [S, projection]: the article expects agents to take on about 20% more workflow steps in six months and about three times that share within a year. These are expectations, not commitments.
- Use cases [S]: M&A, litigation and disputes, finance conditions precedent, outside-counsel coordination, quarterly filings, regulatory programs.

### 2.8 Assistant (chat / research interface) [limited source coverage]

- Sources: help center search snippets (https://help.harvey.ai/articles/getting-started-with-assist-and-draft-modes, https://help.harvey.ai/articles/uploading-files-to-harvey, https://help.harvey.ai/release-notes/category/assistant). The help center is login-gated, so the researcher did not read the full articles.
- Modes [3P/help snippet]: Assist mode (default; summarization, comparison, analysis, brainstorming) and Draft mode (legal drafting). Released Aug 2024. Current behavior [U].
- Draft editor [3P]: a notepad-style draft area for outlines that can be developed into polished documents.
- Uploads [help snippet, current article, Feb 2026]:
  - Documents: PDF, DOC/DOCX, RTF, TXT.
  - Email: EML, MSG, PST.
  - Spreadsheets: XLS, XLSX, CSV. Limit under 20 MB and 2 million cells (the older Vault page says 1 million cells).
  - Presentations: PPT, PPTX.
  - Images: JPG, PNG, TIFF, text-extracted. Charts and diagrams not fully supported.
  - Code and web formats added Jan 28, 2026: HTML, Markdown, JSON, XML, Python.
  - Not supported: audio, video, and some other types [help snippet].
  - Size: 500 MB per file for Assistant and Vault (Feb 2026).
- Agentic search over DMS (https://www.harvey.ai/blog/agentic-search-document-management-systems, Sep 30, 2026) [S]: available in Assistant and the Word add-in. Works with iManage, SharePoint, and Google Drive. Users describe what they need in plain language. Harvey plans search parameters and searches without requiring file selection. Results cite source files. When results are numerous, Harvey pauses for review and then narrows. Narrowing options: a site, folder, or drive; filter by author; exact-phrase quotes. Permissions from the source system apply. Requires contacting Harvey to enable for a workspace.
- Citations [S]: answers link to the source provision, judgment, or passage.
- Web search: mentioned for custom workflows [3P]. Presence in Assistant [U].
- Export formats [U]: not verified.

### 2.9 Workflows (Workflow Builder, now Agent Builder) [limited source coverage]

- Sources: help center snippet (https://help.harvey.ai/articles/assistant-workflows); blog (https://www.harvey.ai/en-US/blog/introducing-workflow-builder); https://www.harvey.ai/blog/run-custom-harvey-agents-in-microsoft-word (Sep 23, 2026).
- Pre-built workflows [S, examples]: Motion to Dismiss (see below), NDA review, regulatory assessments, diligence queries, contract drafting from precedent.
- Custom workflows [3P]: self-serve builder; natural-language description produces a first draft; Playbook workflow built from past contracts with fallback positions; web search embeddable.
- Limits [help snippet]: each workflow sets its own file types and size limits, shown in-app. Some workflows cap the file count (for example, up to 10 audio files for transcription). Workflow limits are separate from general Assistant limits.
- Motion to Dismiss workflow (Oct 7, 2026; https://www.harvey.ai/blog/motion-to-dismiss-workflow-lexisnexis) [S]:
  - Input: complaint.
  - Step 1 (planning agent): identifies forum and governing law, runs a LexisNexis US primary-law pass, proposes up to 8 grounds rated by strength.
  - Step 2: lawyer approves or edits the plan.
  - Step 3: parallel jurisdiction-filtered research per ground, with federal decisions applying state law where state authority is thin.
  - Step 4: drafting agent assembles the motion.
  - Outputs: ranked argument set; research memo per argument (standard, 3-5 cases with Bluebook citations, key holding, application, plaintiff arguments, adverse authority); draft motion with TOC, table of authorities, and formatting. Factual assertions cited to the complaint; legal propositions to case law.
  - Sources: LexisNexis US case law and statutes, Shepard's Citations with Signal, Lexis+ with Protégé.
  - Jurisdictions: federal Rule 12(b)(6) (Twombly/Iqbal); state procedural vehicles (California demurrer, New York CPLR 3211, Pennsylvania preliminary objections).
  - Availability: requires Ask LexisNexis or Lexis+ with Protégé.
  - Timing [S, vendor]: "first draft in hours." Compares with 40-50+ hours for drafting a motion manually.
- Output is available in Word.

### 2.10 Harvey for Word (add-in)

- Sources: https://www.harvey.ai/platform/ecosystem ; https://www.harvey.ai/blog/run-custom-harvey-agents-in-microsoft-word ; help snippet (https://eu.help.harvey.ai/articles/harvey-for-word).
- [S] Built-in features: proofread; document-wide or targeted edits; translation; redaction; apply playbooks; draw on Vault or DMS precedent; redline to the firm's positions; save to Vault with version history.
- [S] Library tools: Playbooks, Redact, Translate, Proofread, Convert to Template, Fill Template.
- [S] Custom agents: built in Agent Builder can run in Word from the Agents tab or by @-mention. The agent uses the open document and extra Vault documents as context. It asks follow-up questions in the thread.
- [S] Outputs: suggested changes, each named and previewed. Apply, apply with comment, discard, or apply all. Applied edits are inserted as Word tracked changes.
- [S] Threads can be reopened for multi-session review. Three tabs: Threads, Agents, Library.
- [S] Installed via Microsoft AppSource or IT. Custom workflows (not agents) are not supported in the add-in yet.
- Microsoft relationship: expanded collaboration announced Jul 23, 2026 (https://www.harvey.ai/blog/harvey-expands-collaboration-with-microsoft-on-legal-ai). Covers Microsoft 365 integration and "deep integration of Microsoft products" (products not named). Microsoft's CELA is a user. The Teams connector is also listed.

### 2.11 Harvey for Outlook (add-in)

- Source: https://www.harvey.ai/platform/ecosystem
- [S] Summarizes email threads, meetings, and priorities. Drafts first-pass replies from documents. Flags messages needing judgment. Organizes emails by matter or project.
- [S] Email access: email Harvey and receive responses and drafts in the inbox (Gmail and Outlook both listed in the Connector Library).

### 2.12 Mobile app (iOS, Android)

- Source: https://www.harvey.ai/platform/ecosystem
- [S] Dictate queries, scan documents, draft responses, review past work, search documents, verify sources. Secure login stated.

---

## 3. Apps (vertical applications)

### 3.1 Contract Intelligence

- Source: https://www.harvey.ai/platform/contract-intelligence ; https://www.harvey.ai/blog/contract-review-agents-in-harvey (Sep 10, 2026)
- Purpose [S]: AI contract intake, review, negotiation, and portfolio reporting.
- Capabilities [S]:
  - Intake and triage: captures inbound contracts, routes them, detects contract type. Agents do a first pass before a reviewer opens the file.
  - Review against the organization's playbook and standards. Returns redlines "the same hour" and gathers deal context.
  - Negotiation: each new draft is reviewed against the full negotiation history, with an explanation of changes per turn.
  - Playbook and precedent bank: converts executed-deal terms into playbook updates; recommends playbook changes when positions shift.
  - Benchmarking: a live negotiation is compared with terms accepted in executed deals, shown in clause-level visualizations.
  - Obligations and insights: tracks liability caps, IP terms, and governing law across the portfolio; flags market drift; surfaces renewals, notice periods, and key dates.
  - Reporting: portfolio views of risk, negotiation patterns, review volume, and turnaround time.
- Inputs [S]: contracts (examples given are .docx: MSAs, SOWs, NDAs, vendor agreements) from connected systems or folders; playbook; precedent bank; executed deals; negotiation history; intake request context.
- Outputs [S]: redlines; summaries of key issues; alignment labels (Aligned, Needs review, Deviates); status labels (In progress, Ready for review); activity logs; dashboards; renewal and obligation alerts.
- UI elements [S]:
  - Dashboard counters: Ready to review, Assigned to you, Folders connected.
  - "My reviews" and "All" tabs; search; "Manage folders."
  - Review table columns: document, counterparty, status, Harvey summary, last updated, assignee.
  - Detail panel: intake reference, due date, summary, alignment counts, activity feed listing agents (Intake, Contract, Assignment), "Download" and "Review in Harvey" buttons.
- Integrations [S]: email, APIs, Outlook, Jira, SharePoint, iManage, Box, Google Drive; Connector Library for MCP.
- Limits [U]: file formats beyond .docx, file-size and volume caps, languages, accuracy metrics not stated.
- Customer quotes [S, testimonials]: GE Aerospace, Koch, Carvana.

### 3.2 Horizon Scanning

- Source: https://www.harvey.ai/platform/horizon-scanning
- Purpose [S]: tracks regulatory and legislative change and links each change to next steps.
- Coverage [S]: 12k+ sources; 100+ jurisdictions; hourly updates. The user describes goals in plain language and the app selects sources and topics. Sample scan covered Australia (legislation.gov.au, OAIC, DTA, ACMA, consultation portals).
- Alerts and outputs [S]: weekly digest; email notifications; agents in scan dashboards that summarize, build timelines, and draft or revise documents; nudges for next steps; scans shareable with colleagues.
- Impact assessment [S]: each development rated High, Medium, or Low relevance. Detail view shows type, industries, topics, sources, jurisdictions, and summary. Relevance note ties the change to the company's processes (sample).
- UI elements [S]: banner ("1 Development to Review"); filters (All, Unread, Starred, Archived) with counts; search; table columns (Development, Relevance, Type, Industries, Topics, Sources, Jurisdictions); detail-view buttons "Draft email" and "Save to Vault"; "Ask Harvey" prompt flow.
- Users [S]: law firms (client alerts); in-house teams (policy and risk tracking).

### 3.3 Intake

- Source: https://www.harvey.ai/platform/intake ; https://www.harvey.ai/blog/harvey-intake-claude-for-legal-artifact (Oct 28, 2026)
- Status [S]: new; waitlist for in-house teams.
- Purpose [S]: a single intake point for requests to Legal, with routing and resolution.
- Capture [S]: from email, Jira, Slack, ServiceNow, iManage, Google Drive, SharePoint, and other channels, with context and attachments. Admins define request types, the required details per type, and escalation rules.
- Guest access [S]: business users submit, add details, ask questions, and check status without a Harvey seat.
- Triage [S]: rule-based routing to an approved agent, a solution (such as Contract Intelligence), or a lawyer. Default owners and reviewers by request type. Shared triage queue with rebalancing. "My Tasks" view.
- Resolution [S]: agent gathers missing context and runs the approved agent; a lawyer joins for review. Contract handoff to Contract Intelligence through signature and renewal. Channel updates send answers back to the requester in the original channel. Full audit trail.
- Examples [S]: sales contracts (MSAs, order forms) to Contract Intelligence; vendor agreements and DPAs checked against approved positions; HR policy questions to agents, cross-border questions to counsel; marketing claims with escalation of high-risk claims.
- Also available inside Claude for legal artifacts (Oct 28, 2026 post) [S].

### 3.4 Facts & Chronologies (+ Fact Graph for disputes)

- Sources: https://www.harvey.ai/platform/facts-and-chronologies ; https://www.harvey.ai/blog/fact-graph-for-litigation-disputes-internal-investigations (Nov 5, 2026)
- Status [S]: new; early access by request. Fact Graph: Early Access "opens soon"; developed with design partners including Slaughter and May.
- Purpose [S]: turn large document sets into structured facts so teams understand a matter sooner.
- Inputs [S]: the matter's document record, which can reach millions of documents, plus review decisions, audit-log records, and work product. Formats [U].
- Outputs [S]:
  - Fact extraction, each linked to source text.
  - Chronologies and timelines; events far apart in time can be connected; "who knew what and when."
  - Entity links among facts, people, events, and issues.
  - Inconsistency flags, including new evidence that challenges earlier accounts.
  - Drafts: chronologies, witness interview outlines, deposition memos, hearing or trial prep materials, outlines, memos, briefs.
- UI [S]: litigation fact table with a fact detail panel (per screenshot alt text).
- Persistence [S]: keeps record, sources, and work product together over the matter; flags outdated prior work.
- Limits [U]: accuracy, volume caps, handling of conflicting evidence beyond flagging.

### 3.5 Ask LexisNexis / Ecosystem-level research (cross-reference)

- Covered in section 2.3 and 2.9 (Motion to Dismiss).

---

## 4. Connect

### 4.1 Connector Library (MCP)

- Source: https://www.harvey.ai/platform/connector-library ; https://www.harvey.ai/blog/harvey-connector-library (Oct 21, 2026)
- Mechanism [S]: connectors built on MCP. Custom MCP connectors can be added for proprietary systems and internal knowledge bases.
- Governance [S]: each connector goes through Harvey's intake and security review before launch. Admins choose which connectors to enable, which users or groups can use them, which tools are available, and which tools require human confirmation before running. The agent can suggest connectors.
- Named connectors (54 listed) [S]: iManage, Docusign, Datasite, NetDocuments, Box, Intapp, Google Drive, Ironclad, Alize, SharePoint, Ansarada, Aderant, Autologyx, Copilot, CourtAlert, DealCloser, DeepJudge, Affine, Document Drafter, ElevenFlo, Entropia, Epona, Everlaw, Gmail, Ideals, Intralinks, Jigsaw, Jira, GetCounsel, Judy Legal, LawVu, Legatics, Lexgraph, Lupl, Mary, Midpage, Mimecast, Newcode.AI, Courtroom Insight, Octus, Outlook, PitchBook, Red Maple Research, Scope Bid, SigParser, Slack, Stilta IP AB, Stretto, Sysero, Teams, The Chancery Lane Project, Youtrust, Laurel, PointOne.
- Note: the connector names are as listed on the page. The researcher did not verify each one's depth of integration.

### 4.2 Ecosystem

- Source: https://www.harvey.ai/platform/ecosystem
- [S] Harvey inside Word, Outlook, email, web, mobile; APIs and MCP for custom integrations; central knowledge from multiple systems; workflow configuration and automation.

### 4.3 Partnerships

- Source: https://www.harvey.ai/platform/partnerships
- [S] 12 product partners: LexisNexis, iManage, Aderant, Ironclad, Gyldendal Rettsdata, SCC, NetDocuments, PwC UK (also GTM), Microsoft (also GTM), FromCounsel, ElevenLabs, intapp.
- [S] 5 go-to-market partners: Harbor, McKinsey & Company, Microsoft, PwC UK, Axiom Global Inc.
- [U] What each partner provides is not described on the page.
- Recent partnership announcements from the newsroom (Sep to Nov 2026): Everlaw (Sep 3, evidence and eDiscovery); LexisNexis Motion to Dismiss (Oct 7); iManage ethical walls (Oct 29); Jus Mundi (Nov 4, agent-to-agent); Wolters Kluwer Australia CCH iKnowConnect (Nov 9); Addleshaw Goddard firmwide (Nov 9); Latham & Watkins fund formation collaboration (Oct 27).

---

## 5. Product announcements and blog timeline (2026)

Source: https://www.harvey.ai/blog/tag/product (first page, all 2026) and https://www.harvey.ai/newsroom.

| Date | Announcement | Module |
|---|---|---|
| Feb 19 | Shared Spaces early access | Spaces |
| Jul 23 | Microsoft collaboration expanded | Word, Outlook, Teams, M365 |
| Sep 3 | Everlaw partnership | Connector / Vault |
| Sep 8 | Agentic Vault search and organization | Vault |
| Sep 9 | $550M raise; open-weight model; Harvey LAB | Company |
| Sep 10 | Contract review agents draw on past deals | Contract Intelligence |
| Sep 17 | Agent builds and updates review tables | Vault / Agents |
| Sep 22 | Harvey agent and legal research (US case law usage growth) | Knowledge / Agents |
| Sep 23 | Custom agents run in Word | Word add-in |
| Sep 30 | Agentic search across DMS | Assistant / Vault |
| Oct 7 | Motion to Dismiss workflow with LexisNexis | Workflows |
| Oct 15 | Harvey as orchestration layer for legal work | Legal Work Orchestration |
| Oct 19 | Harvey Graph (agent accuracy) | Platform |
| Oct 21 | Connector Library generally available | Connect |
| Oct 21 | CVS Health deploys across corporate affairs | Customer |
| Oct 27 | Latham & Watkins fund formation collaboration | Customer / Workflows |
| Oct 28 | FedRAMP Class D certification | Security |
| Oct 28 | Intake available inside Claude for legal artifacts | Intake |
| Oct 29 | iManage ethical walls integration | Spaces / Connect |
| Oct 30 | Italian legal content expansion | Knowledge |
| Nov 5 | Fact Graph for disputes and investigations | Facts & Chronologies |
| Nov 5 | FORUM Chicago product announcements (roundup) | Multiple |
| Nov 9 | Review table sync | Vault |

Items labeled "New" on the site as of this date: Intake, Facts & Chronologies, Legal Work Orchestration, Connector Library.

---

## 6. Solutions (by segment)

- Sources: https://www.harvey.ai/solutions/in-house ; https://www.harvey.ai/solutions/law-firms ; site nav lists the other pages below.
- Nav list [S]: In-house, Law firms, Mid-sized firms, Healthcare & life sciences, Energy & utilities, Technology, Media/entertainment/telecom, Public sector, Litigation, Transactional, Innovation.
- In-house use cases [S]: business intake; contract review against playbooks (tracked changes); information synthesis with citations (EDGAR, LexisNexis); horizon scanning; litigation and risk surfacing in Vault; collaboration in Spaces.
- Law firm use cases [S]: research across 1,000+ sources; document generation grounded in firm precedent; document review at volume; client collaboration in Spaces; firm-wide usage analytics.
- Claimed adoption [S]: over 80% of AmLaw 100 and Magic Circle firms; more than 1,400 firms; over 1,000 in-house departments in client Spaces.
- Practice areas [S]: Litigation, Transactional, Innovation (team categories). Other practice areas not itemized.

---

## 7. Customers and case studies

- Source: https://www.harvey.ai/customers ; solutions pages.
- Customer types [S]: law firms (global, regional, mid-sized), in-house legal at enterprises, professional services networks, investment firms, and public-sector and regulated industries.
- Named (logo or testimonial) [S, not exhaustive]: Vinson & Elkins, Schonherr, Reed Smith, O'Melveny, Macfarlanes, A&O Shearman, Gleiss Lutz, CMS, Dentons, Cuatrecasas, Thompson Hine, Hengeler Mueller, Blank Rome, Deutsche Telekom, Repsol, Comcast, Merck KGaA, Procter & Gamble, Lockheed Martin, Bayer, General Mills, Dentsu, National Grid, KKR, Bridgewater, Kleiner Perkins, DST Global, PwC UK, Latham & Watkins, Norton Rose Fulbright, Booking.com, Carvana, HubSpot, The Adecco Group, Carrefour, Talanx, GE Aerospace, Koch, Commercial Bank of Dubai, CVS Health, Cozen O'Connor, Addleshaw Goddard, Lopezmarques, Spencer West, Aida, Lockheed Martin.
- Case-study headline [S, vendor]: CMS reports 95% adoption. Other case studies (Deutsche Telekom, Gleiss Lutz, Dentsu, Reed Smith, O'Melveny, Blank Rome) state no metrics.
- Testimonial spokespeople [S]: Deutsche Telekom GC (Dr. Claudia Junker); Adecco Group GC (Stefan Sulzer; over 80% of legal professionals report improved quality and speed). Bayer is named on the logo wall and in a case link; no Bayer quote was read.

---

## 8. Security, compliance, and enterprise controls

Sources: https://www.harvey.ai/security (fetched; FAQ details included); https://www.harvey.ai/platform/vault ; https://www.harvey.ai/blog/harvey-achieves-fedramp-class-d-certification

### 8.1 Certifications and attestations [S, vendor-stated; scope and dates not published on page]

- SOC 2 Type II (annual audits per FAQ).
- ISO 27001 (annual audits per FAQ).
- ISO 27701, ISO 42001, AIUC-1 (badges; scope not given).
- FedRAMP Class D (announced Oct 28, 2026). Hosted in Knox Systems' FedRAMP Class D cloud. Eligible users: US federal agencies, contractors, international governments, and commercial customers with high security needs. Verification via the FedRAMP Marketplace.
- IRAP and TX-RAMP Level 2 (listed in the FedRAMP post).
- CCPA and GDPR: shown as badges. The security page says controls are "aligned with" GDPR and related frameworks. It does not claim certification [U].
- Trust Center: trust.harvey.ai (for SOC 2 report, ISO certificates, Security Addendum).

### 8.2 Data protection [S unless noted]

- Encryption at rest and in transit. Algorithms, key management, and TLS versions not specified [U].
- Hosting: Microsoft Azure. Default region not named [U].
- Data localization: EU and Switzerland; Australia. Available on request.
- Training: platform agreement bars use of inputs, outputs, and uploaded documents for training. Model providers are contractually barred from training on customer data and must use zero data retention (ZDR). Firms may opt in to a bespoke model used only for them.
- Retention: customers set retention policies and can delete data at any time. Default retention periods not stated [U].
- Subprocessors: obligations flowed down to subprocessors and external model providers. No public subprocessor list [U].
- Logical separation between customers, role-based access, least privilege.

### 8.3 Identity, access, and governance

- SAML SSO [S]; SCIM user profile sync (Command Center page) [S]. The security page does not mention SCIM [note discrepancy].
- IP allow-listing [S]; RBAC [S]; resource-level permissions in Spaces [S].
- Audit logs [S] for AI interactions, access grants, shares, approvals. Audit log retention and scope [U].
- Ethical walls: synced and enforced from existing firm policy via Intapp or iManage. Harvey does not create or modify walls [S].
- Data lifecycle management [S].

### 8.4 Testing and monitoring [S]

- Automated vulnerability scanning; annual third-party penetration testing (named testers: Schellman, NCC Group, Bishop Fox); continuous 24/7 monitoring.
- No bug bounty program mentioned [U].
- Incident response: the Security Addendum includes incident-response SLAs. Times not published [U].

### 8.5 AI governance [U]

- ISO 42001 and AIUC-1 are listed. The page describes no model-risk or oversight processes.
- Models used: not named on the product pages [U]. A Harvey-trained open-weight model was announced Sep 9, 2026 [S].

### 8.6 Regions and access

- Login: US, EU, AU regional instances [S].
- Languages of the UI [U].

---

## 9. Knowledge sources and jurisdictions (summary)

| Area | Sources named | Source |
|---|---|---|
| US law | Ask LexisNexis (case law, statutes, regulations, Shepard's); Harvey Graph case-law knowledge graph | harvey-graph post; Knowledge page |
| EU law | EUR-Lex; Gyldendal Rettsdata (Nordics); SCC; FromCounsel | Knowledge page |
| Italy | Gazzetta Ufficiale; Court of Cassation; Il Foro Italiano; Revenue Agency | Italian coverage post |
| Australia | CCH iKnowConnect (Wolters Kluwer AU); legislation.gov.au; OAIC; ACMA | newsroom; Horizon Scanning |
| Filings | EDGAR | Knowledge; In-house solution |
| Tax | Named as a research area; specific tax sources not itemized (apart from Italian Revenue Agency) | Platform page; Italian post |
| Other licensed content | Wolters Kluwer, Otto Schmidt, Lefebvre, Tirant lo Blanch, SCC Online | Knowledge page |
| Regulatory monitoring | 12k+ sources; 100+ jurisdictions | Horizon Scanning |
| Web | Real-time web sources | Knowledge page |
| Litigation evidence | Everlaw; Relativity-type eDiscovery not named [U] | Everlaw post |

Languages [U]: not stated as a list. Evidence from content and partners suggests English, German, French, Spanish, Italian, Norwegian/Danish, and Japanese content [I].

---

## 10. Roadmap items (announced or projected)

Stated as upcoming or in progress:
- Spaces: advanced collaboration analytics; intelligent notifications; per-workflow customization (no dates) [S].
- Harvey Graph: precedent flags; cite checking; law evolution tracking; a new legal research surface; firm-defined legal ontologies [S].
- Legal Work Orchestration: agents take about 20% more workflow steps in six months, about 3x that in a year (expectations) [S].
- Fact Graph: Early Access "opens soon" [S].
- Legal Work Orchestration templates: early access [S].
- Intake: waitlist [S].
- Facts & Chronologies: early access by request [S].
- Italian coverage: "growing selection" of first-instance, appeal, and tax decisions [S].
- Offices: Tokyo and Boston "next up" (not products) [S].

---

## 11. Limits and gaps (cross-product)

- Pricing: not public. Sales-led, with time-boxed pilots (aggregator reports, [3P]: estimates of $80-$300 per user per month, unverified). Pricing page returned 404 [S].
- File-size limit: 500 MB per file for Assistant and Vault (Feb 2026). Workflows set their own limits [help snippet].
- Vault: 100,000 files and 100 GB per vault [help snippet].
- Languages and file-type support for Contract Intelligence, Facts & Chronologies, Horizon Scanning, and Agents [U].
- Accuracy metrics: only vendor-supplied case studies (96% key-term extraction at Bridgewater; 92% usage; time-saved claims) [S, vendor].
- Harvey Graph evaluation (Legal Agent Bench): up to 30% rubric improvement and about 50% lower cost with context graph; 0% to 75% criteria met in one firm task [S, vendor, early results].

---

## 12. Discrepancies and caveats

- Site structure has changed: Assistant and Workflows are not top-level nav items. Agents, Command Center, Memory, Spaces, Legal Work Orchestration, Intake, and Facts & Chronologies are.
- Help center (help.harvey.ai) is login-gated. Its details here come from search snippets, not full reads. Snippet claims (Assist/Draft modes, upload formats, Vault limits) should be checked against an authenticated read.
- Customer counts differ across pages: 3,500+ organizations; 1,100+ EMEA customers; 1,400+ firms; 1,000+ in-house departments. Third-party sites cite different figures. Counts are vendor-stated.
- Some "secure" or "compliant" claims are marketing wording. The security page itself notes that CCPA and GDPR are not certifications.
- Third-party review sites were excluded from the product claims except where noted as [3P].

---

## URLs read

Main site and nav:
- https://www.harvey.ai/
- https://www.harvey.ai/platform
- https://www.harvey.ai/security
- https://www.harvey.ai/customers
- https://www.harvey.ai/pricing (404)
- https://www.harvey.ai/newsroom
- https://www.harvey.ai/blog/tag/product

Platform modules:
- https://www.harvey.ai/platform/agents
- https://www.harvey.ai/platform/vault
- https://www.harvey.ai/platform/knowledge
- https://www.harvey.ai/platform/spaces
- https://www.harvey.ai/platform/command-center
- https://www.harvey.ai/platform/memory
- https://www.harvey.ai/platform/legal-work-orchestration
- https://www.harvey.ai/platform/assistant (redirected to Agents page content)
- https://www.harvey.ai/platform/workflows (redirected to Agents page content)

Apps:
- https://www.harvey.ai/platform/contract-intelligence
- https://www.harvey.ai/platform/horizon-scanning
- https://www.harvey.ai/platform/intake
- https://www.harvey.ai/platform/facts-and-chronologies

Connect:
- https://www.harvey.ai/platform/connector-library
- https://www.harvey.ai/platform/ecosystem
- https://www.harvey.ai/platform/partnerships

Solutions:
- https://www.harvey.ai/solutions/in-house
- https://www.harvey.ai/solutions/law-firms

Blog and announcements:
- https://www.harvey.ai/blog/harvey-raises-dollar550m-at-a-dollar155b-valuation-to-help-legal-teams-own-their-intelligence
- https://www.harvey.ai/blog/a-new-era-of-collaboration-for-legal-and-professional-services
- https://www.harvey.ai/blog/harvey-expands-collaboration-with-microsoft-on-legal-ai
- https://www.harvey.ai/blog/harvey-achieves-fedramp-class-d-certification
- https://www.harvey.ai/blog/harvey-expands-italian-coverage-across-legislation-case-law-and-commentary
- https://www.harvey.ai/blog/review-table-sync
- https://www.harvey.ai/blog/improving-agent-accuracy-with-harvey-graph
- https://www.harvey.ai/blog/agentic-search-document-management-systems
- https://www.harvey.ai/blog/fact-graph-for-litigation-disputes-internal-investigations
- https://www.harvey.ai/blog/motion-to-dismiss-workflow-lexisnexis
- https://www.harvey.ai/blog/run-custom-harvey-agents-in-microsoft-word
- https://www.harvey.ai/blog/legal-work-orchestration
- https://www.harvey.ai/blog/contract-review-agents-in-harvey (listed in blog index; not fetched directly)
- https://www.harvey.ai/blog/harvey-intake-claude-for-legal-artifact (listed; not fetched directly)
- https://www.harvey.ai/blog/harvey-connector-library (listed; not fetched directly)

Help center and third-party (search snippets only):
- https://help.harvey.ai/articles/getting-started-with-assist-and-draft-modes (login redirect; snippet only)
- https://help.harvey.ai/articles/assistant-workflows (login redirect; snippet only)
- https://help.harvey.ai/articles/uploading-files-to-harvey (snippet)
- https://help.harvey.ai/articles/vault (snippet)
- https://help.harvey.ai/release-notes/increased-file-upload-limits (snippet)
- https://eu.help.harvey.ai/articles/harvey-for-word (snippet)
- https://www.harvey.ai/en-US/blog/introducing-workflow-builder (snippet)
- https://www.harvey.ai/en-US/blog/the-brief-november-2025 and other snippet URLs from the search (not read)
