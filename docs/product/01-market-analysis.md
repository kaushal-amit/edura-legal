# Edura Legal: Market analysis and beachhead (M1)

Date: 2026-11-13. Author: business-analyst research pass M1. Scope: the 2026 legal-AI market beyond Harvey, buyer criteria, where Edura can win, the gaps that matter commercially, and the KPIs to instrument.

Inputs read: `docs/11-final-review.md`, `docs/09-feature-parity.md` (skimmed), `docs/research/10-harvey-refresh-2026-11.md`, `README.md`, and code checks with grep (paths cited inline).

**Evidence labels.** [S] stated by the vendor or a primary report. [3P] third-party estimate, often from a competitor's or aggregator's blog, so unverified. [I] our inference. [U] unknown. Price figures for almost every vendor are [3P]: almost no one publishes a rate card.

---

## 0. Decision summary

- **Recommended beachhead: in-house legal teams of 2–25 lawyers at mid-market companies (about 200–5,000 employees), starting in the EU and UK, with priority for regulated sectors.** These are fintech, insurance, health, energy and SaaS companies that sell into the EU.
  - Edura already has most of the in-house job: intake portal and triage, contract playbook review and redlines, an obligations register, matters, horizon scanning on EU sources (Watch), and Spaces for business stakeholders and outside counsel.
  - In-house teams do not depend on the billable hour, time capture or a practice-management system. Those are Edura's biggest integration holes for law firms.
- **Adjacent second wedge (6–12 months): EU and UK boutique and mid-size firms of 10–150 lawyers.** Only after time capture, a practice-management connector and at least one enterprise DMS exist.
- **Do not lead with:**
  - **Solo and small US firms.** Clio owns that workflow and bundles AI into it.
  - **AmLaw and Magic Circle firms.** Harvey and Legora hold this segment, and it needs iManage, NetDocuments, Intapp and Aderant/Elite, plus licensed content.
  - **Plaintiff personal injury.** EvenUp and Eve have built vertical products for it.
- **The top commercial gaps for this beachhead** are listed in section 4.
  - The first three: a trust package (attestation, a real subprocessor list, a trust center), guided activation, and self-serve conversion. Self-serve conversion means Stripe tested live and packaging fitted to in-house teams.
  - Time capture and practice-management integration rank first for any law-firm segment.

---

## 1. Segment map and where Edura can win

### 1.1 Segments in 2026

| Segment | Who leads | How they buy | What they need first | Fit for Edura today |
|---|---|---|---|---|
| **BigLaw** (AmLaw 200, UK top 50, large EU firms) | Harvey, Legora; CoCounsel and Lexis+ with Protégé for research | Enterprise sales, firm-wide deals, 1–3 year terms, long security reviews | iManage/NetDocuments, Intapp walls and time, Aderant/Elite, licensed research content, residency, SOC 2/ISO | **Poor.** The required integrations need partner programmes (`docs/11-final-review.md` §1, out of scope). There is no licensed content, and the sales motion is heavy. |
| **Mid-size firms** (15–150 lawyers) | Harvey (claims 900+ mid-size customers), Legora (boutique and mid-size page), CoCounsel, Lexis+ with Protégé, Clio Work | Sales-led with shorter cycles; increasingly bought on price | DMS (iManage, NetDocuments, SharePoint), time capture, practice management or billing (Clio, Aderant, Elite, Actionstep, PracticePanther, and in the EU DATEV or local systems), Word | **Partial.** Product depth is close to Harvey (`docs/09`). No time capture, no practice-management or billing integration, and only SharePoint and Drive for DMS. |
| **Small firms and solos** | Clio (Manage AI, Clio Work, Vincent), Lexis online store, CoCounsel, Spellbook (contracts), consumer ChatGPT and Claude | Self-serve or light-touch; monthly | Integration with the practice-management system already in use, a low price, research content | **Weak.** Clio is the system of record and is bundling AI. Edura has no Clio connector and no licensed case law outside CourtListener. |
| **In-house legal** (GC teams) | Legora (40%+ of new business in Q3 2026 [3P/S via Sacra]), GC AI (2,000+ teams, self-serve entry), Luminance, Spellbook, Ironclad (CLM agents), Harvey | Mixed: self-serve land (GC AI) and sales expansion; legal ops is often the buyer | Contract review and playbooks, intake or "front door", Word, Outlook, Slack, Teams, e-signature or CLM, regulatory tracking, value reporting (outside counsel spend) | **Strong.** Intake portal, playbooks, redlines, obligations, Watch, Spaces, Slack and Teams bots, Word and Outlook add-ins, Insights ROI. Gaps: e-signature or CLM connectors, trust attestation, onboarding. |
| **Legal ops / CLM buyers** | Ironclad, Luminance, Spellbook ("Autonomous Contract Management") | Sales-led; contract-volume pricing | Repository, approvals, e-signature, Salesforce, ERP | **Partial.** Strong review and obligations, but no repository-grade CLM, e-signature or CRM integration. |
| **Plaintiff / personal injury** | EvenUp ($2B+ valuation), Eve ($1B), Supio | Vertical SaaS, often per case | Medical-record chronologies, demand letters, case-management integrations (Filevine, Litify) | **Poor.** Chronologies exist, but there are no medical-record or demand workflows and no case-management connectors. |

### 1.2 Ideal customer profile options

