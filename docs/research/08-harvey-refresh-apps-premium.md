# Harvey Refresh: Vertical Apps, Named Workflows, Packaging/Premium, Enterprise Security

Research date: 2026-11-11. Supplements `01-product-inventory.md` (referred to as "inv-01"). Functional descriptions only; no vendor wording reused.

Labels: [S] stated on cited public page. [3P] third-party, unverified. [I] inference. [U] unknown/not stated. Change tags: **NEW** (absent from inv-01), **MORE** (adds detail to an inv-01 item), **SAME** (confirms inv-01).

Limits of this refresh: the help center (help.harvey.ai) and trust-center detail pages are login-gated; help-center facts come from search snippets or mirrors. The URL /solutions/mid-size-firms returned 404 (mid-size page not read). No Harvey pricing page exists (/pricing 404 in inv-01; home page shows only "Request a Demo" -> /contact-sales).

---

## 1. Site structure changes (current nav)

- **NEW**: "Harvey II" (launched Aug 18, 2026) is the current platform generation. Sources: https://harvey.ai/blog/introducing-harvey-ii ; coverage at artificiallawyer.com/2026/08/18/next-gen-harvey-ii-launches-with-memory-at-its-core.
- Nav: Platform (Overview, Agents, Vault, Knowledge, Spaces, Command Center, Memory, Legal Work Orchestration[New]); Apps (Contract Intelligence, Horizon Scanning, Intake[New], Facts & Chronologies[New]); Connect (Connector Library[New], Ecosystem); Solutions (In-house, Law firms, Mid-size firms; industries Healthcare & Life Sciences, Energy & Utilities, Technology, Media/Entertainment/Telecom, Public Sector; practice areas Litigation, Transactional, Innovation). **SAME** as inv-01. "Workflows" pages link to /platform/workflow-agents (Workflow agents = prebuilt + custom agents). **MORE**.

## 2. Harvey II (platform generation) - NEW

Source: https://harvey.ai/blog/introducing-harvey-ii [S]
- **Matter-aware agents**: agents open inside a matter/project and inherit its context; first-pass tasks like overnight data-room contract review with cited findings; tasks can be assigned to a lawyer or an agent, and on agent completion the task passes to the next-step owner; agents carry team instructions and playbooks.
- **Spaces as the matter container**: each Space holds documents, parties, tasks, permissions, history; permissions and ethical walls sync from existing systems; **usage and cost are tied to the matter/project** (metering per Space - implies per-matter cost attribution [I]); client data does not cross Spaces, but team instructions/playbooks do.
- **Memory**: learns from (a) direct instructions and (b) patterns in the user's edits/corrections; spans web app, Word, Outlook; user can view, edit, or turn off; not used for model training. (MORE vs inv-01 2.6: learning from edits is new.)
- **Templates and formatting**: draft from firm/in-house templates; headings, numbering, defined terms, citation style set once and applied consistently.
- **Harvey Tenet** (model): see section 9.
- Not stated: rollout timing, tiers, pricing.

## 3. Vertical apps - deeper detail

