# Harvey (harvey.ai): UX and Engineering Reconstruction from Public Sources

Date of research: 2026-11-11. Scope: public sources only. The logged-in product was not accessed.

**Labels used throughout**
- **[Stated]**: a vendor, customer, or named publication states it directly.
- **[Inferred]**: my synthesis from several sources, or a gap-fill. Treat as a hypothesis to verify.
- **[Third-party estimate]**: aggregator, comparison-blog, or analyst figure, not confirmed by Harvey.

**Source access caveats**
- The OpenAI customer story (openai.com/index/harvey and openai.com/customer-stories/harvey) returned HTTP 403. Not read.
- The Artificial Lawyer GPT-5 BigLaw Bench article returned a verification interstitial. Not read.
- Several figures conflict across sources (valuation, funding, ARR, seat price). They are flagged where they appear.

---

## 0. Product map (what the platform is made of)

Source: [Harvey platform page](https://www.harvey.ai/platform), [Harvey help center](https://help.harvey.ai/), [Contrary Research](https://research.contrary.com/company/harvey)

- **[Stated]** Core surfaces: Assistant (chat and drafting), Vault (matter/project document store with bulk analysis), Knowledge (research with sources), Workflows (guided, prebuilt or custom), and Agents.
- **[Stated]** Platform navigation also lists Spaces (shared workspaces with clients or outside counsel), Ecosystem (connectors), Command Center, Memory, Legal Work Orchestration, Connector Library, and apps such as Contract Intelligence, Horizon Scanning, Intake, and Facts and Chronologies (navigation labels only, few details).
- **[Stated]** Integrations: Word, Outlook, iManage, NetDocuments, SharePoint, Google Drive, Aderant, Ironclad, Ask LexisNexis, and an API. Mobile app exists.
- **[Stated]** Security controls: SAML SSO, SCIM provisioning, audit logs, IP allow-listing, data lifecycle or retention management. Certifications listed: SOC 2 Type II, ISO 27001, 27701, 42001, GDPR, CCPA, AIUC-1.

---

## 1. Screen-by-screen UX

### 1.1 Navigation and home
- **[Stated]** The web app has a sidebar with a Recents list of threads. Several threads can run at once. Sources: [Assistant getting-started article](https://help-harvey.vercel.app/articles/getting-started-with-assist-and-draft-modes).
- **[Stated]** Navigation items include Assistant, Vault, Workflows, Library (saved prompts), Spaces, and Settings or admin pages. Sources: [help center](https://help.harvey.ai/), [release notes](https://help.harvey.ai/release-notes/page/5).
- **[Inferred]** Home is the Assistant prompt box with entry points to Vault and Workflows. The exact home layout was not observed.

### 1.2 Prompt box (Assistant)
- **[Stated]** Type or dictate a request. Dictation output should be reviewed before sending.
- **[Stated]** "Improve" rewrites a rough prompt into a clearer one.
- **[Stated]** Library holds saved prompts and workflows.
- **[Stated]** Typing "@" inserts a file or source reference as plain text, not a live link.
- Source: [Assistant getting-started article](https://help-harvey.vercel.app/articles/getting-started-with-assist-and-draft-modes).

### 1.3 Modes
- **[Stated, conflicting]** The help article describes one thread experience where output format is chosen by the request, not a separate mode switch:
  - Q&A responses for quick answers and follow-ups.
  - Plans for complex multi-step tasks. The user can edit or approve the plan before execution.
  - Notepad for fast lightweight drafts.
  - Editor for polished .docx drafts.
- **[Stated, older]** Earlier help content and a March 2025 secondary summary describe two modes, **Assist** and **Draft**. An April 2025 redesign made Assist chat-style. Sources: [Assist and Draft help article, search result](https://help.harvey.ai/articles/getting-started-with-assist-and-draft-modes) (search snippet only; the fetched copy was a mirror at help-harvey.vercel.app), [help center](https://help.harvey.ai/).
- **[Inferred]** Assist/Draft was likely consolidated into the plan/Q&A/Notepad/Editor model during 2025-2026. Verify against the live product.
- **[Stated]** "Deep Analysis" is a report-style research mode (available on Android from Jun 17, 2026 per release notes).

### 1.4 Source selectors
- **[Stated]** Under Sources you can pick up to 5 knowledge sources (examples: LexisNexis, EUR-Lex, EDGAR) and apply filters.
- **[Stated]** If the workspace has Vault, you can attach up to 2 Vaults and let Harvey locate relevant files, or select specific files to narrow the search.
- **[Stated]** Knowledge source count is growing (release notes list expansions of 45 to 160+ sources in May to July 2026), plus a US Case Law source (Jun 3, 2026).
- Sources: [Assistant article](https://help-harvey.vercel.app/articles/getting-started-with-assist-and-draft-modes), [release notes](https://help.harvey.ai/release-notes/page/5).

### 1.5 File upload
- **[Stated]** Drag and drop, browse, or pull from a connected DMS.
- **[Stated]** Word files: Harvey reads tracked changes and comments. Audio can be transcribed into a Word doc with speaker labels and timestamps.
- **[Stated]** Limits: a Vault over 10,000 files requires selecting specific files. Review tables support up to 10,000 Vault files. Multi-column layouts, vertical text, and images are hard to parse.
- **[Stated, release notes]** PST mailbox upload with emails and attachments indexed (Jun 3, 2026). iOS photo capture (Jun 17, 2026). Bulk Library prompt upload via CSV, up to 500 prompts (Jun 3, 2026).
- **[Third-party, older]** One review cites up to 50 documents at once in Assistant.

### 1.6 Threads and history
- **[Stated]** Threads support follow-ups, adding files mid-conversation, sharing with colleagues, saving prompts to Library, and export to Word with or without citations.
- **[Stated]** Harvey for Word has unified history, with threads viewable and shareable in the web app (Jun 3, 2026).
- **[Stated]** Open-ended thread queries use knowledge current through a stated cutoff date (June 30, 2026 in the article).

### 1.7 Citations and source panel
- **[Stated]** Document-based answers include linked citations to the sources used. Citations are generated automatically, not on request.
- **[Stated]** A side panel can show which Vault files and folders were accessed.
- **[Stated]** Harvey's agent prompt says it "writes answers with citations" to source documents. Harvey's evaluation blog says citations are matched to source documents using metadata extraction, embedding retrieval, and an LLM match check (see section 2.3).
- **[Inferred]** Citation chips link to document passages. The exact click behavior (highlight, scroll, page jump) was not verified.

### 1.8 Vault (projects and bulk analysis)
- **[Stated]** Vault stores and organizes matter documents. Projects can be queried from inside Assistant (Assist and Draft, per older docs). Vault workflows are prebuilt (ten prebuilt Vault workflows announced Nov 2024, for example M&A, leases, credit agreements, per third-party descriptions).
- **[Stated]** Vault sharing: view-only or edit access per project. Advanced controls can block downloads, duplication, and review-table prompt visibility for view-only users (Jul 7, 2026).
- **[Stated]** Admins can see all Vault projects in a workspace (Workspace Projects). Roles and permission management were added later.
- **[Stated]** Vault sharing on iOS (Jul 8, 2026).

### 1.9 Review table (bulk extraction: columns = questions, rows = documents)
- **[Stated]** Review tables can be created from a Vault, knowledge bases or sandbox vaults, or files outside a vault in Assistant.
- **[Stated]** Harvey's agentic analysis looks at the document set, then proposes a review table so users do not have to hand-engineer prompts.
- **[Stated]** Workflow pattern: intake a data room into Vault, let Assistant propose and run a review table to extract provisions and diligence findings, then use the completed table as a knowledge source for a memo drafted to a template.
- **[Stated, release notes]** In-line editing of every cell, including AI outputs. Re-run one cell without changing the rest of the column (Jun 10, 2026). Attach a reference file as column context across all rows (Jul 1, 2026). Natural-language questions about table contents. Admins can publish Review tables as reusable workflows for users or the whole workspace.
- **[Stated]** Table outputs can feed Word drafts. The Word editor shows tracked changes and redlines.
- Sources: [From intake to deliverable](https://www.harvey.ai/blog/from-intake-to-deliverable-with-harvey), [release notes](https://help.harvey.ai/release-notes/page/5).

Competitor note (third-party): Legora's signature feature is "Tabular Review," which is comparable. Source: [Vaquill comparison](https://www.vaquill.ai/blog/harvey-vs-legora) (third-party, vendor-adjacent).

### 1.10 Workflows library and builder
- **[Stated]** Prebuilt Workflow agents plus custom workflows. Teams can standardize best practices into repeatable workflows.
- **[Stated]** Workflow Builder is a self-serve, no-code studio. Earlier, first agentic workflows arrived in March 2025.
- **[Stated]** Guided workflows: the agent asks for input, follows up, does background work, and presents intermediate drafts. A human can review, edit, or reject at each checkpoint.
- **[Stated]** Custom workflow agents can create and edit PowerPoint and Excel files (Jun 17, 2026).
- **[Stated]** Model choice can be set per workflow (Claude Sonnet 5, Opus 4.8 selectable in Assistant, Vault, and Workflow Builder, Jun 2026).
- **[Stated]** Admins can manage a workspace-wide Playbook page (Jun 24, 2026).
- Sources: [Anthropic/Claude customer story](https://claude.com/customers/harvey), [release notes](https://help.harvey.ai/release-notes/page/5), [Microsoft search summary](https://www.harvey.ai/platform).
- **[Third-party estimate]** Sacra reports 500+ use-case Agents and 25,000+ custom agents built by legal teams, plus Agent Builder launched March 2026.

### 1.11 Agents and agentic tasks
- **[Stated]** Purpose-built agents "execute complex legal work end to end." Harvey's agentic search (see section 2.2) is the core retrieval agent.
- **[Stated]** Plans: for multi-step tasks, the agent proposes a plan the user can edit or approve before execution.
- **[Stated]** Deep Analysis produces report-style research.
- **[Stated, engineering blog]** Playbook review was rebuilt as a multi-agent system: a lead agent distributes work to parallel workers (orchestrator-worker). Reason given: separate LLM calls lost classification context across citations and redlines. Source: [Harvey playbook review post](https://www.harvey.ai/blog/rebuilding-playbook-review-as-a-multi-agent-system) (listed in search results; not fetched).

### 1.12 Word add-in
- **[Stated]** Harvey for Word gives access to Vault and Assistant inside Word.
- **[Stated]** Functions: proofread, edits across a whole document or sections, translation and redaction, apply playbooks, pull precedent from Vault or DMS, redline text to match negotiating positions.
- **[Stated]** Preview redlines before inserting. Harvey-generated redlines applied in Word (Playbooks use this).
- **[Stated]** Drafts saved to Vault with version history linked to a matter.
- **[Stated]** Organization-wide context set once by in-house admins shapes redlines and suggestions (Jul 1, 2026).
- **[Stated]** Unified history with the web app (Jun 3, 2026).
- **[Stated]** Microsoft-side integration: SharePoint, Word, and Microsoft 365 Copilot integration announced Dec 2024. Harvey was built into Microsoft 365 Copilot as an agent (Mar 2026) and extended to Copilot Cowork (Jun 2026). Source: [LawNext, Jul 2026](https://lawnext.com/2026/07/microsofts-own-legal-department-will-use-harvey-as-the-two-companies-deepen-their-alliance.html).
- **[Inferred]** Word add-in is a task pane. Not verified.

### 1.13 Sharing and collaboration
- **[Stated]** Assistant threads can be shared view-only. Vault projects can be shared view or edit (sharing available to all workspaces from Feb 6, 2025).
- **[Stated]** Admins can turn sharing on or off. Turning it off reverts shared items to private.
- **[Stated]** Spaces: shared workspaces with clients, outside counsel, and business partners. Roles include a Space Admin (Jun 3, 2026) and an internal Spaces tab for admins (Jul 1, 2026).
- **[Stated]** Email Harvey: send questions from an inbox and get threaded replies (Jun 10, 2026).

### 1.14 Prompt library
- **[Stated]** Library saves prompts and workflows. Refreshed Jan 2025 with examples and tagging.
- **[Stated]** Bulk CSV upload of up to 500 prompts (Jun 3, 2026). Admins can publish prompts.

### 1.15 Admin console
- **[Stated]** SSO (SAML) and SCIM, role-based permissions, per-feature and per-Vault access, data retention settings, audit logs, IP allow-listing.
- **[Stated]** Workspace Projects view (all Vault projects), Spaces admin, Playbook management, Library bulk upload, Vault advanced controls.
- **[Stated]** Admins can self-serve enable Anthropic Claude and Google Gemini models for a workspace (multi-model rollout).
- Sources: [Harvey platform page](https://www.harvey.ai/platform), [release notes](https://help.harvey.ai/release-notes/page/5), [Harvey multi-model notes via Maginative](https://www.maginative.com/article/harvey-ai-now-offers-anthropic-and-google-models/).

### 1.16 Usage analytics
- **[Stated]** Harvey publishes aggregate usage claims (850,000+ queries per day, 50M+ files per day, 92% average monthly usage reported, 200,000+ lawyers on the platform page). Treat as vendor claims.
- **[Not found]** Per-user or per-firm usage dashboard for customers was not documented in public sources. Treat as unknown.

---

## 2. Engineering

### 2.1 Models
- **[Stated, 2024]** Originally built on OpenAI models. Azure OpenAI was the deployment path (o1-preview, o1-mini, GPT-4, GPT-4 Turbo listed in the Microsoft case study). Source: [Microsoft customer story](https://www.microsoft.com/en/customers/story/19750-harvey-azure-open-ai-service).
- **[Stated, May 2025]** Multi-model: Anthropic Claude and Google Gemini added alongside OpenAI. Rationale: BigLaw Bench internal tests showed different models excel at different tasks (Gemini strong at drafting, weaker at pre-trial tasks). Sources: [Maginative](https://www.maginative.com/article/harvey-ai-now-offers-anthropic-and-google-models/), [Harvey model-offerings blog](https://www.harvey.ai/blog/expanding-harveys-model-offerings) (listed in search results; not fetched).
- **[Stated, 2026]** Claude Sonnet 5 and Opus 4.8 selectable across Assistant, Vault, and Workflow Builder. Claude is also named as the main reason for long-context work on large data rooms. Source: [Anthropic/Claude customer story](https://claude.com/customers/harvey).
- **[Stated, via third party]** Multi-model system breaks a request into sub-tasks, selects a model per sub-task, then synthesizes outputs. A March 2026 report cites Claude, GPT-5.2, and Gemini 3. Source: [help center per search summary](https://help.harvey.ai/articles/harvey-ai-overview) (not fetched).
- **[Third-party, conflicting]** Sacra says Harvey dropped its custom-trained proprietary model after frontier models outperformed it on BigLaw Bench, and now uses pre-configured agentic workflows that chain LLMs. Sacra also lists a "Model Selector" across OpenAI, Claude, and Gemini. Source: [Sacra profile](https://www.sacra.com/c/harvey).
- **[Stated, conflicting]** Older Microsoft case study says models are "fine-tuned and augmented with proprietary data for specific legal tasks." This conflicts with the Sacra claim above. Likely both are true at different times: fine-tuned models in 2024, and prompt/agent orchestration over frontier models later. Label: **[Inferred]**.
- **[Inferred]** The OpenAI partnership (custom-trained model, "inject new knowledge and reasoning" into base models) is a 2024 story. Not verified because the OpenAI page was inaccessible.

### 2.2 RAG and retrieval (agentic search)
Source: [Harvey agentic search post](https://www.harvey.ai/blog/how-agentic-search-unlocks-legal-research-intelligence).
- **[Stated]** Loop: plan a search strategy, pick knowledge sources, write a tailored query per source, run retrieval, reason over results, check completeness, retrieve again if gaps remain, then write an answer with citations.
- **[Stated]** Implementation pattern: ReAct-style reasoning and tool calls. Source per search summary: [Harvey agentic search summary](https://www.harvey.ai/blog/using-agents-to-scale-harveys-knowledge-sources) (not fetched).
- **[Stated]** Tool-selection precision went from near zero to roughly 0.8 to 0.9 after giving the agent clearer signals about when to use each source.
- **[Stated]** Effort scales with query complexity: simple questions use minimal retrieval, complex ones run roughly 3 to 10 retrieval operations.
- **[Stated]** Sources: 150+ legal knowledge sources, Vault documents, iManage integration, proprietary databases (case law via a LexisNexis alliance).
- **[Stated]** Citations are generated per source, and multi-source citation quality is measured against benchmark sets.
- **[Inferred]** Retrieval is likely hybrid (embedding plus metadata/keyword) for Vault, because the citation verification pipeline uses embedding retrieval. Not explicitly stated.
- **[Not found]** Chunking strategy, index technology, latency targets.
- **[Stated, Sacra]** Harvey grounds content in LexisNexis statutes, case law, and Shepard's citations. Third-party claim.

### 2.3 Citation verification
Source: [Harvey evaluation post](https://www.harvey.ai/blog/scaling-ai-evaluation-through-expertise) (listed in search results and fetched).
- **[Stated]** Pipeline: extract citation metadata, match to source documents with embedding-based retrieval, then an LLM match check.
- **[Stated]** Over 95% accuracy on an attorney-validated benchmark.
- **[Stated, BigLaw Bench]** Hallucinated citations are treated as disqualifying in evaluation. Negative points for hallucination are part of rubric scoring.
- **[Third-party, not Harvey]** A non-Harvey guide describes a stricter check: a citation that does not anchor to a retrieved chunk is rejected, and an anchored citation that the chunk does not support is flagged. Label: secondary.
- **[Inferred]** Production citations link to document passages, and verification runs before display. Not verified in the UI.

### 2.4 Evaluation
Sources: [Harvey evaluation post](https://www.harvey.ai/blog/scaling-ai-evaluation-through-expertise), [BigLaw Bench launch](https://www.harvey.ai/blog/introducing-biglaw-bench), [BigLaw Bench sources](https://www.harvey.ai/blog/biglaw-bench-sources), [BigLaw Bench Arena](https://www.harvey.ai/blog/introducing-biglaw-bench-arena).

**BigLaw Bench (2024 launch, vendor-run)**
- **[Stated]** Built from real billing-time entries converted into tasks (prompt plus document). Grouped by transactional and litigation work.
- **[Stated]** Rubrics written by Harvey's internal attorneys. Required elements earn positive points weighted by importance. Hallucinations, wrong tone or length, irrelevant content, and toxicity earn negative points. Answer score is net points divided by available positive points.
- **[Stated]** A separate source score checks whether claims are tied to specific source documents. Document-level, not passage-level, deliberately lenient because prompting for citations lowered answer quality.
- **[Stated]** Headline: Harvey's assistant reached about 74% of expert-quality final work product. Only Harvey and ChatGPT cited sources consistently without being asked. Other models fabricated citations when prompted.
- **[Stated]** A sample of tasks and rubrics is on GitHub. Full task count is not stated.

**BigLaw Bench Arena (Nov 2025, vendor-run)**
- **[Stated]** Pairwise lawyer voting, 3 to 10 lawyers per pair, grouped by practice area, tens of thousands of votes monthly. Results combined into Elo ratings. Written feedback is tagged by preference driver (Alignment, Trust, Presentation, Intelligence).
- **[Stated]** A recent Assistant variant on GPT-5 was preferred about 70% of the time against baseline GPT-5 in head-to-head comparison.

**Other published results (vendor-reported or secondary)**
- GPT-5 scored about 89% on BigLaw Bench (trade-press summary, Aug 2025, not fetched). [Artificial Lawyer, Aug 2025](https://www.artificiallawyer.com/2025/08/08/gpt-5-tops-harveys-biglaw-bench-eval/).
- Gemini 2.5 Pro scored about 85% per Google's showcase. [Google AI showcase](https://ai.google.dev/showcase/harvey).
- Claude scored among the highest per Anthropic's customer story. Harvey's source write-up notes Claude gave shorter, less thorough answers when asked for pinpoint citations.
- BigLaw Bench Global (Feb 2026): frontier models reportedly meet about 90% of criteria (vendor claim).
- Independent check: Osborne Clarke reran Harvey's published tests and claimed its own GPT-4o outputs "surpass" Harvey on those tests. Method differed, so the results are not directly comparable. [Artificial Lawyer, Sep 2024](https://www.artificiallawyer.com/2024/09/12/oc-repeats-harvey-tests-says-gpt-4o-surpasses-it-but-does-it-really/) (search summary, not fetched).

**Internal eval process (2025 post)**
- **[Stated]** Three layers: expert review, automated pipelines, and a data service.
- **[Stated]** Expert roles include Applied Legal Researchers and Strategic Business Development Leads (former practitioners). Experts build golden retrieval datasets and compare anonymized outputs side by side, with randomized order.
- **[Stated]** Answer rating: A/B preference plus a 1 to 7 Likert score for accuracy, helpfulness, and clarity.
- **[Stated]** LLM-based grader scores outputs against expert rubrics (structure, style, substance, hallucination), returning a grade and confidence. Nightly canary evaluations run on code changes. Monitoring runs on anonymized production data. New foundation models are vetted this way.
- **[Stated]** Metrics: retrieval precision, recall, NDCG, plus answer quality. Example: mean rating rose from 5.10 to 5.63 moving GPT-4o to GPT-4.1.
- **[Stated, 2026 agentic search post]** Offline evaluations run in LangSmith using OpenTelemetry traces from the OpenAI Agent SDK. Tracked metrics: hallucination, tool recall, retrieval recall, formatting, answer quality. Experts write evaluation queries from support tickets. No human review of customer queries.
- **[Stated]** Evaluation data is isolated from the production app. Row-level RBAC separates public, confidential, and restricted data. Published datasets are locked so experiments compare to a fixed baseline.

### 2.5 Hosting, data isolation, residency
Source: [Microsoft customer story](https://www.microsoft.com/en/customers/story/19750-harvey-azure-open-ai-service) (Dec 2024, dated).
- **[Stated]** Azure AI infrastructure. Services named: Azure OpenAI Service, Azure Kubernetes Service, Azure Container Registry, Azure Database for PostgreSQL, Azure Blob Storage, Azure Communication Services, Azure Traffic Manager.
- **[Stated]** Customer data in Blob Storage. Bring-your-own-key (BYOK) supported.
- **[Stated]** Models deployed per region, compute colocated with models. EU customers require European hosting. Data must not move across regions.
- **[Stated]** Each region runs managed compute plus dedicated capacity for language models and embeddings. Infrastructure can be spun up per region.
- **[Stated, 2025-2026]** Anthropic models run via AWS Bedrock; Gemini via Google Vertex AI. Source: [Maginative](https://www.maginative.com/article/harvey-ai-now-offers-anthropic-and-google-models/) and Harvey release notes. Multi-cloud is therefore a fact.
- **[Stated]** Anthropic's customer story says capacity was rolled out across multiple regions to meet local data-processing rules.
- **[Stated]** Microsoft listing (Azure Marketplace, Mar 2024) and Microsoft 365 Copilot agent (2026).
- **[Stated]** Data retention settings and lifecycle management are admin controls.
- **[Stated]** Harvey platform claims SOC 2 Type II, ISO 27001, 27701, 42001, GDPR, and AIUC-1.

### 2.6 Latency and scaling
- **[Stated]** Latency targets: not reported in the Microsoft case study (explicitly "not reported").
- **[Stated]** Agent budget: effort scales with query complexity (3 to 10 retrieval operations for complex queries). No latency SLA published.
- **[Stated]** Migration reportedly had no downtime (Microsoft case study).
- **[Stated]** Scale claims (vendor, not independently verified): 850,000+ queries per day, 50M+ files per day, 700,000+ tasks daily (Sacra). Sacra reports 445K+ Deep Analysis reports, 50M+ terms extracted weekly.
- **[Inferred]** Scaling is per-region Kubernetes with reserved model capacity (dedicated) plus shared managed compute. Based on Microsoft description, not Harvey's own write-up.

---

## 3. Pricing, seats, segments

### 3.1 Pricing model
- **[Stated]** Pricing is not published. Quote-only, sales-led. Sources: [Contrary Research](https://research.contrary.com/company/harvey), [Vaquill comparison](https://www.vaquill.ai/blog/harvey-vs-legora).
- **[Third-party estimate]** Base offer about $1,200 per lawyer per month, 12-month commitments, roughly 20-seat minimums, plus custom model development fees. Accounts typically start with a few hundred licenses and grow. Source: [Sacra](https://www.sacra.com/c/harvey). Other estimates: $80 to $150 and $150 to $300 per user per month (conflicting, low confidence); one unverified figure is $1K per user per month. A Lexis-bundled seat is reported near $2,400.
- **[Third-party estimate]** Large firms buying 200+ seats on multi-year deals get lower per-seat rates. Source: [Spellbook/search summary](https://spellbook.com/learn/harvey-ai-pricing).
- **[Third-party, inferred]** Seat-based pricing is the basis, with sector modules and DMS integrations raising contract values.
- **[Inferred]** Agent consumption pricing is emerging. Legora moved its agent tier to consumption pricing (2026, third-party). Harvey's Agent Builder and Deep Analysis usage may follow similar mechanics, but this is unconfirmed.

### 3.2 Scale and funding (conflicting)
- **[Stated, Contrary]** ARR above $75M (Apr 2025); 337 clients in 53 countries (Apr 2025). 235 clients in 42 countries and 28% of Am Law 100 in 2024.
- **[Third-party, Sacra]** Listed revenue $400M (2026). Estimated ARR crossed $400M in Aug 2026, up from $195M end-2025 and $100M Aug 2025. 1,500+ customers in 60+ countries, 142,000+ lawyers, about 50% of Am Law 100.
- **[Conflicting]** Valuation: $5B after May 2025 Series E (Fortune and Crunchbase, via Contrary); $8B (Sacra, 2025); $11B cited in a March 2026 round (search summary). Funding total: $806M across six rounds (Contrary), roughly $1.78B (Sacra). Treat all as unreconciled.

### 3.3 Customer segments
- **[Stated]** Law firms (Am Law 100 and global firms, for example A&O Shearman, PwC UK), in-house legal teams (more than 1,000 in-house teams per Harvey's COO), professional services firms, asset managers, and public sector (Singapore Small Claims Tribunals, 2023).
- **[Stated]** Microsoft's CELA legal and compliance unit (about 2,000 people) is becoming a customer (LawNext, Jul 2026). Seat count and price not disclosed.
- **[Stated]** Roughly 30% of customers in EMEA (Sacra).
- **[Stated]** Lawyers at 8 of the top 10 highest-grossing US firms were using Harvey as of May 2025 (secondary).

### 3.4 Competitive positioning (brief)
- **[Third-party]** Legora: European strength, Tabular Review, consumption-based agent tier in 2026. Comparison sites are vendor-adjacent, so treat as directional.
- **[Third-party]** CoCounsel: bundled with Thomson Reuters content (Westlaw, Practical Law) and Microsoft 365. Source: [Contrary Research](https://research.contrary.com/company/harvey).
- **[Third-party]** Lexis+ AI: not covered in detail. Harvey and LexisNexis have an alliance (Ask LexisNexis, June 2025).

---

## 4. Design implications for an original app (inferred)

These are my recommendations based on the above, not facts about Harvey.
1. Use a single chat surface that decides output form (Q&A, plan, notepad, long editor document) instead of many modes.
2. Source picker with a hard cap (5 external, 2 workspaces) and a file-selection fallback above a size limit.
3. Review table as a first-class object: columns are prompts or extraction schemas, rows are documents, cells are re-runnable and editable, and tables can feed later prompts.
4. Agentic retrieval loop with a completeness check and a bounded retrieval budget (about 3 to 10 operations).
5. Citation verification as a separate pipeline: metadata extraction, embedding match, LLM check, then a hard reject for unanchored citations.
6. Evaluation: golden retrieval set, pairwise expert preference, Likert scoring, nightly canaries, and isolated eval data.
7. Multi-model routing per task, with per-workspace model enablement.
8. Admin: SSO, SCIM, per-Vault permissions, retention, download blocking.

---

## 5. URLs read or consulted

**Fetched (content read)**
- https://www.harvey.ai/platform
- https://www.harvey.ai/blog/introducing-biglaw-bench
- https://www.harvey.ai/blog/biglaw-bench-sources
- https://www.harvey.ai/blog/introducing-biglaw-bench-arena
- https://www.harvey.ai/blog/from-intake-to-deliverable-with-harvey
- https://www.harvey.ai/blog/how-agentic-search-unlocks-legal-research-intelligence
- https://www.harvey.ai/blog/scaling-ai-evaluation-through-expertise
- https://www.harvey.ai/platform/word-add-in
- https://www.microsoft.com/en/customers/story/19750-harvey-azure-open-ai-service
- https://claude.com/customers/harvey (redirect from anthropic.com/customers/harvey)
- https://help.harvey.ai/release-notes/page/5
- https://help-harvey.vercel.app/articles/getting-started-with-assist-and-draft-modes
- https://lawnext.com/2026/07/microsofts-own-legal-department-will-use-harvey-as-the-two-companies-deepen-their-alliance.html
- https://research.contrary.com/company/harvey
- https://www.sacra.com/c/harvey

**Search results consulted (snippet text, not fetched)**
- https://www.harvey.ai/blog/using-agents-to-scale-harveys-knowledge-sources
- https://www.harvey.ai/blog/rebuilding-playbook-review-as-a-multi-agent-system
- https://www.harvey.ai/blog/expanding-harveys-model-offerings
- https://www.maginative.com/article/harvey-ai-now-offers-anthropic-and-google-models/
- https://ai.google.dev/showcase/harvey
- https://www.artificiallawyer.com/2024/09/12/oc-repeats-harvey-tests-says-gpt-4o-surpasses-it-but-does-it-really/
- https://help.harvey.ai/articles/harvey-ai-overview
- https://help.harvey.ai/articles/february-2025
- https://help.harvey.ai/en/articles/10207510-sharing-in-assistant-and-vault
- https://www.vaquill.ai/blog/harvey-vs-legora
- https://spellbook.com/learn/harvey-ai-pricing
- https://www.cloudzero.com/blog/harvey-ai-pricing
- https://zenml.io/llmops-database/agentic-search-for-multi-source-legal-research-intelligence

**Attempted, blocked**
- https://openai.com/index/harvey/ (HTTP 403)
- https://openai.com/customer-stories/harvey/ (HTTP 403)
- https://www.artificiallawyer.com/2025/08/08/gpt-5-tops-harveys-biglaw-bench-eval/ (verification interstitial)

**Not reached**
- Legora, CoCounsel, Lexis+ AI primary product pages. Podcast and conference talks with founders or CTO were not searched.
