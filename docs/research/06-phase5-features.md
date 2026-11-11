# Phase 5 research: knowledge graph, quality and evals, live sync and Teams, enterprise hardening

Researched 2026-11-11 from public pages. [S] means stated by the source; [I] means inferred. Most vendor material is marketing and was not independently verified. Everything is paraphrased; Edura's design is original.

## 1. Legal knowledge graph

- **Harvey Graph** (blog, Oct 19, 2026, https://www.harvey.ai/blog/improving-agent-accuracy-with-harvey-graph) has two parts [S]:
  - **A US case-law graph:** opinions with who-cites-whom edges and treatment.
  - **A per-matter context graph:** matters, documents, work product, people and entities. Its edges link drafts to executed agreements, version sets, entity aliases across matters, and clauses to counterparties and deal timelines.
- **Shipped:** agents follow citations, check treatment, and surface earlier matters and precedents [S].
- **Announced as "coming":**
  - precedent flags
  - cite checking
  - law-evolution tracking
  - a new research surface
  - firm-defined ontologies [S]
- **Treatment against the user's issue:** a post says treatment will be judged against the user's issue, not shown as a static badge [S, via search summary].
- **Users never manage the graph:** its effect shows up as better-cited output [S].
- **No formal schema is published:** courts, judges and statutes are not named as nodes [S].
- **CourtListener's citation network:** citing and cited relationships with a depth count. It is also exported quarterly as bulk data, and has no treatment labels [S].
- **Edura's design:**
  - Build our own graph from what we already have: cited cases and opinions (citator), EU acts and judgments (EUR-Lex), and our documents, contracts, entities and matters.
  - Treatment and evolution are computed per question, with the evidence shown [I].

## 2. Quality and evaluation

- **Harvey's approach** ("Scaling AI Evaluation Through Expertise", May 22, 2025):
  - Experts write golden question sets with relevant documents. Retrieval is scored on precision, recall and NDCG [S].
  - Answers get blind A/B preference tests and 1–7 Likert scores for accuracy, helpfulness and clarity [S].
  - Model-based graders score against expert rubrics (structure, style, substance), check for hallucinations, and give a grade with a confidence [S].
  - Nightly canary tests, production monitoring and vetting of new models [S].
  - Citations are checked by matching each one to its document and asking a yes/no "same document?" question [S].
- **BigLaw Bench** (2024):
  - Its "source score" asks whether statements tie to a specific span of a source [S].
  - Tasks are graded on completeness, accuracy and appropriateness [S].
- **Stanford RegLab/HAI hallucination study** (2024/2025):
  - 200+ pre-registered queries [S].
  - Hallucination rates reported: Lexis+ AI about 17%, Westlaw AI-Assisted Research about 33%, GPT-4 about 43%, per a secondary source [S].
  - The errors include invented holdings, cases that were overruled or miscited, and agreeing with a user's false premise [S].
- **Common metrics:** citation and source correctness, hallucination rate, completeness, rubric-graded accuracy and helpfulness, and retrieval precision, recall and NDCG [I].

## 3. Teams and mailbox connectors

- **Harvey:**
  - **Teams:** a connector searches Teams channel messages, and a Microsoft 365 Copilot integration can send Teams messages. No Teams chat bot was found [S].
  - **Outlook:** a connector searches the inbox and attachments, alongside the Outlook add-in [S].
  - **Gmail and Google Drive:** native integrations in early access from mid-June 2026 [S].
- **Legora:**
  - Its Outlook add-in summarises threads, drafts replies and files attachments [S].
  - Its integrations include Teams, Slack, Gmail and Google Docs; no detail is given [S].
- **Implied objects:** message and thread, attachment, mailbox folder, matter, and a link from a message to its matter [I].

## 4. Enterprise security

- **Harvey's security page** (https://www.harvey.ai/security, 2026):
  - **Hosting:** in-region in the EU or Switzerland, the US or Australia (on Azure) [S].
  - **Model providers:** zero data retention, and no training on customer data [S].
  - **Controls:** audit logs, IP allow-listing, SAML SSO, RBAC, retention settings, upload and share controls, and ethical walls [S].
  - **Certifications:** SOC 2 Type II, ISO 27001, 27701 and 42001, and AIUC-1 [S].
  - **Not stated on the page:** customer-managed keys, DLP and PII redaction, SIEM export, and usage limits [S].
- **Peers:** they list bring-your-own-key encryption (Legora), a per-organisation key (Clio), managed KMS with rotation and audit export (Vaquill), and SIEM integration (Lawpath) [S, vendor claims].
- **What law-firm buyers expect** [I]:
  - customer-managed keys with a description of who holds them
  - SIEM or audit export
  - SCIM and IP allow-listing
  - zero data retention and regional hosting
  - DLP
  - usage limits
  - an admin security dashboard
  - at least two years of audit retention

## 5. Technical findings (APIs)

Researched 2026-11-11. "Unverified" items came from search snippets or memory.

- **Microsoft Graph change notifications:**
  - **Create:** `POST /v1.0/subscriptions` with `changeType`, `notificationUrl`, `resource`, `expirationDateTime`, `clientState` and an optional `lifecycleNotificationUrl`.
  - **Resources:** OneDrive for Business and SharePoint support only the drive root (`/drives/{id}/root`). Subscriptions are per folder, not per file.
  - **Expiry:** at most 42,300 minutes (under 30 days) for drive items; 10,080 minutes for mail.
  - **Validation:** Graph sends `?validationToken=…`, and the endpoint must reply within 10 seconds with 200 and the token as `text/plain`.
  - **Notifications:** check `clientState` on each one and reply 2xx within 3 seconds (202 after queueing). Graph retries for up to 4 hours and throttles slow endpoints.
  - **Lifecycle events:** `reauthorizationRequired`, `subscriptionRemoved` and `missed`. After one of these, resync with delta.
  - **Renewal:** `PATCH expirationDateTime`.
- **Google Drive `changes.watch`:**
  - **Request:** a channel `{id (≤64), type: web_hook, address (HTTPS), token (≤256), expiration (ms)}`, lasting at most one week (default one hour).
  - **Notifications:** empty bodies with `X-Goog-Channel-ID`, `X-Goog-Channel-Token`, `X-Goog-Resource-ID` and `X-Goog-Resource-State` (`sync` or `change`) headers. Each one only means "fetch `changes.list` now".
  - **Renewal:** open a new channel, then stop the old one with `channels/stop` (`id` + `resourceId`).
- **Teams:**
  - **SDK:** the Teams SDK for TypeScript (`@microsoft/teams.apps`, Node 22.12+). The Bot Framework SDK is archived (support ended 31 Dec 2025).
  - **Inbound auth:** a Bearer JWT. Keys come from `https://login.botframework.com/v1/.well-known/openidconfiguration` (refresh at least daily). The issuer is `https://api.botframework.com`, the audience is the app id, the `serviceUrl` claim must match, and 5 minutes of clock skew is allowed.
  - **Outbound:** a client-credentials token with scope `https://api.botframework.com/.default`, then a POST to `{serviceUrl}/v3/conversations/{id}/activities`. Thread replies use the `;messageid=` conversation suffix (unverified).
  - **New bots:** no new multi-tenant bot registrations since 31 July 2025; use single-tenant or a managed identity.
- **Mailboxes:**
  - **Gmail:** the read scopes are restricted and need verification plus a CASA assessment if data is stored server-side. Push goes through `users.watch` with a Cloud Pub/Sub topic, renewed at least weekly; changes come from `users.history.list`.
  - **Microsoft Graph:** `Mail.Read` (delegated). Raw MIME is at `/me/messages/{id}/$value`.
- **Customer-managed keys** (envelope encryption: wrap and unwrap a data key):
  - **AWS KMS:** `GenerateDataKey` and `Decrypt`, which can take an encryption context. The shared quota is 10–100k requests per second per region. Disabling the key or revoking access makes `Decrypt` fail.
  - **Azure Key Vault:** `wrapKey` and `unwrapKey` (RSA-OAEP-256).
  - **Google Cloud KMS:** `:encrypt` and `:decrypt`.
  - **Vault Transit** (self-hostable, good for development): `POST /v1/transit/encrypt/:name` and `/v1/transit/decrypt/:name` with base64 data.
- **PII and DLP:**
  - **In code:** regex plus checksum (Luhn for cards, mod-97 for IBAN, SSN area rules, UK NI prefixes) with context words.
  - **External options:** Google Cloud DLP `content:inspect`, or Microsoft Presidio (Python, run as a REST service).
- **SIEM:**
  - **Splunk HEC:** `POST /services/collector/event` with `Authorization: Splunk <token>`.
  - **Datadog:** `POST https://http-intake.logs.<site>/api/v2/logs` with `DD-API-KEY`; up to 5 MB and 1,000 entries per request.
  - **Microsoft Sentinel:** the Logs Ingestion API, `POST {endpoint}/dataCollectionRules/{dcr}/streams/{stream}` with an Entra Bearer token.
  - **Syslog:** over TLS on port 6514 (RFC 5425).
- **Evals:**
  - **Anthropic Message Batches:** `POST /v1/messages/batches` takes up to 100,000 requests or 256 MB and costs 50% of the standard price. Most batches finish within an hour, and results stay available for 29 days as JSONL keyed by `custom_id`.
  - **Judging:** grade each answer against a rubric with an anchored description for every score level. Pairwise comparisons need both orders, because judges favour one position. Calibrate the judge against human labels.
  - **Citations:** check quotes deterministically (normalise, then exact substring), plus a support judgement.
  - **Cost:** sample, cache judgements by input hash, and send offline runs through the Batches API.