### 3.1 Contract Intelligence / Contract Review Agents - MORE
Source: https://www.harvey.ai/blog/contract-review-agents-in-harvey [S]
- **Status**: Contract Review Agents are early access; build requires contacting the Harvey account team to join a waitlist (gating).
- **Agent creation from existing knowledge**: inputs = executed contracts + negotiation guidelines + playbooks; output = per-contract-type agents (NDA, MSA, DPA, others).
- **Guided interview** (NEW): agent asks targeted questions to capture unwritten judgment: liability-cap position and acceptable fallback; variation by counterparty/deal value/business context; which clauses always escalate vs routine; what past deals show was accepted. Output = working review/negotiation model.
- **Redline first-pass review**: input = redlined contract (e.g., MSA); output = recommended edits, reasoning per recommendation, citations to the underlying sources, classification into aligned / push back / escalate.
- **Precedent bank benchmarking**: attach a bank of executed contracts; agent compares counterparty language clause-by-clause with positions previously accepted, with citations.
- **Standards drift maintenance** (NEW): compares negotiated outcomes with current standards; proposes playbook updates for human approval (example: a term accepted in last five NDAs). Never auto-applied.
- **Personalization via Memory** (e.g., preference for light tracked changes).
- Page-level (inv-01 3.1): intake/triage, negotiation history review, obligations tracking, portfolio reporting, labels Aligned/Needs review/Deviates; connectors email, Outlook, Jira, SharePoint, iManage, Box, Google Drive.
- **Playbooks (platform feature)** [3P/help via search + May/Jul briefs, S]: Apr 2026 revamp = concept-driven analysis, lighter redlining, template-based playbook creation, better NDA extraction; May 28 = Review Mode and flags for provisions outside playbook scope, prompts/files as context during a run; Jun 24 = workspace-level admin page listing all playbooks (including unpublished); Jul = Playbook Creation Agent (conversational building in Assistant). **NEW** items: playbook admin page, out-of-scope flags, creation agent.
- **Organization Context (in-house)** (NEW, Jul brief): in-house admins set org-wide context once; Word add-in redlines reflect those priorities/negotiation positions. Admin-configured.
- PDF redline detection (extracts tracked changes from uploaded PDFs) (NEW, May brief).

### 3.2 Horizon Scanning - MORE
Sources: platform page (inv-01 3.2); industry pages [S].
- Coverage numbers unchanged: 12k+ sources, 100+ jurisdictions, hourly refresh. **SAME**.
- **NEW**: scans can be scoped to specific regulators; scan output is mapped to the customer's own policies and contracts to produce gap identification with citations (Technology and Media/Telecom FAQs); in healthcare the examples are CMS/OIG/FDA/HIPAA changes; energy examples are FERC orders and state commission precedent; telecom examples are FCC rules, AI-content labeling, age-verification mandates.
- Plan gating: not stated.

### 3.3 Intake - MORE
Sources: https://www.harvey.ai/blog/forum-chicago-product-announcements ; https://www.harvey.ai/blog/harvey-intake-claude-for-legal-artifact [S]
- **Status**: early access for in-house, waitlist.
- **Email-native intake** (NEW): requests sent as email to Legal need no form or portal; Intake pulls deal background and past contracts before a lawyer looks; asks clarifying questions in the same email thread; routes to a Contract Review Agent and the right lawyer by team-defined rules; produces first-pass redlines traced to precedents/standards; returns reviewed contract to requester; signed contracts feed contract insights.
- **Intake inside Claude** (NEW detail): a shareable artifact in Claude for business users; connects to Harvey through Harvey's MCP server; routine questions answered from Legal's guidance/playbooks/prior work; requests needing judgment routed to a lawyer in Harvey; every request logged in Harvey Intake with assignment rules; requester checks status in Claude. Legal decides whether to share it. Whether requesters need a Harvey account: [U].
- Guest access (no seat) for business submitters per inv-01.

### 3.4 Facts & Chronologies / Fact Graph - MORE
Sources: forum-chicago post; Litigation page [S].
- Single evolving fact record; every fact linked to source; chronologies, summaries, and work product generated from the facts; record and context carry across team handoffs.
- Early access open via waitlist; litigators are about one third of Harvey's customer base (stated). Built with design partners.
- Litigation page lists use cases: case assessment (evaluate complaint, build chronology, flag factual/legal gaps), discovery (review/categorize large document volumes, analyze expert work and deposition transcripts), analysis (synthesize principles across cases), drafting (pleadings, motions, briefs, client memos), trial prep (analyze opposing case, find gaps, pre-trial motions), strategic advice (post-judgment comms, appeal grounds). Inputs/outputs/limits not stated.
- **NEW**: PacerPro Vault Sync keeps a litigation Vault aligned to a federal docket with daily updates (releases mirror, Oct 2026) [S via releases.sh].
- **NEW**: Everlaw partnership (inv-01 timeline) and audio transcription (Jul brief): speaker-labeled editable transcript from uploaded audio in Assistant/Vault (file size/format [U]).

