# Edura Legal: Product Strategy and Roadmap

**Date:** 2026-11-13. **Inputs:** market analysis (`01-market-analysis.md`), persona walkthroughs with time-to-value measurements (`02-persona-walkthroughs.md`), the feature parity audit (`../09-feature-parity.md`) and the final review (`../11-final-review.md`).

## 1. Where Edura stands

Edura is feature-complete against the leading legal-AI platforms for core work: cited Q&A over documents, review tables, contract review against playbooks, matters, chronologies, research with cite checking, agents and workflows, Office add-ins, client spaces, analytics, billing and a public API.

Its gaps are **commercial and experiential, not functional**:

- **Trust:** there is no external security attestation (SOC 2 or ISO 27001), and the legal pages and subprocessor list are templates.
- **Activation:** a new workspace starts empty, with about 30 navigation items and no guidance.
- **Value proof:** hours saved used fixed defaults, and there was no feedback loop on answer quality.
- **Workflow fit:** the matter is not the hub, there is no "who we act for" context, and intake automation can act without a lawyer's approval.
- **Distribution:** nothing yet lets business colleagues use legal self-service, which is how in-house tools spread through a company.

The product's strongest moment is the **citation side panel** (answer → highlighted source passage). Roadmap work should get users to that moment faster and build on the trust it creates.

## 2. Target customer (beachhead)

**In-house legal teams of 2–25 lawyers at mid-market companies in regulated sectors, starting in the EU and UK.**

Why this segment:
- Edura already covers the whole in-house loop: intake → triage → review against playbooks → obligations → regulatory watch → reporting to the business.
- EU/UK hosting regions, self-hosting and published pricing suit this buyer.
- These teams need neither time capture nor billing integrations, Edura's biggest gaps for law firms.
- Competitors validate the demand: in-house teams are a fast-growing share of new legal-AI business.

**Second wedge:** EU and UK boutique and mid-size firms (10–150 lawyers), after time capture and a DMS connector exist.

**Avoid for now:**
- BigLaw: incumbents with partner programmes and custom models.
- US small firms: owned by practice-management vendors.
- Plaintiff personal injury: specialised players.

## 3. Personas and jobs to be done

| Persona | Main jobs | Today's friction (walkthroughs) |
|---|---|---|
| General counsel / head of legal (buyer) | Show the business that legal is fast and safe; control spend and risk | Value figures relied on defaults; no report a CFO trusts |
| Legal ops / admin | Set up, govern and measure adoption | Empty first run, no checklist, invites depend on email delivery |
| Commercial counsel (daily user) | Review contracts against positions, answer business questions, draft | Reviews draft neutrally (no "we act for"); redline export can silently contain 0 changes |
| Litigation / disputes counsel | Build chronologies, research, check citations | First chronology attempt empty; cite check misses formats and needs an env var for case law |
| Business colleague (requester) | Get a quick, safe answer or a contract turned round | No self-service; the status link is shown once; AI triage replied wrongly without approval |
| External counsel / client guest | Exchange documents and approvals | Space approval is not truly two-sided; guest home is thin |

## 4. Success metrics

**North-star metric:** *weekly legal tasks completed with Edura per active lawyer.* A task is a cited answer accepted, a document reviewed, an intake request resolved, a draft exported, or a chronology or research run finished.

| Stage | Metric | Target (first 90 days of a customer) |
|---|---|---|
| Activation | Time from signup to first cited answer | < 3 minutes (measured: about 1 min with data loaded) |
| Activation | Workspaces completing the setup checklist | > 60% in 14 days |
| Engagement | Weekly active lawyers / paid seats | > 70% |
| Engagement | Features used per active user per week | ≥ 3 |
| Quality | Positive answer feedback | > 85%; negative items reviewed weekly |
| Value | Hours saved per lawyer per month (configured assumptions) | Reported monthly to the GC |
| In-house | Ask Legal deflection rate (answered without a lawyer) | 30–50% of eligible questions |
| In-house | Intake requests resolved within SLA | > 90% |
| Retention | Week-8 seat retention | > 80% |