| Option | ICP | Why it could work | Why it might not |
|---|---|---|---|
| **A. EU and UK in-house teams in regulated mid-market companies (recommended)** | 2–25 lawyers; GC plus legal ops; Microsoft 365 shop; EU data-residency requirement; 200+ contracts a year; no CLM yet or a weak one | The product covers intake → triage → contract review → obligations → regulatory watch end to end. EU sources (EUR-Lex, legislation.gov.uk), six UI languages, `eu`/`uk` regions (`packages/shared/src/modules/security.ts:5`), self-host or Bedrock options, and a transparent price list. No billable-hour integration is needed. | GC AI, Luminance and Legora sell here. In-house buyers expect e-signature or CLM links. The trust attestation is missing. |
| **B. EU and UK boutique and mid-size firms (10–150 lawyers)** | Corporate, commercial or regulatory practices; SharePoint or NetDocuments; Clio, Actionstep or local practice-management systems | Harvey and Legora prices (about $300–$2,000 a seat a month [3P]) leave room under them. Firms in Europe value residency, and Sacra notes residency helped Legora win [3P]. | Firms judge AI on billable capture and DMS. Edura has neither. Harvey is pushing into the mid-market directly. |
| **C. Small firms on Clio** | 1–15 lawyers on Clio Manage | A large market that self-serves; Edura's Team plan is $49 a seat (`packages/db/drizzle/0010_phase11.sql:262`) | Clio Work at about $199 is native to the system of record, and Clio bought vLex. Edura would need a Clio integration on day one and would compete on price with the platform owner. |
| **D. Legal-ops-led contract operations** | High-volume commercial contracting (procurement, sales) | Grids, playbooks, the precedent bank and obligations are strong | This is CLM territory (Ironclad, Luminance). It needs a repository, e-signature and Salesforce. |

### 1.3 Recommended beachhead and reasoning

**Beachhead: Option A. EU and UK in-house legal teams of 2–25 lawyers in regulated mid-market companies.**

1. **Product fit is already high, and it is the hardest part to copy.**
   - Edura's in-house loop exists in code: the intake portal, routing and AI triage (`apps/api/src/intake`), playbook review with exact clauses and Word tracked changes (`apps/api/src/contracts`), obligations, matters with templates (`apps/api/src/matters/system-templates.ts`), and Watch digests scored per user (`apps/api/src/watch`).
   - Spaces with guest accounts covers business stakeholders and outside counsel. Slack and Teams bots let the business ask Legal.