### 3.5 Due diligence and transactional - MORE
Sources: /solutions/transactional ; /solutions/healthcare-life-sciences ; /solutions/energy-utilities ; /solutions/media-entertainment-telecom [S]
- Workflow set on Transactional page: Due Diligence (thousands of documents, any language/governing law; insights and key risks), Drafting (clause strengthening and inconsistency checks vs precedents/forms/playbooks/deal points), Negotiation (issues list with recommendations), Research (SEC EDGAR filings), Deal Management (checklists and deadline extraction by deal stage), Client Engagement (client alerts, thought leadership).
- **Review-table-based due diligence**: review table caps at **10,000 Vault files** per table (healthcare and energy FAQs); each cell links to source language; rows assignable; exports; cross-agreement questions; amendments can be grouped with base agreements.
- Review table features (May/Jul/Feb/Mar briefs, NEW): conditional columns using other column answers as context; cell comments; manual-input columns; attach a reference file (template, regulatory standard) as column context; inline cell editing; folder-to-group conversion; review tables from view-only vaults, knowledge bases, sandbox vaults; review table as a knowledge source in Assistant and Word; assistant nudges to create a table; email notification when a table finishes/shared/exported; server-side paged loading for tables spanning thousands of documents; Vault file-log export (structured metadata for audits/diligence); "Export to Vault" destination; password-protected file upload; vault-to-knowledge-base conversion.
- M&A diligence is called out as a post-trained tool/sub-agent in Tenet post (section 9).

### 3.6 Named industry/practice workflows (complete list found)
Format: name - what it does (inputs -> outputs). All plan-gating: [U], pages say only "Request a Demo".

Healthcare & Life Sciences (NEW page-level detail):
- Contract Review - BAAs, vendor and provider agreements vs playbook -> flagged deviations, fallback language.
- Contract and Amendment Analysis - patents, BAAs, MSAs, clinical trial agreements and amendments -> inconsistencies, PHI handling / indemnification / change-of-control flags.
- Regulatory Monitoring - CMS, OIG, FDA, HIPAA changes in 100+ jurisdictions -> gap assessments.
- Litigation and Risk Management - claims, investigations, complaints, provider disputes -> risk signals, chronologies.
- IP and Patent Analysis - applications/portfolios -> summaries, draft claims, claim charts.
- Change-of-Control and Assignment Review - up to 10,000 contract files in a Vault -> review table with source-linked cells, exports.
- Pharma Licensing and Supply Agreement Review - playbook (milestones, supply-failure remedies, IP ownership) -> rule-by-rule assessment and tracked-change redlines (Word/web).
- Clinical Trial Agreement Review - playbook -> rule-by-rule analysis, Word tracked changes.
- Agent and Playbook Governance - admins control who builds/edits/publishes agents and playbooks; group-scoped sharing; change attribution.

Energy & Utilities (NEW):
- Contract Review (PPAs, interconnection, EPC, equipment supply) -> flags, fallbacks, Word redlines, issues list.
- Portfolio Analysis and Deal Diligence (PPAs, easements, interconnection, amendments in a Vault) -> consent/assignment/notice/termination/credit-support review table.
- Regulatory Proceedings and Rate Cases - tracks FERC orders and state commission precedent; drafts comments, briefs, testimony.
- Reliability and Compliance Assessments - checks systems/vendors/projects vs NERC CIP, FERC market rules, FEOC sourcing restrictions -> repeatable cited assessment.
- Project Development and Financing - when one term changes, flags affected provisions across offtake/interconnection/EPC/tax equity/tax credit transfer/credit documents and drafts conforming changes (conforming-change search by agreement).
- Claims chronology (storms, wildfires, equipment failures) - from incident reports, inspections, emails -> cited timeline.
- Precedent comparison - draft vs prior executed agreements in Vault.