## 5. Roadmap

### Now (Phase 13, in progress)

1. **Guided activation:**
   - role question at first run;
   - setup checklist that completes itself from real events;
   - in-house and law-firm starter packs (sample contracts, NDA and DPA playbooks, intake types and portal, sample matter), removable in one click;
   - an "Essentials" navigation for new users;
   - copyable invite links, with no stray workspace for invited guests;
   - academy progress stored in Postgres.
2. **Value and quality loop:**
   - answer feedback on every AI output, turnable into eval cases;
   - per-activity value assumptions with defaults, and a value report as Word or PowerPoint for the CFO;
   - an adoption dashboard: funnel, active users, seat use, cohorts, intake SLA, finding acceptance, citation verification.
3. **Ask Legal:** business self-service.
   - Answers only from approved policies, with citations; routing rules send sensitive topics to a lawyer.
   - Includes NDA and contract-review request templates and a requester seat.
   - Deflection analytics; lawyer answers can be promoted into the FAQ.
   - Intake fixes from the walkthroughs:
     - triage only after attachments are processed;
     - no AI message to a requester without lawyer approval;
     - status link emailed;
     - "Needed by" date.

### Next (Phase 14, built 2026-11-13)

All ten items are built: items 2, 3, 6, 7 and 10 in the first Phase 14 commit, and items 1, 4, 5, 8 and 9 with migration 0012 (see `../11-final-review.md` §1.2).

| # | Item | Why | Effort |
|---|---|---|---|
| 1 | "We act for" party on matters, contract uploads and Assist; reviews and redlines take that side | Reviews currently draft neutrally, so every answer needs re-framing | M |
| 2 | Redline export safeguards: warn on 0 tracked changes, preview the count | A silent empty redline destroys trust | S |
| 3 | Next-step suggestions after answers, uploads and grids (create grid, run playbook, add to matter, draft email) | Users stall after a first success | S–M |
| 4 | The matter as hub: link existing contracts, threads, drafts, grids and chronologies; matter timeline | Work is scattered across modules | L |
| 5 | Case law setup in Settings (no env vars), UK and state reporter formats, check the cited proposition | The litigator journey is weak | M–L |
| 6 | AI answers continue server-side when the tab closes; resume on return | Lost work | M |
| 7 | Two-way Space approval for guests; guest home | The client collaboration promise | M |
| 8 | One Drafts list and one export menu; client-email mode | Too many places to find outputs | S–M |
| 9 | Risk flags and readability in review grids | Faster scanning of large reviews | M |
| 10 | Lawyer-native wording ("Missing" not "Not found") and consistent defaults | Polish that signals "built for lawyers" | S |

### Later (needs partners, certification or a second segment)

- **Trust package:** a SOC 2 Type II or ISO 27001 programme, a public trust centre, a completed subprocessor list, legal pages reviewed by counsel and a DPA. This is the first adoption barrier for buyers, so start the audit programme now in parallel with product work.
- **Business connectors:** e-signature (DocuSign or Adobe Sign), CRM (Salesforce, HubSpot) and ticketing (Jira, ServiceNow), for in-house workflow fit.
- **Self-serve conversion:** live Stripe checkout tested end to end, an in-house package and pricing test (current seat prices are low against in-house anchors), and trial nurture emails.
- **Law-firm wedge:** time capture from Edura activity, practice-management and billing integrations, and DMS partner programmes (iManage, NetDocuments).

## 6. Risks

- **General-purpose assistants entering legal** (connectors and plugins in mainstream AI assistants). Mitigation: the hosted MCP server makes Edura the governed legal layer *behind* those assistants, and the workflow depth (intake, playbooks, matters, obligations) is hard to replicate in a chat tool.
- **Trust attestation lead time** (6–12 months for SOC 2 Type II). Start now.
- **Price anchoring:** the low published prices may undersell the product to in-house buyers; test packaging with prospects before changing them.
- **Translation quality:** the five non-English languages are machine-generated; review them with native legal speakers before selling in those markets.