2. **No dependency on the missing law-firm integrations.**
   - Law firms judge legal AI on time capture and billing. Legora built three time-capture partnerships in 2026 (Laurel, Intapp Time, PointOne) [S] ([LawNext](https://www.lawnext.com/2026/10/legora-and-laurel-partner-to-enable-automatic-time-capture-will-later-develop-measures-of-legoras-value-to-firms.html); [Legora/Intapp](https://legora.com/newsroom/legora-and-intapp-integrate-to-deliver-governed-ai-and-ai-driven-time-capture-for-lawyers); [Legora/PointOne](https://legora.com/newsroom/pointone-and-legora-partner-to-automate-time-entry-for-work-in-legora-and-measure-its-value)).
   - In-house teams measure outside-counsel spend and turnaround instead.
3. **Demand is moving there.**
   - Over 40% of Legora's new business in Q3 2026 came from in-house teams ([Sacra](https://sacra.com/c/legora/)) [3P, citing the company].
   - GC AI reached 2,000+ in-house teams with a self-serve entry point ([Sacra](https://sacra.com/c/gc-ai/); [gc.ai/llms.txt](https://gc.ai/llms.txt)) [S/3P].
4. **Europe favours what Edura already has.**
   - Residency is often the gating criterion for European buyers [3P] ([Sacra](https://sacra.com/chat/h/a9637d18-abb1-4158-a0cf-23dab759c258/)).
   - EU regulatory change (the AI Act, DORA, NIS2, GDPR enforcement) feeds Watch, which uses EU sources.
   - Edura can deploy regionally or self-hosted, including air-gapped OCR (`docs/11-final-review.md` §3), and runs on Bedrock (`LLM_PROVIDER=bedrock`).
5. **Self-serve is credible.** Edura has public pricing, a 14-day trial, versioned plans and credits (`packages/db/drizzle/0010_phase11.sql:259–268`). Most incumbents sell only through demos.

**Risks to watch:**
- Foundation-model vendors are entering legal directly. Anthropic shipped a legal plugin in February 2026 and 12 practice plugins plus 20+ connectors in May 2026 ([LawNext](https://lawnext.com/2026/05/anthropic-goes-all-in-on-legal-releasing-more-than-20-connectors-and-12-practice-area-plugins-for-claude.html)). Edura's defence is the system-of-work layer (matters, intake, playbooks, audit, governance) plus the hosted MCP server, so Edura can sit inside those assistants instead of competing with them.
- GC AI's price anchor of about $500 a seat a month [3P] is far above Edura's $89 Business list price. See section 4, gap 3.

---

## 2. Competitor table

All prices are [3P] unless marked otherwise. "Distribution" means how the vendor sells.

| Vendor | Target segment | Headline capabilities (2026) | Packaging and price signals | Distribution | Differentiators | Praise / complaints (evidence quality) |
|---|---|---|---|---|---|---|
| **Harvey** | BigLaw → mid-size (15–150 lawyers) → in-house | Assistant, Vault, review tables, agents and workflows, Spaces, Command Center, hosted MCP | No public pricing. Seat-based by choice (MLex, Aug 2026). Estimates range from $100 to $1,500+ a seat a month, with 20–50 seat minimums and 1–3 year terms (`docs/research/10` §2.1) | Sales only; Azure and Claude marketplaces; PwC co-sell | Brand, scale (about $300M ARR, $11B valuation reported [3P]), partner content (Lexis), Intapp and DeepJudge partnerships; with Lumio (Jul 2026), an economic-impact framework ([Harvey](https://www.harvey.ai/en-US/blog/harvey-and-lumio-partner-to-help-law-firms-measure-ais-economic-impact)) | Very few public reviews (2 on G2 [3P]). Recurring criticism: price, long terms, "wrapper" claims ([vaquill](https://www.vaquill.ai/blog/harvey-ai-review-honest-assessment)) [3P, low quality] |
| **Legora** | BigLaw, mid-size and boutique; in-house is now 40%+ of new business | Collaborative workspace, tabular review, Word add-in with tracked changes and citations, agents, "Portal" (white-label client space), 30+ integrations | No public pricing. ACV about $95K [3P Sacra]. $300–$800 a seat a month estimated [3P vaquill] | Enterprise land-and-expand | **Integration ecosystem**: iManage, Intapp Walls, iManage Security Policy Manager, time capture (Laurel, Intapp, PointOne) ([legora.com/integrations](https://legora.com/integrations)). $550M Series E at $8.8B (Oct 2026) [S] ([press](https://legora.com/newsroom/legora-raises-550-million-series-e-at-8.8-billion-valuation-to-accelerate-growth)) | Praised for collaboration and UX; 2,100 customers and about 130K monthly lawyer users [3P Sacra]. Complaints are not well documented publicly [U] |
| **Thomson Reuters CoCounsel Legal** | AmLaw 100 to small firms, corporate legal, government | Next-gen agentic release (GA Aug 20, 2026): Westlaw Brief Builder, Workspaces, tabular analysis (10,000 documents and 100 questions), Deep Research "Verify" for authority, Drafting Agent in Word, an MCP into Claude, built on the Claude Agent SDK [S] ([TR press](https://www.thomsonreuters.com/en/press-releases/2026/august/thomson-reuters-launches-next-generation-of-cocounsel-legal-the-ai-ecosystem-built-for-legal-professionals)) | Usually bundled with Westlaw. Estimates conflict: $104–$639 a user a month, about $428 for a single attorney, from $1,695 a month for in-house [3P] ([usagepricing](https://www.usagepricing.com/blueprint/cocounsel)) | Sales plus online buying for small firms | **Westlaw and Practical Law content**, citator-grade verification, "fiduciary-grade" trust branding | G2 4.8 on about 100 reviews [3P]. Rollouts are training-heavy: Womble Bond Dickinson ran 35 training sessions ([TR](https://www.thomsonreuters.com/en-us/posts/innovation/from-access-to-habit-how-womble-bond-dickinson-made-ai-part-of-every-lawyers-day/)) |
| **LexisNexis Lexis+ with Protégé** | All firm sizes, in-house | Renamed and GA on Feb 24, 2026, with 300+ prebuilt workflows and a no-code builder. May 2026 added agentic drafting, workflow planning, shared workrooms and a "General AI" mode [3P] | Not published. Estimates of $125–$275 a user a month as an add-on, or a median of about $14.4K a year [3P] ([vaquill](https://www.vaquill.ai/blog/lexis-plus-ai-pricing); [costbench](https://costbench.com/software/ai-legal-tools/lexis-plus-ai/)) | Sales; firms of 1–3 lawyers can buy online with a 2-day trial [3P summary of the vendor page; fetch failed] | Lexis content and Shepard's, plus Harvey's licensed Lexis content partnership | Reviews say quote-based pricing is poor value for firms under about 15 lawyers [3P] |
| **Spellbook** | Transactional lawyers in small and mid firms; in-house | Contract review and drafting in Word; "Associate" agent; Google Docs add-in (Jul 2026); AI document editor (Aug 2026); "Autonomous Contract Management" in early access (Jun 30, 2026) [S] ([Spellbook blog](https://spellbook.com/blog/spellbooks-september-product-spotlight); [NatLawReview](https://natlawreview.com/press-releases/spellbook-launches-autonomous-contract-management-first-ai-system-powers)) | Custom, per seat. About $179 a seat a month mid-tier, or $3K–$6K a seat a year; reported 6-month minimum [3P] ([hyperstart](https://www.hyperstart.com/blog/spellbook-pricing/)) | Free trial with sales assist; Canadian Bar Association partnership (Mar 2026) | Word-native, very fast time-to-value, 4,400+ legal teams claimed [S] | Praised for speed. Formatting inconsistencies and price rises reported [3P] |
| **Luminance** | In-house (procurement and commercial), plus firms | "Legal-grade" AI agents for drafting, autonomous negotiation (Mar 2026), compliance and investigations; own model, "Luna Crescent" (Jun 2026) [3P] | Not published | Enterprise sales | Business users get contract answers without going through Legal (Cryptomathic case study [3P]); UK and EU presence | Revenue about $60M in 2025 [3P Sacra]; no reliable complaint data [U] |
| **Ironclad** | Enterprise in-house and legal ops (CLM) | Contract Review Agent (renamed from Jurist, Oct 8, 2026), Ironclad Agent, Word add-in [3P] | CLM platform $15K–$120K+ a year; AI tier $50K–$200K a year on top; reported overage of $5–$10 per contract [3P] ([spellbook](https://spellbook.com/learn/ironclad-pricing), a competitor) | Enterprise sales | System of record for contracts; over $200M ARR [S] ([Ironclad](https://ironcladapp.com/news/ironclad-surpasses-200-million-in-annual-recurring-revenue)) | Reviews cite implementation effort and AI priced as an extra [3P] |
| **Clio** (Manage AI / Duo, Clio Work, Vincent) | Solo, small and mid firms (Clio Operate for larger firms) | Clio Work: agentic workspace over 1B+ documents (the vLex corpus, 110+ jurisdictions) plus matter context; sold standalone without Clio Manage since Apr 2026 [S] ([LawNext](https://www.lawnext.com/2026/04/clio-work-clios-ai-workspace-is-now-available-to-solo-and-smaller-law-firms-as-a-standalone-product.html)) | Clio Work launched at $199 a user a month; Manage AI about $39–$59 [3P, conflicting]; most tiers no longer published | Self-serve plus sales; Harbor partnership for large firms (Aug 2026); Vincent in Perplexity through MCP (Jun 2026) [S] ([Clio](https://www.clio.com/about/press/clio-harbor-global-partnership/)) | **Owns the system of record** (time, billing, matters) and now research (vLex) | "Fastest-adopted product" claimed [S]. Clio's own research: small firms use AI but revenue lags (<33% grew revenue) [S] ([Clio](https://www.clio.com/about/press/2026-solo-small-firm-report/)) |
| **Robin AI** (now "Robin by Scissero") | Was: in-house contract review | Contract review, plus a managed-services arm | n/a | n/a | **Cautionary tale:** a failed fundraise led to a distressed sale of the services arm to Scissero (Dec 2025); about 18 staff, including the CTO, went to Microsoft; ownership of the platform is unclear [3P] ([Legal Technology](https://legaltechnology.com/scisseros-acquisition-of-robin-ai-the-combined-offering-fits-hand-in-glove/)) | Lesson: a contract-review point solution with a services-heavy model did not survive commoditisation [I] |
| **EvenUp / Eve** | Plaintiff firms (personal injury, employment) | Demand letters, medical chronologies, case prep; Eve: plaintiff case workflows | EvenUp raised $150M at a $2B+ valuation (Oct 2025); Eve raised $103M at $1B (Sep 2025) [S/3P] ([LawNext](https://www.lawnext.com/2025/10/evenup-ai-platform-for-personal-injury-lawyers-raises-150m-at-2b-valuation.html)) | Vertical sales | Outcome-linked value ("damages claimed"), deep vertical data | Not a target for Edura |
| **GC AI** (notable entrant) | In-house only | Legal Q&A, contract review, research, drafting for GCs | About $500 a seat a month for an individual; Team tiers annual; enterprise tiers through sales [3P] ([Sacra](https://sacra.com/c/gc-ai/)) | **Self-serve entry** plus sales | In-house focus, a self-serve land; $60M Series B at a $555M valuation (Nov 2025) [S] ([BusinessWire](https://www.businesswire.com/news/home/20251107988263/en/GC-AI-Raises-%252460-Million-Series-B-to-Give-Every-Company-a-Legal-Advantage)) | Company-run study: 14% lower outside-counsel spend [S, self-reported] |
| **Anthropic Claude for legal** (new class of entrant) | Everyone, through Claude Cowork and enterprise plans | Legal plugin (Feb 2026); 12 practice plugins and 20+ connectors, including TR, Harvey, Box, Everlaw and DocuSign (May 2026) [S] ([LawNext](https://lawnext.com/2026/05/anthropic-goes-all-in-on-legal-releasing-more-than-20-connectors-and-12-practice-area-plugins-for-claude.html)) | Part of Claude plans | Self-serve and enterprise | A general assistant with legal skills; incumbents now ship inside it (CoCounsel MCP, Harvey MCP) | Firms are cautious; some see it as a capability showcase [3P] |
| Other 2026 entrants (watch list) | Varied | Crosby (AI-native law firm; $60M Series B, Apr 2026), Norm AI (compliance agents; $1.2B valuation), Billables AI (operational intelligence and time for firms; $10.2M Series A), Newcode (Nordics), Noxtua and Doctrine (EU "sovereign" legal AI) [3P] ([tracker](https://www.thefashionlaw.com/a-running-timeline-of-legal-tech-funding-and-ma-tfl/); [Billables](https://pulse2.com/billables-ai-raises-10-2-million-series-a-to-expand-ai-powered-operational-intelligence-platform-for-law-firms/); [Noxtua](https://academy.noxtua.com/posts/2026-trends-legal-ai)) | | | European sovereignty is becoming a positioning theme, which competes with Edura's EU story | |

**Market patterns that matter for Edura:**

1. **Integrations are the moat at the top of the market.**
   - Legora and Harvey compete on DMS, walls and time-capture partnerships, not only on model quality.
   - CoCounsel and Lexis compete on content.
   - Edura cannot win at the top on either. It must pick a segment where its workflow depth counts more.
2. **Time capture became table stakes for law firms in 2026.** AI work that disappears from timesheets is a real revenue leak for firms, and Legora signed three partners to close it.
3. **Value measurement is unsolved.**
   - Only 18% of organisations track AI ROI ([TR AI in Professional Services 2026](https://www.thomsonreuters.com/en-us/posts/technology/ai-in-professional-services-report-2026)) [S].
   - Harvey (with Lumio) and Legora (with Laurel) are both building value frameworks.
   - A vendor that ships a credible value report wins renewals.
4. **Self-serve legal AI is rare and is working at the low end and in-house** (GC AI, Clio, Spellbook trials, Lexis online for 1–3 lawyers).
5. **Prices are high and opaque.** Most vendors are $150–$1,500 a seat a month [3P]. Edura's public list prices of $49, $89 and $139 sit far below that (see gap 3).

---

## 3. Buyer criteria in 2026 and how Edura scores

Sources for the criteria:
- The 8am 2026 report: barriers are data security (46%), ethics (42%) and trust in results (39%) [S] ([LawNext](https://www.lawnext.com/2026/03/ai-adoption-among-legal-professionals-has-more-than-doubled-in-a-year-new-8am-report-finds-but-firms-lag-far-behind-individual-practitioners.html)).
- The TR 2026 report [S].
- Vendor-security checklists: questionnaires, independent audits, no training on client data, a subprocessor list, residency, exit and deletion [3P] ([LeanLaw](https://www.leanlaw.co/blog/data-security-questions-to-ask-any-legal-ai-vendor/); [Law Society of Ireland tool](https://www.lawsociety.ie/globalassets/documents/practice-essentials/ai-vendor-assessment-tool.pdf)).
- Clio mid-sized report: 86% adoption; recommends legal-specific AI and cloud integration [S] ([Clio](https://www.clio.com/en-gb/resources/legal-trends/2026-mid-sized-law-firms-report/)).

Score: **Strong** (shipped and tested), **Partial** (exists with limits, or only for some segments), **Missing**.

| # | Buyer criterion | Weight for the in-house beachhead | Weight for firms | Edura today | Evidence |
|---|---|---|---|---|---|
| 1 | **Independent security attestation** (SOC 2 Type II, ISO 27001, optionally ISO 42001), trust center, pen-test letter | Critical | Critical | **Missing** | No attestation; the subprocessor list and legal pages are "templates to be reviewed by counsel" (`docs/11-final-review.md` §3). This is organisational work, not code. |
| 2 | Data controls: no training on customer data, retention, deletion, CMK, DLP, SIEM, audit log | Critical | Critical | **Strong** (controls) / **Partial** (contract terms) | `apps/web/src/content/legal.ts:10` ("We do not use Customer Content to train models"); CMK, DLP and SIEM in `README.md`; model-provider zero retention is a "[Confirm …]" placeholder in `legal.ts:54` |
| 3 | Data residency, sovereign or self-hosted options | High (EU) | High (EU) | **Strong** (code) / **Partial** (ops) | Regions `us`, `eu`, `uk`, `au` (`packages/shared/src/modules/security.ts:5`); Helm and EC2 scripts not yet run on a real cluster (`docs/11` §3); Bedrock option |
| 4 | Citations and hallucination controls (exact quotes, verification, citator) | High | Critical | **Strong** / **Partial** | Every claim cited, verbatim quotes, cite check with treatment classification (`README.md`); eval harness (`(app)/quality`). Limits: US case law only through CourtListener; no licensed citator; **no per-answer user feedback captured** (no feedback or rating table in `packages/db/src`) |
| 5 | Microsoft 365: Word, Outlook, SharePoint, Teams | Critical | Critical | **Strong** / **Partial** | Word and Outlook add-ins with tracked changes, SharePoint sync, Teams bot (`README.md`); tested against simulated services only (`docs/11` §3). No Copilot or Teams chat search (out of scope) |
| 6 | DMS: iManage, NetDocuments | Low (in-house mostly uses SharePoint) | Critical (mid and large firms) | **Missing** | Out of scope because they need partner programmes (`docs/11` §1) |
| 7 | Practice management and billing: Clio, Aderant, Elite 3E, Intapp, Actionstep | n/a | Critical | **Missing** (foundation only) | `client_matters` exist, with an API upsert for billing-system sync (`apps/api/src/public-api/v1-p11.controller.ts`) and cost attribution in `usage_events.client_matter_id` (`packages/db/src/schema.ts:385`); grep finds no Clio, Aderant or Elite connector |
| 8 | Time capture and e-billing (draft time entries, LEDES/UTBMS codes) | n/a | High (critical for firms that bill hours) | **Missing** | grep for `time_entr`, `timekeep`, `LEDES` and `UTBMS` returns 0 files |
| 9 | CLM, e-signature, business systems (DocuSign, Ironclad, Salesforce, Jira or ServiceNow for intake) | High | Medium | **Missing** / **Partial** | No DocuSign or CRM connector. Custom MCP connectors are a generic workaround (`apps/api/src/connectors`). The obligations register and precedent bank exist |
| 10 | Workflow depth (playbooks, review grids, agents, intake) | Critical | High | **Strong** | 193 of 202 Harvey capabilities implemented (`docs/11` §1) |
| 11 | Client and stakeholder collaboration | High (business users) | High (clients) | **Strong** / **Partial** | Spaces with guests and two-sided approval; public intake portal (`README.md`). No white-label client portal of the kind Legora sells as "Portal" |
| 12 | Governance: SSO, SCIM, roles, ethical walls, admin controls, agent guardrails | High | Critical | **Strong** | SAML, OIDC, SCIM, MFA, walls, guardrails (`apps/api/src/guardrails-p11`) |
| 13 | Value and ROI reporting | Critical (GC to CFO) | Critical | **Partial** | Insights ROI = actions × default minutes × hourly rate (`packages/ai/src/insights/metrics.ts:166`; defaults `packages/shared/src/modules/insights.ts:56–59`). It is an estimate with no baseline, no outside-counsel spend and no turnaround metrics |
| 14 | Onboarding, training, change management | High | High | **Partial** | Academy with lesson progress (stored in Redis only: `apps/api/src/site-p11/site.controller.ts:69`), 11 help articles, 4 starter prompts (`apps/web/src/app/(app)/page.tsx:21`), 4 system matter templates. No first-run checklist, sample workspace or in-product guided first matter |
| 15 | Transparent, fitting pricing; trial; procurement-friendly terms | High | High | **Partial** | Public plans, a 14-day trial, credits, invoices; Stripe "untested against the live service" (`docs/11` §3); the order-form and DPA templates still need counsel |
| 16 | Licensed research content (Westlaw, Lexis, vLex) | Low–medium | High (litigation and research) | **Missing** (by design) | Public sources only: EUR-Lex, CourtListener, eCFR, legislation.gov.uk, SEC (`README.md`) |
| 17 | Local-language quality | High (EU) | High (EU) | **Partial** | Six UI languages, machine-translated and **not reviewed by native speakers** (`docs/11` §3) |
| 18 | Vendor viability, references, case studies | High | High | **Missing** | No customers or case studies yet; the public site has no customers page (`docs/research/10` §3) |

---

## 4. Product gaps that matter commercially (ranked)

Ranking is for the recommended in-house beachhead, judged by revenue and adoption impact. A second column gives the rank for the law-firm wedge so the roadmap can serve both.

| Rank (in-house) | Rank (firms) | Gap | Why it matters commercially | What "done" looks like (product, not engineering) | Effort / dependency |
|---|---|---|---|---|---|
| **1** | 2 | **Trust package** | Security is the top adoption barrier (46%, 8am 2026). Buyers drop vendors that cannot answer the questionnaire or show an audit. Without this, no deal passes procurement. | SOC 2 Type II (start Type I now), ISO 27001 roadmap, a public trust center (controls, subprocessors, pen-test summary, DPA, model-provider zero retention confirmed), a security questionnaire pack (CAIQ or SIG Lite), and a "where your data goes" page per feature, reusing the preview and optional-services disclosures | Mostly organisational, 3–9 months for SOC 2. Low code. |
| **2** | 4 | **Guided activation and onboarding** | One-off training fails, and champions with real-work onboarding succeed ([ILTACON 2026 via TRI](https://www.thomsonreuters.com/en/institute/articles/iltacon-2026-finding-ai-implementation-success); [Law Society Gazette](https://www.lawsociety.ie/gazette/top-stories/2026/april/just-6-of-firms-have-deployed-ai-at-scale/)) [3P]. Self-serve only works if users reach value in the first session. | Role-based first-run setup ("I am a GC / contracts lead / legal ops"), a checklist (upload 5 contracts → run the starter NDA playbook → open the intake portal → invite 1 colleague), a sample workspace with demo contracts, in-house starter packs (NDA, DPA, MSA and SaaS playbooks; intake request types; an EU regulatory watch profile), a "launch plan" matter template, a champion role with a weekly usage digest, and academy progress stored durably so it can be reported | Medium. Reuses matter, space and playbook templates. |
| **3** | 5 | **Self-serve conversion and packaging fit** | Self-serve is Edura's distribution edge, but Stripe has not run live, so trials cannot convert without manual invoicing. Prices of $49 to $139 a seat sit well below the in-house anchors (GC AI about $500, CoCounsel in-house from about $1,695 a month [3P]). Pricing that low can read as low trust and leaves margin unused once AI credits are counted. | Live-tested card checkout and trial-to-paid flow. A "Legal Team" in-house package at a price we are not sure of, perhaps $150–$250 a seat a month [I], with free requester and business-user seats, intake and Watch included. A firm package with a time-capture add-on later. Annual prepay discount, procurement-ready order form, and monthly-to-annual nudges | Low–medium code; the pricing needs tests with 10–20 prospects. |
| **4** | 3 | **Value-realised reporting (ROI that a GC can show a CFO)** | Only 18% of organisations track AI ROI (TR 2026). Renewals and expansion depend on proof. Harvey (with Lumio) and Legora (with Laurel) are building this. | Per-workspace value report covering: contract turnaround (intake to signature-ready), intake SLA attainment, contracts reviewed per lawyer, playbook-deviation rate, hours saved with **baseline calibration** (time a sample of tasks), outside-counsel matters avoided (a tag on matters), and a quarterly exportable report (Command Center docx and pptx exports exist) | Medium. Most of the data exists (section 5). |
| **5** | 7 | **CLM, e-signature and business-system connectors** | In-house work ends in a signature and a repository. Without DocuSign, Adobe Sign or Salesforce links, contract data is re-keyed and Edura looks like a point tool. | DocuSign (send for signature, file the executed copy back to Vault and update obligations), Salesforce (contract requests from opportunities), Jira or ServiceNow (as an intake source), and HRIS optional | Medium. Vendor developer accounts are self-serve for DocuSign and Salesforce [I]. |
| **6** | 6 | **Business-user self-service ("Ask Legal")** | Luminance sells "business staff get contract answers without Legal" [3P]. That lowers in-house workload and spreads seats into the company (free or cheap requester seats → land-and-expand). | Requester-facing answers over approved playbooks and policies with guardrails and an escalate-to-intake path, in Slack, Teams and the portal; usage reporting on deflected requests | Low–medium. Intake, guardrails and the Slack and Teams bots exist. |
| **7** | 1 | **Time capture and practice-management or billing integration** | For any law firm this is first. Legora signed Laurel, Intapp Time and PointOne in 2026. Clio owns small-firm billing. Client guidelines now restrict billing for AI work: Meta, Zscaler and UBS examples [3P] ([layer3labs](https://www.layer3labs.io/guides/ai-provisions-outside-counsel-guidelines)), so firms need AI-use disclosure on time entries. | Draft time entries from Edura activity (client-matter, narrative, duration, "AI-assisted" flag) for review and export. Connectors in order: Clio (public API) [I], then Intapp Time, Laurel, Aderant and Elite (partner programmes). LEDES/UTBMS-friendly export as a fallback | Medium for drafts and export (the `client_matters` and `usage_events` foundation exists); high for partner connectors. |
| **8** | 2 | **Enterprise DMS (iManage, NetDocuments)** | Mid and large firms will not move documents out of the DMS. In-house teams mostly use SharePoint, which Edura has. | Read, sync and save-back for iManage and NetDocuments with security-policy passthrough | Needs partner programmes (`docs/11` §1). Start the applications now because lead time is long. |
| 9 | 8 | Quality signals users can see and give | Trust in results is a 39% barrier (8am). Edura has evals but captures no per-answer feedback, and users never see verification status. | Thumbs and flags on answers with reasons feeding eval sets, and a per-answer "citations verified: n of n" badge. A dashboard tile for the share of answers flagged | Low. |
| 10 | 9 | Native-reviewed translations (DE, FR first) | EU beachhead credibility: machine-only translations of a legal UI are a visible trust hit | Paid native legal reviewers for de and fr, plus localised legal templates | Low cost, outside code. |
| 11 | 10 | Customer proof | Viability is a buying criterion; Robin AI's collapse makes buyers wary of new vendors | 3–5 design partners, published case studies with measured outcomes, and a customers page | Commercial work. |
| 12 | 11 | Licensed research content | Matters for litigators and research-heavy firms, less for in-house | Partnerships (vLex is now Clio's; consider regional publishers); in the meantime position on EU primary law and the user's own knowledge | Commercial, long lead. |

**Already strong (do not over-invest):** workflow breadth, governance, the hosted MCP server, Spaces and guests, intake, Word and Outlook add-ins. These are table stakes that Edura already exceeds for the beachhead. The next euro should go to the gaps above.

---

## 5. KPIs to instrument

Data sources in code:
- `audit_events`, with actions such as `thread.message`, `grid.run`, `contract.review`, `contract.finding_update`, `intake.request_created`, `intake.resolved`, `matter.create`, `space.invite`, `space.joined`, `auth.signup`, `auth.login`, `billing.seat_assign` and `file.upload` (grep of `apps/api/src`).
- `usage_events`: tokens, feature, tier, matter and client matter (`packages/db/src/schema.ts:373`).
- Insights metrics: `active_users`, `feature_actions`, `llm_calls`, tokens, `estimated_cost`, ROI (`packages/ai/src/insights/metrics.ts`).
- `intake_requests` with `dueAt` (`packages/db/src/schema-phase3.ts:226`).
- `contract_findings.status` with accepted and rejected values (`schema-phase2.ts:276`).
- `office_edits.status` with applied and discarded values (`schema-phase8-f.ts:44`).
- `billing_*` tables (subscriptions, credit ledger, invoices, seats).
- `eval_runs` and `guardrail_checks`.
- `assist_suggestion_uses`.
- Academy progress in Redis.

Measurability: **Now** = can be computed from existing tables with a query. **Derivable** = the raw events exist, but no metric, view or dashboard does. **New** = needs new events or fields.

### 5.1 Activation (first 14 days of a workspace or seat)

| KPI | Definition | Measurable? |
|---|---|---|
| Time to first cited answer | `auth.signup` → first `thread.message` with citations | **Derivable** (audit timestamps; the citation flag needs the message payload) |
| Time to first document value | First `file.upload` → first `contract.review` or `grid.run` | **Derivable** |
| Activation rate (workspace) | Share of new workspaces reaching ≥3 of these in 14 days: 5 files uploaded, 1 playbook review, 1 intake request, 1 invited member who joined, 1 Watch profile | **Derivable** (all from audit actions) |
| Invite acceptance | Invitations accepted in 7 days ÷ sent (`invitations`, `space.joined`) | **Now** |
| Seat activation | Assigned seats with ≥1 feature action in 14 days (`billing.seat_assign` plus audit) | **Derivable** |
| Onboarding checklist completion | Steps done ÷ steps | **New** (no checklist yet) |
| Academy completion | Lessons per user | **Partial**: Redis only, not joinable for cohorts. Move to Postgres |

### 5.2 Engagement

| KPI | Definition | Measurable? |
|---|---|---|
| WAU/MAU and DAU/WAU | Distinct users with a tracked action | **Now** (Insights `active_users`) |
| Feature breadth | Distinct features used per active user per week (assist, grid, workflow, agent, contract, matter, watch) | **Derivable** (Insights groups by feature; per-user breadth is not computed) |
| Actions per active user | `feature_actions` ÷ active users | **Now** |
| Intake adoption | Requests per month by channel (portal, email, Slack, Teams); share of business requesters returning | **Now** / **Derivable** |
| Agent and workflow runs | Runs and completion rate (`agent.complete` vs `agent.plan`) | **Now** |
| Add-in usage | Word and Outlook sessions, edits applied ÷ proposed (`office_edits.status`) | **Now** (apply rate); sessions **New** |
| Hosted MCP usage | Tool calls per connected assistant | **Now** (audit records MCP tool calls, per `README.md`) |

### 5.3 Retention and commercial

| KPI | Definition | Measurable? |
|---|---|---|
| Seat retention by cohort | Week-4, week-12 and week-26 retention of activated users | **Derivable** (no cohort view) |
| Logo retention and net revenue retention | From subscriptions and invoices | **Derivable** (`billing_subscriptions`, `billing_invoices`) |
| Trial → paid conversion and time to convert | Trial subscriptions converted | **Now** (billing lifecycle) |
| Seat utilisation | Active ÷ paid seats; inactive-seat list | **Derivable** |
| Credit consumption vs. pool; overage revenue | Credit ledger | **Now** |
| Expansion signals | Seats added; requester-to-seat upgrades; add-ons bought | **Now** / **Derivable** |
| Gross margin per workspace | Revenue − model cost (`estimated_cost`; on Bedrock it is an estimate at Anthropic prices, `docs/11` §3) | **Derivable** (estimate) |

### 5.4 Value realised (the renewal story)

| KPI | Definition | Measurable? |
|---|---|---|
| Estimated hours saved and value | Actions × minutes per action × rate | **Now**, but only an estimate with default minutes (`insights.ts:56–59`). Add per-workspace calibration from timed samples (**New**) |
| Contract turnaround | `contract.create` → final `contract.status` (or signature, once e-signature exists) | **Derivable** (signature **New**) |
| Intake SLA attainment and cycle time | Resolved before `dueAt`; created → resolved median | **Now** / **Derivable** |
| Playbook acceptance rate | Findings accepted ÷ (accepted + rejected) | **Now** (`contract_findings.status`) |
| Requests deflected by self-service | Business questions answered without an intake ticket | **New** |
| Outside-counsel spend avoided | Matters tagged "kept in-house" × average outside-counsel cost | **New** (needs a matter field plus customer input) |
| Billable time captured (firm wedge) | Draft time entries accepted and their value | **New** (needs time capture) |
| Matter cost attribution | AI cost by matter or client matter | **Now** (`usage_events.matter_id`, `client_matter_id`) |

### 5.5 Trust and quality

| KPI | Definition | Measurable? |
|---|---|---|
| Eval scores and regressions | Golden-set scores per release | **Now** (`eval_runs`, the quality dashboard) |
| Guardrail interventions | Checks failed or blocked per 1,000 agent steps | **Now** (`guardrail_checks`) |
| DLP events | Warn, redact or block counts | **Now** (DLP policies and audit; exact action names not verified [U]) |
| Answer feedback rate and negative share | Thumbs or flags per 100 answers | **New** (no feedback table) |
| Citation verification rate | Share of citations that resolve to an exact source quote | **Derivable** if verification results are stored per message [U]; otherwise **New** |

**Instrumentation priorities:**
1. A single `product_events` view (or materialised daily roll-up) over `audit_events` and `usage_events` with workspace, user, feature, day and the first occurrence of each milestone.
2. Activation and cohort-retention dashboards in Insights, for the operator, not only for customer admins.
3. Answer feedback.
4. Academy progress in Postgres.
5. Value-report fields (baseline minutes, the "kept in-house" flag, signature date).

---

## 6. Uncertainties and open questions

- Nearly all competitor prices are third-party estimates, often from competitors' blogs (vaquill, spellbook.com, gc.ai, hyperstart). Do not use them in external material.
- Legora's figures (2,100 customers, 40%+ in-house new business, $200M ARR) come through Sacra and conflict with FT-based figures of about $100M ARR [3P].
- The CoCounsel and Lexis+ with Protégé small-firm buying paths were not fully verified: the LexisNexis small-firm page could not be fetched.
- How Clio Work, Manage AI and Duo relate is unclear, and the current Clio Work price is not published [3P].
- Robin AI's platform ownership after December 2025 is unconfirmed [3P].
- European adoption figures are mostly second-hand. The Legaltech Hub–Lexpo 2026 survey should be read in the original before it is quoted.
- The in-house price point ($150–$250 a seat a month) is an inference to be tested with prospects, not a recommendation to publish.
- Whether Clio's API allows a production integration without partner approval was not verified [I].

## 7. Sources (main)

- Legora: [Series E press](https://legora.com/newsroom/legora-raises-550-million-series-e-at-8.8-billion-valuation-to-accelerate-growth); [integrations](https://legora.com/integrations); [Laurel (LawNext)](https://www.lawnext.com/2026/10/legora-and-laurel-partner-to-enable-automatic-time-capture-will-later-develop-measures-of-legoras-value-to-firms.html); [Intapp](https://legora.com/newsroom/legora-and-intapp-integrate-to-deliver-governed-ai-and-ai-driven-time-capture-for-lawyers); [PointOne](https://legora.com/newsroom/pointone-and-legora-partner-to-automate-time-entry-for-work-in-legora-and-measure-its-value); [Sacra](https://sacra.com/c/legora/)
- Harvey: [mid-sized firms](https://harvey.ai/solutions/mid-sized-firms); [Lumio](https://www.harvey.ai/en-US/blog/harvey-and-lumio-partner-to-help-law-firms-measure-ais-economic-impact); `docs/research/10-harvey-refresh-2026-11.md`
- Thomson Reuters: [CoCounsel Legal next-gen press release](https://www.thomsonreuters.com/en/press-releases/2026/august/thomson-reuters-launches-next-generation-of-cocounsel-legal-the-ai-ecosystem-built-for-legal-professionals); [AI in Professional Services 2026](https://www.thomsonreuters.com/en-us/posts/technology/ai-in-professional-services-report-2026); [ILTACON 2026](https://www.thomsonreuters.com/en/institute/articles/iltacon-2026-finding-ai-implementation-success); [Womble Bond Dickinson rollout](https://www.thomsonreuters.com/en-us/posts/innovation/from-access-to-habit-how-womble-bond-dickinson-made-ai-part-of-every-lawyers-day/); [usagepricing](https://www.usagepricing.com/blueprint/cocounsel)
- LexisNexis: [vaquill pricing](https://www.vaquill.ai/blog/lexis-plus-ai-pricing); [costbench](https://costbench.com/software/ai-legal-tools/lexis-plus-ai/)
- Spellbook: [Sept 2026 spotlight](https://spellbook.com/blog/spellbooks-september-product-spotlight); [Autonomous Contract Management](https://natlawreview.com/press-releases/spellbook-launches-autonomous-contract-management-first-ai-system-powers); [hyperstart pricing](https://www.hyperstart.com/blog/spellbook-pricing/)
- Luminance: [Sacra](https://sacra.com/c/luminance/)
- Ironclad: [$200M ARR](https://ironcladapp.com/news/ironclad-surpasses-200-million-in-annual-recurring-revenue); [pricing estimate](https://spellbook.com/learn/ironclad-pricing)
- Clio: [Clio Work standalone (LawNext)](https://www.lawnext.com/2026/04/clio-work-clios-ai-workspace-is-now-available-to-solo-and-smaller-law-firms-as-a-standalone-product.html); [Solo and Small report 2026](https://www.clio.com/about/press/2026-solo-small-firm-report/); [Mid-sized report 2026](https://www.clio.com/en-gb/resources/legal-trends/2026-mid-sized-law-firms-report/); [Harbor](https://www.clio.com/about/press/clio-harbor-global-partnership/)
- Robin AI: [Legal Technology](https://legaltechnology.com/scisseros-acquisition-of-robin-ai-the-combined-offering-fits-hand-in-glove/); [BusinessCloud](https://businesscloud.co.uk/news/scissero-snaps-up-troubled-legaltech-robin-ai/)
- EvenUp and Eve: [LawNext](https://www.lawnext.com/2025/10/evenup-ai-platform-for-personal-injury-lawyers-raises-150m-at-2b-valuation.html); [Built In](https://builtin.com/articles/eve-raises-103m-1b-valuation-20250930)
- GC AI: [Sacra](https://sacra.com/c/gc-ai/); [BusinessWire](https://www.businesswire.com/news/home/20251107988263/en/GC-AI-Raises-%252460-Million-Series-B-to-Give-Every-Company-a-Legal-Advantage)
- Anthropic: [LawNext, May 2026](https://lawnext.com/2026/05/anthropic-goes-all-in-on-legal-releasing-more-than-20-connectors-and-12-practice-area-plugins-for-claude.html); [LawNext, Feb 2026](https://www.lawnext.com/2026/02/anthropics-legal-plugin-for-claude-cowork-may-be-the-opening-salvo-in-a-competition-between-foundation-models-and-legal-tech-incumbents.html)
- Adoption and barriers: [8am 2026 (LawNext)](https://www.lawnext.com/2026/03/ai-adoption-among-legal-professionals-has-more-than-doubled-in-a-year-new-8am-report-finds-but-firms-lag-far-behind-individual-practitioners.html); [Law Society Gazette](https://www.lawsociety.ie/gazette/top-stories/2026/april/just-6-of-firms-have-deployed-ai-at-scale/); [Bloomberg Law ROI analysis](https://news.bloomberglaw.com/bloomberg-law-analysis/analysis-why-ai-return-on-investment-in-legal-will-lag-in-2026); [Legaltech Hub Europe 2026](https://www.legaltechnologyhub.com/industry-analysis/european-law-firms-and-legal-ai-2026-adoption-maturity-and-the-next-phase-of-transformation/)
- Billing and outside-counsel guidelines: [layer3labs](https://www.layer3labs.io/guides/ai-provisions-outside-counsel-guidelines); [TR 2,000-hour problem](https://legal.thomsonreuters.com/blog/the-2000-hour-problem-when-ai-efficiency-collides-with-billable-time-tri/)
- Security checklists: [LeanLaw](https://www.leanlaw.co/blog/data-security-questions-to-ask-any-legal-ai-vendor/); [Law Society of Ireland AI vendor assessment](https://www.lawsociety.ie/globalassets/documents/practice-essentials/ai-vendor-assessment-tool.pdf)
- New entrants: [legal tech funding tracker](https://www.thefashionlaw.com/a-running-timeline-of-legal-tech-funding-and-ma-tfl/); [Billables AI](https://pulse2.com/billables-ai-raises-10-2-million-series-a-to-expand-ai-powered-operational-intelligence-platform-for-law-firms/); [Noxtua 2026 trends](https://academy.noxtua.com/posts/2026-trends-legal-ai)