Technology (NEW):
- Contract Review (DPAs, MSAs; own paper vs counterparty paper -> on counterparty paper suggests tracked changes; on own paper focuses on counterparty edits outside accepted fallbacks).
- Contract Analysis and Deal Diligence (thousands of contracts).
- Regulatory Monitoring (policy gap assessments).
- Collaboration and Self-Service - Sales, Procurement, HR, Product get governed access to legal-approved answers/workflows.
- IP and Patent - patent application review, invention disclosure summaries, office action responses, claim charts, freedom-to-operate risk.
- Privacy and AI impact assessments.
- Prebuilt Workflow agents (e.g., summarize material changes in a redline; draft a contract amendment) with no setup.

Media, Entertainment and Telecom (NEW):
- Contract Review (talent agreements, content licenses, SaaS, DPAs, tower and cell-site leases); can turn captured deal terms into short/long-form agreements.
- Precedent and Playbooks - surfaces how the team handled past deals with the same counterparty; fills templates.
- Licensing rights extraction - review table of rights, territories, media, expiration dates (sortable date fields).
- Talent agreement comparison - new agreement vs past deals with same agency; departures in compensation, credit, exclusivity, approvals.
- Multi-entity department setup - one Space per entity/business team with shared Vaults and workflows; Intake across the business.
- Telecom regulatory tracking via Horizon Scanning.

Public Sector (NEW):
- Procurement and contract review (edits in Harvey or Word); records search with source citations; chronologies and evidence comparison for investigations/litigation; regulatory research and advice drafting; cross-agency shared workspaces.
- Procurement route: US government via Carahsoft reseller on existing contract vehicles; outside US available in selected markets including Australia, Canada, Singapore after review of security, residency, contracting needs.

In-house (MORE vs inv-01 6): business intake; contract review (NDA/MSA/DPA/order forms); information synthesis (1,000+ sources, EDGAR, LexisNexis); horizon scanning; litigation and risk surfacing; collaboration in Spaces; also stated ROI tracking inputs (adoption, time saved, turnaround, share handled in-house) and Ask LexisNexis with Shepard's (good-law check).

Innovation team page (NEW): embed expertise as firmwide AI resources; track adoption; real-time sharing; compliance (permissions, activity logs, audit trails).

Tax: no dedicated tax workflow page found; "tax" appears only as a research area under Knowledge and in energy financing (tax equity, tax credit transfer) [U beyond that]. Compliance is delivered as regulatory monitoring, NERC CIP/FERC assessment, privacy impact assessments rather than a separate app.

Other platform items added since inv-01:
- Models selectable per task in Assistant/Vault/Agent Builder and mobile: Opus 4.6/4.7, Sonnet 4.6, Sonnet 5, GPT-5.5, GPT-5.6 (versions as listed by Harvey briefs) - **NEW (model choice exists at user level)**.
- Agentic Word (plans edits with deeper reasoning), Word in-document citations, dictation in Word/Outlook add-ins, Word files created/edited by workflow agents.
- Harvey for Microsoft 365 Copilot and Cowork (ask legal questions, analyze documents, surface Vault content, run multi-step workflows) - NEW.
- Outlook add-in now: sorts email by matter/deal, files attachments to right Vault, drafts replies, proposes scheduling resolutions, starts first-pass review when a new draft arrives, custom agents (e.g., overnight inbox briefing); user approval required before send/file/change; available by turning on the add-in - MORE.
- PowerPoint/Excel/PDF creation and editing in Assistant and workflow agents; Excel read with formulas, saved values and cell-level citations; Ironclad import to Vault; Gmail search in threads; saved/default knowledge-source filters including web; "shaped" web search with preferred sources.
- Magic Builder (conversational block-based workflow agent builder); agent sharing levels Run / View / Edit / Full; "Improve Workflow" best-practice revision; Library "All" tab; 70+ prompts; agent export with metadata (last run date, embedded file count).
- Deep Analysis available inside custom workflows and on mobile (iOS, Android).
- Web UI localization: French now, others announced as coming.
- New research sources: waves of 50, 150, 110, 70+, 200, 245+, 130+ (Octus leveraged finance/restructuring), Wolters Kluwer APAC (AU/NZ), Lovdata (Norway), FromCounsel UK, SCC Online. Claude marketplace listing says 500+ sources, 60+ jurisdictions; site says 1,000+ (counts inconsistent, already noted in inv-01).

