# Harvey refresh, 2026-11-12: delta, packaging and public pages

Research date: 2026-11-12. Baseline: `docs/09-feature-parity.md` (202 rows), `docs/11-final-review.md`, `docs/research/08-harvey-refresh-{platform,apps-premium,changelog}.md` (all dated 2026-11-11). This file reports only what is NEW or DIFFERENT compared with those. Functional descriptions only; no Harvey wording, names or branding is to be reused in Edura.

Labels: [S] stated on a Harvey page; [3P] third-party, unverified; [I] inference; [U] unknown. Help-center article bodies (help.harvey.ai) are login-gated (they redirect to an Auth0 sign-in), so release-note detail is still title-only.

Release-note check: the public index (https://help.harvey.ai/release-notes) has no entries after Nov 10, 2026. The Nov 9-10 entries (Exports Page for Admins, Multi-Folder DMS Sync, Multi-select Cells, Expanded File Types and Upload Limits) are already in `08-harvey-refresh-changelog.md`. The functional news in this pass comes from sources that earlier passes did not read: the developer portal, the legal terms, the mid-sized-firms page, Command Center and the research hub.

---

## 1. New or changed capabilities not covered by docs/09

Priority is for Edura. "In scope" follows the rule in docs/09: out of scope means licensed content, proprietary models, vendor partner accounts or native mobile apps.

| # | Capability | What it does | Source URL | Tier / packaging | Priority | In scope? |
|---|---|---|---|---|---|---|
| 1 | **Hosted MCP server (product exposed to other AI assistants)** | Remote MCP server (Streamable HTTP and OAuth only; SSE and stdio are not enough). Each user signs in through a browser OAuth flow, and every call runs with that user's permissions. Five stateless tools: general legal Q&A; Q&A against one named knowledge source; list knowledge sources; list Vault projects the user can access; cited Q&A over one Vault project (needs the Vault permission). Documented clients: Claude web/desktop, Gemini Enterprise, Microsoft 365 Copilot (the last two need their own admin to enable the connector). Data sent to the third-party assistant falls under the customer's agreement with that assistant's provider. | https://developers.harvey.ai/guides/harvey_mcp.md | Gated: the hosted server must be enabled for the account or user [S] | **High** | **Yes.** Edura is an MCP *client* only (`apps/api/src/connectors`). The server side needs no vendor account. Listing inside Copilot or Gemini needs those vendors' admin consoles, but any custom-connector client (for example Claude) works. |
| 2 | **Commercial layer: seats, order forms, evaluation access, affiliates** | Access is licensed per named user; credentials cannot be shared. Fees, term and scope come from an order form, and the "Basic Service" excludes custom workflows, third-party integrations and some research modules, which are sold separately. Evaluation (free trial) accounts run under separate terms with restricted resources and features. Affiliates can be given access under the parent account. Late payment can lead to suspension. | https://www.harvey.ai/legal/platform-agreement ; https://www.harvey.ai/legal/evaluation-terms-of-service ; https://www.harvey.ai/legal/service-terms | Enterprise contract [S] | **High** | **Yes**, as a generic plans-and-billing module (section 2). Edura has no plan, seat, entitlement, trial or invoice code (grep for billing, subscription, seat and entitlement finds nothing relevant). |
| 3 | **Preview features metered and billed as normal usage** | Beta and early-access features have their own terms (as-is, lower liability cap) and can be changed or withdrawn. Their usage is metered and billed like normal usage unless stated otherwise. | https://www.harvey.ai/legal/service-terms ; https://www.harvey.ai/legal/service-terms-preview-page (updated Nov 2, 2026) | All plans [S] | Medium | **Yes.** Needs a "preview" or "early access" flag on features, an acknowledgement step, and usage metering that includes preview features. Edura has feature controls (`API/admin-p7/features.controller.ts`) but no preview status. |
| 4 | **Optional AI services with different data handling ("covered" services), switched on by an admin** | A class of optional features where retention, human review or storage location differ from the standard commitments (for example web browsing and knowledge-source subprocessors that may process data outside the selected region; the web provider is not HIPAA compliant). Workspace admins switch them on, and they sit outside the base service. | https://www.harvey.ai/legal/service-terms ; https://www.harvey.ai/legal/service-terms-preview-page | Optional, admin-configured [S] | Medium | **Yes.** Edura shows a web-search notice and has feature toggles. Missing: a per-feature data-handling disclosure (region, retention, subprocessor, HIPAA status) that an admin must accept before enabling, plus an audit record of the acceptance. |
| 5 | **Support and SLA** | 24/7 support through the help center and email. Four severity levels with response and resolution targets: severe 2 h / 24 h, high 4 h / 1 week, medium 24 h / 3 weeks, low 48 h / roadmap. Monthly uptime target of 99.5%. Service credits of 10%, 25% or 50% of the per-seat fee when uptime falls below 99.5%, 99% or 95%, requested within 10 days of month end. Preview features and evaluation use are excluded. | https://www.harvey.ai/en-US/legal/support-and-service-level-terms (updated Mar 10, 2026) | All paid customers; custom support by contract [S] | Medium | **Yes** for the product parts: an in-app support request form with severity, a request history, an uptime/status page fed by existing health checks (`apps/api/src/health`), and an SLA report per month. The legal commitment itself is a business decision. |
| 6 | **API: per-category rate limits** | Per-organisation limits per minute: completion 20, Vault 10, audit log 60, history export 2, client matters 150, intake 30-60. Exceeding a limit returns 429. To raise a limit, contact the vendor. | https://developers.harvey.ai/api-reference/ratelimits.md | Not stated | Low | **Yes.** Edura has one rate limit per API key (`API/public-api/api-key.guard.ts`). Per-category limits fit naturally as a plan entitlement (section 2). |
| 7 | **API surface not in Edura's v1** | Vault: semantic search over a project; delete a file; delete a project; list, update and remove project members; list Vaults in the recycle bin; add a row to a review table. Client matters: upsert and delete clients and matters (for billing-system sync). Audit logs: search, query, and earliest/latest entry. Intake: update a request, list comments. Usage and query history v2 (30-day windows, up to 1 year back, optional file ids). | https://developers.harvey.ai/llms.txt | Depends on order form [3P: vaquill.ai] | Medium | **Yes.** Edura v1 (`API/public-api/*.controller.ts`) has projects, files, assist, grids (rows, cells, run, export), agents, workflows, playbooks, usage, query-history, intake list/create/get, events. Missing: Vault search, deletes, project members, client-matter upsert, audit-log query, intake update and comments. |
| 8 | **Separate "sensitive usage history" permission** | Exporting workspace-wide usage with resource names needs a separate permission. The docs warn that this data is not filtered by client-matter or ethical-wall boundaries. | https://developers.harvey.ai/history-export/usage/get-usage-history-v2.md | Granted on request [S] | Low | **Yes.** Add an API-key scope plus an admin warning for Edura's `GET /v1/usage` and `/v1/query-history` (`API/public-api/v1-p8.controller.ts`). |
| 9 | **Command Center: deliverables, query history, rollout management** | Turns answers to natural-language usage questions into reports, slides, dashboards or interactive pages. Lets admins revisit and re-run past analytics questions, track new releases and manage access as rollout grows. Profile attributes sync through SCIM in the firm's own terms. Peer benchmarking is also listed. | https://www.harvey.ai/platform/command-center | Admins [S] | Medium | **Yes**, except peer benchmarking, which needs data from other customers. Edura `insights` has an ask feature and ROI. Missing: saved insight questions with re-run, exporting an insight to a deck or document (reuse `ExportMenu`), and a "what's new / release rollout" admin view that ties new features to staged enablement. |
| 10 | **Training academy with certifications** | On-demand training, certifications and badges. This is a selling point for small and mid-size firms that have no innovation team. | https://academy.harvey.ai/ ; https://www.harvey.ai/solutions/mid-sized-firms | Included with onboarding [S] | Low | **Yes** (not in docs/09; mentioned in 08 changelog #25). In-app guided courses, progress tracking and completion badges, building on `apps/web/help/*.md` and the help guide. |
| 11 | **Onboarding services: customer success manager and "legal engineers" who build the first workflow** | A named success manager from day one (launch plan, adoption visibility); specialists build a first workflow and hand it over. The service terms define these "specialist" staff. | https://www.harvey.ai/solutions/mid-sized-firms ; https://www.harvey.ai/legal/service-terms-preview-page | Services, scoped in order form [S] | Low | **No** (people, not product). A product hook in scope: an onboarding checklist plus a "launch plan" template matter (reuse matter templates). |
| 12 | **Agent reliability and guardrails (acquisition)** | Harvey bought Guardrails AI, an agent-reliability and simulation company: it detects when agents drift from intended behaviour and manages that risk in real time. How it will appear in the product is not stated. | https://www.artificiallawyer.com/harvey-raises-550m-at-15-5bn-val-buys-guardrails-ai/ (Sep 9, 2026) | [U] | Low | **Yes, as a generic idea** [I]: runtime output validators on agent steps and simulated test runs before an agent is published (extend `API/evals` to custom agents). Earlier research marked this acquisition as unverified; Artificial Lawyer now confirms it. |
| 13 | **Drafting from firm automation templates via MCP (Avvoka partnership)** | Draft from the firm's automated templates and clause libraries inside the assistant, connected over MCP. | https://artificiallawyer.com/2026/08/20/avvoka-partners-with-harvey-launches-curate-for-templates | Partner product | Low | **Partly.** The Avvoka link needs a partner account (out of scope). A generic template engine with variables and clause choices is in scope; check it against the Phase 8 template-upload work before planning anything. |
| 14 | **Research hub: benchmark extensions** | LAB extended to US case law (Oct 29, 2026) and to Law Firm Knowledge (Aug 7, 2026), plus M&A diligence agent post-training. | https://www.harvey.ai/research | Research, not product | Low | **No** for the models and benchmarks (proprietary). Edura's own eval harness could add case-law and firm-knowledge task sets. |
| 15 | **Separate regional sign-in hosts and API hosts (US, EU, AU)** | Each region has its own app host and API base URL. | https://www.harvey.ai/ (login links); https://developers.harvey.ai/guides/authentication | Residency option [S] | Low | **Yes**, as deployment work. Edura has a region setting plus a Helm chart; a multi-region topology with a region picker at sign-in is a deployment pattern, not a code gap. |
| 16 | **Reseller and co-sell channel terms** | Separate terms for a professional-services firm reselling the product with its own add-on modules, which give firm-supplied content and IP inside the product. | https://www.harvey.ai/legal/pwc-cosale-terms-of-service (Jan 29, 2026) | Channel | Low | **Partly.** Reseller or partner-managed accounts, and partner-supplied modules shown as add-ons, are worth modelling in billing (section 2: "billing account managed by partner"). |

Not new (checked and already in the baseline): Ask-by-email, Teams, Copilot (out of scope), DeepL, Space templates, BYO MCP, SCIM guests, Exports page, multi-folder DMS sync, multi-select cells, file-type expansion (limits still login-gated), Jus Mundi, Djøf, Addleshaw Goddard firmwide deal (customer news, no feature).

---

## 2. Packaging and subscription

### 2.1 How Harvey sells (findings)

- **No public pricing, no self-serve, no published tiers.** `/pricing` still returns 404. Every call to action is "Request a Demo" (`/contact-sales`, a demo booking with no plan selector). The home and mid-sized-firm pages name no plan, seat minimum or trial. [S] https://www.harvey.ai/ ; https://www.harvey.ai/solutions/mid-sized-firms
- **Seat-based by choice.** Law360 Pulse/MLex (Aug 19, 2026) reports that Harvey kept seat-based, traditional software pricing at the Harvey II launch, despite the industry debate about usage pricing. [3P, paywalled] https://www.mlex.com/pulse/legal-tech/articles/2515345/harvey-sticks-with-seat-based-pricing-amid-usage-debate. This **contradicts** the third-party claims of a credit-metered pay-as-you-go plan in `08-harvey-refresh-apps-premium.md` §5.2; the credit plan remains unverified.
- **Contract mechanics from the legal terms** [S]:
  - Named-user credentials that cannot be shared.
  - An order form sets the fees, term and scope.
  - A "Basic Service" (general research functionality) plus separately contracted custom workflows, third-party integrations and research modules (partner content such as the Lexis answers is explicitly outside the Basic Service).
  - Affiliate access under one account.
  - Taxes are extra. Invoice disputes must be raised within 30 days. Late fees accrue, and access can be suspended after notice.
  - Prepaid fees are refunded pro rata on termination for breach. Data is deleted within 30 days of termination.
  - Sources: https://www.harvey.ai/legal/platform-agreement (Jan 9, 2026) ; https://www.harvey.ai/legal/service-terms
- **Usage metering exists.** Preview features are "metered and billed as normal usage". The SLA credits are computed per seat or on a monthly enterprise fee. So both per-seat and enterprise-fee contracts exist, with usage tracked. [S] Sources: service terms; https://www.harvey.ai/en-US/legal/support-and-service-level-terms
- **Trials are free "evaluation" accounts** under separate terms, with restricted features and resources, and no conversion mechanics published. [S] https://www.harvey.ai/legal/evaluation-terms-of-service
- **Channels:** direct sales, the Azure and Claude marketplaces (already in 08), and a professional-services reseller with its own modules (new). [S] https://www.harvey.ai/legal/pwc-cosale-terms-of-service
- **Feature gating** is per account: "enabled for your account", early access, waitlists (already in 08). The API also has per-organisation rate limits and permission-gated endpoints. [S]
- **Third-party price estimates** (unchanged from 08, still unverified):
  - Roughly $1,000 to $1,500+ per seat per month for the mid-market. Other sources give $100 to $350.
  - Reported minimums of 20 to 50 seats.
  - Terms of 1 to 3 years with annual prepay.
  - Median deal about $175K per year.
  - Sources: https://bindlegal.com/resources/comparisons/harvey-pricing-2026/ ; https://www.vaquill.ai/blog/harvey-ai-price-increase-per-seat ; https://costbench.com/software/ai-legal-tools/harvey/
- **Target-segment signal:** the mid-sized-firms page claims 2,300+ small and mid-sized firm customers, which suggests a smaller-firm package exists. The page addresses firms of about 15 to 150 lawyers. Its terms are not public. [S for the claims, I for the package]
- **Admin billing UI:** none is documented publicly. The help-center categories are Getting Started, Quick Start, Admin Guides (41), Assistant, Vault, Review Tables, Agents & Workflows, Knowledge Sources, Library & History, Integrations, Contracting and Sharing & Collaboration; none is about billing. Command Center covers adoption and ROI, not spend or seats. Admin billing appears to be handled offline by the account team [I].

### 2.2 What Edura already has to build on

- `usage_events` records tokens, model, tier, user, feature, matter and client matter (`packages/db/src/schema.ts:373`).
- Usage limits are scoped to workspace, user or feature, per day or month, as tokens or cost, with a warn or block action (`packages/shared/src/modules/security.ts:212`, `API/security/security.controller.ts` `limits`).
- Feature controls per workspace or group.
- Roles: owner, admin, member, viewer, guest.
- SCIM, API keys with a rate limit, admin exports, and `GET /v1/usage`.

Missing: any notion of a plan, entitlement, seat, credit, trial, invoice or billing account.

### 2.3 Proposed Edura "Plans and billing" design (generic)

**Principles.** Sell seat-based plans with pooled AI credits (a hybrid model). Enforce through one entitlement service so that feature flags, limits and the UI all read the same source of truth. Keep the payment provider pluggable: the default "manual/invoice" provider needs no vendor account, and an optional card provider adapter can be added. Self-hosted deployments use an offline, signed licence file that carries the same entitlements.

**1. Plan catalogue** (`plans`, versioned, so a price change creates a new version and existing subscriptions stay on theirs)
- Example plans:
  - **Trial**: 14 or 30 days, up to 5 seats, a small credit pool, no API or SSO.
  - **Team**: small firms.
  - **Business**: mid-size firms; SSO, SCIM, API.
  - **Enterprise**: custom; CMK, SIEM, data region, custom SLA, affiliates.
- Each plan defines a price per seat per billing period, monthly and annual prices, the credits included, and a default entitlement set.

**2. Entitlements** (`plan_entitlements` plus per-subscription overrides). Each entitlement is a key with a value type (boolean, number, enum).
- Features: assist, vault, grids, agents and agent builder, workflows, research, contracts and playbooks, intake, chronologies, watch, spaces and external guests, documents, translate, Word/Outlook add-ins, connectors and custom MCP, hosted MCP server, public API, insights.
- Security: SSO (SAML, OIDC), SCIM, MFA enforcement, IP allow-list, CMK, DLP, SIEM, data region choice, retention controls.
- Limits:
  - seats by type;
  - storage GB;
  - files per Vault;
  - Vaults per workspace;
  - rows per review table;
  - concurrent agent runs;
  - scheduled agents;
  - custom agents;
  - connectors;
  - API requests per minute per category;
  - credits per period;
  - models allowed (fast, standard or deep tier).
- Support level and SLA target.
- Preview-features access.
- One existing `FeatureGate` and `features.controller` check becomes "entitled AND enabled by admin".

**3. Seat management**
- Seat types:
  - **Full**: a licensed user.
  - **Viewer/light**: read and comment only, cheaper or free.
  - **Guest**: Spaces only, free within a plan cap.
  - **Requester**: intake portal or email, no seat.
  - **Service/API**: an API-key principal, counted separately.
- Seats are assigned to users. Admins can reassign, with an optional cooldown so one seat is not shared in turn.
- Invitations are blocked, or create a "pending seat request", when no seats are free.
- SCIM provisioning consumes seats, with an over-limit policy: auto-add seats and bill pro rata, or reject.
- Inactive-seat report (no activity for N days) so seats can be reclaimed.

**4. Usage, credits and overage**
- Meter every billable action from `usage_events` into credits, with weights per feature and model tier (for example, a deep-tier agent step costs more than a fast-tier answer). Show the rate card in-app.
- Also meter storage (daily snapshot) and API calls.
- Preview features are metered like any other.
- The pool can be workspace-wide, with optional per-user, group or matter sub-caps (reuse the usage-limits table).
- Alerts at 50, 80 and 100% to admins and billing contacts, in-app and by email.
- Overage policy per subscription: block, soft-block (admins only), allow-and-bill at the overage rate, or auto-buy a top-up pack.
- Usage attributed to matters and client matters, exportable for chargeback (columns already exist).

**5. Add-ons**
- Purchasable modules with their own entitlements and price, for example extra credit packs, extra storage, a premium model tier, hosted MCP server, advanced security pack (CMK + SIEM + DLP), additional data region, premium support.
- Partner-supplied modules are flagged as such, for reseller channels.

**6. Subscription lifecycle**
- Trial: start, then convert, extend (admin or support), or expire into read-only for 30 days, then data deletion with export offered first.
- Upgrade takes effect immediately with proration. Downgrade happens at period end, with a pre-check that lists what would break (seats over limit, features in use, storage over limit) and needs explicit confirmation.
- Seat add mid-term is prorated. Seat removal takes effect at renewal.
- Cancel at period end. Auto-renew toggle and renewal reminders 60 and 30 days before.
- Past-due: banner, grace period, then read-only suspension (never deletion), with audit events.

**7. Billing account and invoices**
- One billing account can own several workspaces (affiliates or subsidiaries) with consolidated invoicing.
- Billing account fields: billing contacts, legal entity name, address, tax ID, PO number, currency, payment terms (net 30), payment method (invoice/bank transfer by default; card through an adapter).
- Invoice history: list, PDF download, status (open, paid, past due, void), and line items for seats, add-ons, overage and credits. Credit notes, including SLA service credits.
- Optional partner/reseller-managed flag (the partner sees billing; the customer admin sees usage only).

**8. Admin views** (new Settings tab "Plan and billing", visible to the owner and a new `billing_admin` role)
- Overview: current plan, renewal date, seats used/total by type, credits used/remaining with a forecast to period end, storage used.
- Usage: by feature, user, group, matter and model tier; CSV export; and a link to Insights.
- Seats: assign, reassign, reclaim inactive, pending requests.
- Plan comparison with upgrade and downgrade flow.
- Add-ons; invoices and payment; billing contacts; audit log of billing changes.
- SLA report: monthly uptime against target, any credits due.
- Member view: a read-only "your plan includes" panel, and upgrade prompts when a gated feature is hit (the request goes to admins; no member purchase).

**9. Data model sketch**
- New tables: `billing_accounts`, `plans`, `plan_versions`, `plan_entitlements`, `subscriptions`, `subscription_items` (seat, add-on), `entitlement_overrides`, `seat_assignments`, `credit_ledger` (grants, consumption roll-ups, top-ups, expiries), `usage_rollups_daily`, `invoices`, `invoice_lines`, `billing_events`.
- Existing `usage_limits` and features tables stay as admin-level caps within the entitlement.

**10. API**
- `GET /v1/billing/subscription`, `/v1/billing/usage`, `/v1/billing/invoices`.
- An `entitlements` block in `GET /v1/me`.
- Webhook events: `subscription.updated`, `usage.threshold_reached`, `invoice.issued`, `trial.ending`.

**Out of scope or deferred:** live card processing needs a payment-provider account (adapter only). Tax calculation services are a vendor dependency (store tax ID and rate manually). Marketplace listings (cloud marketplaces) need vendor accounts.

---

## 3. Harvey public pages and Edura equivalents

Edura has no marketing website. Its public routes are `(auth)/login`, `signup`, `forgot-password`, `reset-password`, `sso/callback`, `(public)/portal/*`, `offline`, the add-in pages, and the API docs page served by the API (`GET /v1/docs`, `/v1/openapi.json`). "Equivalent" below means an in-app area that covers the same product surface. "No" means no page and no feature.

| Harvey page | URL | Edura equivalent |
|---|---|---|
| Home | / | No marketing page; in-app home `(app)/page.tsx` |
| Platform overview | /platform | No (marketing) |
| Agents | /platform/agents | Yes: `(app)/agents`, `agents/builder`, `agents/schedules`, `workflows` |
| Vault | /platform/vault | Yes: `(app)/vault`, `vault/[projectId]`, `vault/recycle`, `grids` |
| Knowledge | /platform/knowledge | Partial: sources in Settings and Assist, `(app)/research`, `graph`; no knowledge page of its own |
| Spaces | /platform/spaces | Yes: `(app)/spaces` |
| Command Center | /platform/command-center | Yes: `(app)/insights`, `governance`, `quality` |
| Memory | /platform/memory | Partial: Settings (`ProfileMemory.tsx`); no page of its own |
| Legal Work Orchestration | /platform/legal-work-orchestration | Yes: `(app)/matters` |
| Contract Intelligence | /platform/contract-intelligence | Yes: `(app)/contracts/*` |
| Horizon Scanning | /platform/horizon-scanning | Yes: `(app)/watch` |
| Intake | /platform/intake | Yes: `(app)/intake`, `(public)/portal` |
| Facts & Chronologies | /platform/facts-and-chronologies | Yes: `(app)/chronologies` |
| Connector Library | /platform/connector-library | Partial: Settings `ConnectorsSection` (custom MCP); no catalogue page |
| Ecosystem (Word, Outlook, Copilot, etc.) | /platform/ecosystem | Partial: `addin/word`, `addin/outlook`, Settings integrations; no hosted MCP server (gap #1) |
| Partnerships | /platform/partnerships | No (business programme) |
| Solutions: In-house, Law firms, Mid-sized firms | /solutions/in-house, /law-firms, /mid-sized-firms | No (marketing). Note: earlier research used `/solutions/mid-size-firms` (404); the live path is `/solutions/mid-sized-firms`. |
| Industries (Healthcare, Energy, Technology, Media, Public sector) | /solutions/healthcare-life-sciences etc. | No (marketing) |
| Practice areas (Litigation, Transactional, Innovation) | /solutions/litigation etc. | No (marketing); system workflows cover some use cases |
| Customers | /customers | No |
| Security | /security | Partial: in-app Settings `SecuritySection`; no public security page |
| Trust center | https://trust.harvey.ai | No |
| Contact sales / Request a demo | /contact-sales | No |
| Pricing | /pricing (404) | No (and Harvey has none) |
| Blog, Newsroom, Press | /blog, /newsroom, /press | No |
| Resources hub (guides, webinars, reports) | /resources | No |
| Research (models, evaluation, field notes) | /research | Partial: `(app)/quality` (internal eval harness), not public |
| Company, Careers, Law schools | /company, /careers, /about/law-schools | No |
| Legal hub (platform agreement, evaluation terms, service terms, support/SLA terms, security addendum, acceptable use, DPA, data transfer, privacy centre and policy, cookies, subprocessors, service-provider page, law-enforcement requests, AI policy, modern-slavery statement, reseller terms) | /legal and /legal/* | No: no terms acceptance, AUP, subprocessor list or SLA page in the product |
| Privacy choices (cookie opt-out) | /opt-out | No |
| Help center (categories, popular articles, release notes, roadmap) | https://help.harvey.ai | Partial: in-app `(app)/help`, 11 articles in `apps/web/help`. No release notes, roadmap, or support-request form |
| Academy (training, certifications) | https://academy.harvey.ai | No (gap #10) |
| Developer portal (guides, API reference, rate limits, MCP guide) | https://developers.harvey.ai | Partial: `GET /v1/docs` and OpenAPI. No guides, no rate-limit page, no MCP guide |
| Regional app sign-in (US, EU, AU) | app., eu.app., au.app.harvey.ai | Partial: one `(auth)/login` with a data-region setting; no region picker |
| Status / uptime page | not found publicly [U] | No |

---

## 4. Uncertain or unverified

- Credit-metered or pay-as-you-go plan: claimed by third parties only. The Aug 2026 report says Harvey stayed seat-based. Treat as unverified.
- Seat minimums and prices: third-party estimates only.
- The source of the "2,300+ mid-sized and small firms" figure on the mid-sized page is not stated.
- How the Guardrails AI technology surfaces in the product is not stated.
- Help-center release-note bodies (including the Nov 9 "Expanded File Types and Upload Limits" and the Nov 10 "Exports Page for Admins") are login-gated and were not read.
- Developer-portal access: the documentation is public, but API use depends on the contract (vaquill.ai, apievangelist.com disagree on openness).

## 5. URLs read in this pass

Harvey:
- https://www.harvey.ai/ ; /solutions/mid-sized-firms ; /platform/partnerships ; /platform/command-center ; /contact-sales ; /research ; /resources
- /blog/harvey-raises-dollar550m-at-a-dollar155b-valuation-to-help-legal-teams-own-their-intelligence
- /legal ; /legal/platform-agreement ; /legal/service-terms ; /legal/service-terms-preview-page ; /legal/evaluation-terms-of-service ; /en-US/legal/support-and-service-level-terms ; /legal/pwc-cosale-terms-of-service
- https://help.harvey.ai/ ; https://help.harvey.ai/release-notes
- https://developers.harvey.ai/llms.txt ; /guides/harvey_mcp.md ; /api-reference/ratelimits.md ; /history-export/usage/get-usage-history-v2.md

Third party:
- https://www.mlex.com/pulse/legal-tech/articles/2515345/harvey-sticks-with-seat-based-pricing-amid-usage-debate
- https://www.artificiallawyer.com/harvey-raises-550m-at-15-5bn-val-buys-guardrails-ai/
- https://www.vaquill.ai/blog/harvey-ai-price-increase-per-seat
- Search results: bindlegal, costbench, fast.io, Avvoka partnership coverage (artificiallawyer.com/2026/08/20), Addleshaw Goddard (Nov 9, 2026)

Failed or gated: help.harvey.ai article pages (sign-in redirect); metronome.com/pricing-index/harvey (connection reset).