## 4. Collaboration/Spaces gating - MORE

- Guest accounts (help center snippets, 3P/S-help): early access in EU release notes (Mar 4, 2026); roadmap page says limited to eligible customers meeting prerequisites, requested through Customer Success Manager; no extra cost stated in early-access FAQ; guests do not log into the Harvey app (access via email links, [from search summary]); each guest invite needs admin approval; guests need company-domain email; only one additional organization per Space; guest-count limits possible. Treat as [U-level]; verify with authenticated read.
- Admin roles: Space Admin role (Jun 3), internal Space admin tab for activity/membership across all internal Spaces, external collaboration governance/audit layer, Space analytics, new share modal.
- Advanced Vault controls: restrict view-only users (block downloads, duplication, visibility of review prompts) - admin-configured [I].
- SCIM (users, roles, groups from IdP) now confirmed in May brief; the security page still omits it. **MORE / resolves inv-01 discrepancy.**
- Knowledge Source admin toggles: central settings page to enable/disable sources for the team.
- Vault retention deadline email alerts; workflow admin-approval email notifications (custom workflows have an admin approval step).
- Agent Builder Admins role exists (export, governance).

## 5. Plans, pricing, packaging

### 5.1 What is public from Harvey [S]
- No pricing page, no plan tiers, no free trial or self-serve sign-up; sole call to action is "Request a Demo" (/contact-sales). Taglines imply a single enterprise motion.
- Purchase channels [S]: direct sales; Microsoft Azure Marketplace listing (announced Mar 19, 2024: https://www.harvey.ai/blog/harvey-launches-ai-powered-professional-services-platform-on-microsoft-azure) so spend can count toward Azure commitments [I]; Anthropic "Claude Marketplace" listing with "Request to buy", existing Anthropic commitments may be applied (https://claude.com/marketplace/agents-products/harvey) - NEW; Carahsoft for US public sector; FedRAMP Marketplace entry through Knox Systems. No AWS Marketplace listing found for Harvey (search result was an unrelated vendor).
- Enablement gating visible in product notes [S]: several features are "by request" or "early access/waitlist": Intake, Facts & Chronologies/Fact Graph, Contract Review Agents, Guest Accounts, Space templates, iManage two-way sync, agentic DMS search (contact Harvey to enable), Agent Builder (enabled via customer success, per inv-01 snippet). These are feature flags per workspace, not published tiers.
- Packaging inclusions [S]: Italian legal content is included at no extra cost in Assistant, Vault, Workflows, Word and Agents (inv-01). Lexis content (Ask LexisNexis, Shepard's) is used by the Motion to Dismiss workflow, which requires Ask LexisNexis or Lexis+ with Protégé - i.e., a partner-content entitlement is a prerequisite (inv-01). Harvey says firms can buy the Lexis integration without an existing Lexis subscription (spokesperson quote, Artificial Lawyer, Jul 2025).
- Cost tracking: Harvey II ties usage and cost to a matter/Space - an internal chargeback/metering capability [S].
- Usage/limits that vary by tier: none published. Documented numeric limits (not tiered): 500 MB per file; 100,000 files / 100 GB per vault and 10,000 files per thread (inv-01 snippet); 10,000 files per review table (industry FAQs).

### 5.2 Third-party estimates (all [3P], unverified, contradictory)
- Per seat: about $1,000-$1,200/month widely cited; up to $2,000-$2,500 with Lexis bundle or financial-sector quotes; one source claims $100-$200/user/month for 200+ seat Am Law deployments; CostBench lists "Harvey for Professionals" at ~$500/seat/month for mid-market and in-house, and an Enterprise tier for AmLaw 200 with custom deployment and fine-tuning ($100K-$500K+/yr). CostBench itself flags its data as unverified. (https://costbench.com/software/ai-legal-tools/harvey/ ; https://www.cloudzero.com/blog/harvey-ai-pricing ; https://bindlegal.com/resources/comparisons/harvey-pricing-2026/)
- Minimum seats: reported 20-50 (25 most common), annual to multi-year terms with auto-renew; a Reddit report of ~30 lawyers requested for a demo. Harvey disputed a seat-requirement assumption for smaller firms/in-house teams (Artificial Lawyer, Jul 2025).
- Median buyer contract about $175K/year (4 reports). Implementation/training 20-50% of first-year license (one review site).
- Usage model: several sites claim a newer pay-as-you-go, credit-metered plan; no rate card found. [U]
- Lexis add-on: speculation of 15-25% seat uplift or ~$400-600/lawyer/yr; Harvey called these assumptions "wildly off" without giving numbers.
- Reviews: G2 and Capterra have almost no reviews (e.g., G2 4.8 with 2 reviews; Gartner Peer Insights 4.6 with 6 ratings per an aggregator); no trial info. Free trial: none found.
- Inference [I]: effective model = enterprise seat licence + partner-content entitlements + optional services, with feature enablement controlled per workspace by Harvey staff. No evidence of public good/better/best tiers.

## 6. Admin and governance gating (what needs admin/Harvey enablement)

| Control | Who | Source |
|---|---|---|
| Grant Memory by role | admin | Memory page (inv-01) |
| Choose enabled connectors, users/groups, tools, tools needing human confirmation | admin | Connector Library page (inv-01) |
| Enable/disable knowledge sources | admin (probable) | Feb brief |
| Playbook workspace admin page; agent publish/edit rights | Playbook admin / Agent Builder Admin | Jun/Jul briefs; healthcare FAQ |
| Admin approval for custom workflows | admin | Mar brief |
| Org-wide Context for in-house | in-house admin | Jul brief |
| Advanced Vault view-only restrictions | admin (probable) | Jul brief |
| SCIM provisioning | IT admin | May brief |
| Guest invites need approval | admin | help snippet |
| Command Center: access/role management, adoption analytics | admin | inv-01 |
| Admin analytics dashboard with executive reporting | admin | May brief |

## 7. Security and enterprise - delta from inv-01

Sources: https://www.harvey.ai/security ; https://trust.harvey.ai ; https://www.harvey.ai/solutions/public-sector [S]
- Certifications list (trust center): SOC 2 Type 2, ISO 27001 (with Statement of Applicability), ISO 27701, ISO 42001:2023, AIUC-1, FedRAMP Class D, TX-RAMP, IRAP, GDPR, CCPA, **EU AI Act, VPAT and WCAG** (NEW items). Public sector FAQ: FedRAMP High-environment hosting via Knox; IRAP assessment completed; TX-RAMP level 2.
- Trust center documents (titles only, NEW): AI Acceptable Use, AI Governance, AI Monitoring, Access Control, Data Backups, Disk Encryption, EDR, Zero Trust, IDS/IPS, MFA, Audit Logging, Business Continuity/DR, Responsible Disclosure (implies a disclosure program, not necessarily bounty), Business Associate Addendum, DPA, HIPAA report, self-assessments CAIQ v4.0.3, SIG Core, SIG Lite, network and data-flow diagrams. Sensitive docs are behind "Get access". Subprocessor list exists in trust center (names not visible) - partially resolves inv-01 "no public subprocessor list".
- Residency: Azure-hosted; EU and Switzerland, or Australia, on request including subprocessors; US default. Regional apps US/EU/AU. Public sector: Canada and Singapore mentioned as markets.
- Retention: customer-set retention policies, deletion any time; default periods and backup deletion timelines not published. Vault emails alert on retention deadlines.
- Zero retention: Harvey requires model providers to apply ZDR and not train; platform agreement bars training on inputs/outputs/documents; optional customer-specific bespoke model (opt-in).
- Not on security page: customer-managed keys, DLP, SCIM (SCIM does exist per briefs), explicit model-provider list (but user-facing model selector shows Anthropic and OpenAI models; Tenet derives from Moonshot Kimi K3). Customer-managed keys: [U]. DLP: [U] (closest: Advanced Vault controls blocking download/duplication for view-only users).
- Governance of agents: MCP policy engine governs tool access, information flow, agent actions at runtime (releases mirror, NEW); step-level audit log; plan preview; human confirmation toggles per tool.
- Ethical walls: iManage two-way integration (early access "soon") plus Intapp; Harvey enforces but does not author walls.
- Evals/quality: Harvey LAB (Legal Agent Bench) open-sourced; >1,200 long-horizon tasks across 24 practice areas; LAB Contracts 500 tasks (50-task official hold-out). Results are Harvey-run. See section 9. Earlier benchmark brand (BigLaw Bench) not re-verified.

## 8. Customer/case detail used only for feature usage
- Bridgewater: trading-agreement term extraction 96% accuracy (vendor claim, inv-01).
- Energy and telecom FAQs describe review-table usage at 10,000-file scale; licensing-rights extraction; claims chronology after storms.
- No further feature-specific case study content found beyond inv-01; names omitted per brief.

## 9. Harvey Tenet and LAB - NEW
Sources: https://harvey.ai/blog/post-training-update-harvey-tenet ; Fireworks blog (post-training Kimi K3 with Harvey) [S/3P]
- Tenet = first in-house post-trained model on open-weight Kimi K3 base, trained with Fireworks using asynchronous reinforcement learning on synthetic, public legal, and human-expert data; Harvey says no customer data used.
- Reported: LAB all-pass 19.7% vs 10.8% base; LAB Contracts 11.3% vs 9.3% (Harvey runs; no public leaderboard); cost per LAB task about $5.92 vs $5.62.
- Status: research preview; no weights, model card, API or release date. Harvey says tool-like capabilities (M&A diligence, Review Table, Firm Knowledge) run as tools/sub-agents the model routes to, to be brought into product over time. Customer availability/gating: [U].
- Harvey II page says organizations may later partner with Harvey on specialized models from their own work (premium/custom model direction; no detail) [S].

## 10. Items for Edura Legal (inferred requirements, labeled [I])
- Per-matter Space with permissions, walls, cost attribution; agent task assignment between humans and agents.
- Review tables with up to 10k files, conditional/manual/file-context columns, cell comments, notifications, sync, export.
- Playbook lifecycle: build via interview/agent, out-of-scope flags, drift recommendations, admin catalog, publish roles.
- Email-native intake and Claude-style embedded intake via MCP.
- Feature flags per workspace (to mimic enterprise-by-request gating) and role-based entitlements (Memory, connectors, agents, knowledge sources).
- Model selector, ZDR statement, region-pinned deployments, SCIM, audit export.

## 11. Source URLs read in this refresh
Harvey: /, /security, /solutions/litigation, /transactional, /in-house, /innovation, /healthcare-life-sciences, /energy-utilities, /technology, /media-entertainment-telecom, /public-sector; /blog/introducing-harvey-ii, post-training-update-harvey-tenet, contract-review-agents-in-harvey, forum-chicago-product-announcements, harvey-connector-library, harvey-intake-claude-for-legal-artifact, the-brief-february/march/may/july-2026; trust.harvey.ai (summary only).
Third party: costbench.com/software/ai-legal-tools/harvey/ ; artificiallawyer.com/2025/06/30/harvey-lexisnexis-the-potential-pricing-impact/ ; claude.com/marketplace/agents-products/harvey ; releases.sh/harvey/overview.md ; search aggregates (cloudzero, bindlegal, vaquill, fast.io, eesel, legalfly) for price estimates.
Unreadable/gated: help.harvey.ai articles (login), /solutions/mid-size-firms (404), /blog/harvey-ii-tenet (404).
