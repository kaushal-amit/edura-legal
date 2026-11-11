# Phase 4 research: research and citator, Agent Builder, precedent bank, channels and DMS

Researched 2026-11-11 from public pages. [S] means stated on a fetched page; [I] means inferred or seen only in a search snippet. Everything is paraphrased; Edura's design is original.

## 1. Deep research and cite checking

- **Deep research** (blog, Nov 4, 2025, https://www.harvey.ai/blog/introducing-harvey-deep-research):
  - It plans a research strategy first [S].
  - It searches iteratively across many sources (public, proprietary, Vault, DMS), and sources can be added or swapped mid-thread [S].
  - The output is a citation-backed report covering context, timelines, stakeholders and next steps [S].
- **Harvey Graph** (Oct 19, 2026, snippet): a citation graph over US case law. Precedent flags, cite checking and law-evolution tracking are announced as **coming**, not shipped [I].
- **Research inputs:** the agent uses court, judge, procedural posture, disposition and subsequent history as retrieval inputs (Sep 22, 2026, snippet) [I].
- **No published treatment categories:** none were found for flags. LexisNexis's Shepard's remains a separate, licensed citator [S].
- **Edura's design:**
  - A free-source citator over CourtListener citation links.
  - Treatment (followed, distinguished, criticised, overruled) is *classified by the model from the citing passages* and shown with the passage as evidence, never as an authoritative flag [I].

## 2. Agent Builder

- **Source:** blog, Mar 9, 2026, https://www.harvey.ai/blog/introducing-agent-builder, and the agents release notes.
- **What an agent is:** shareable custom agents for teams and practice areas.
  - A template defines the output structure [S].
  - Agents work toward a goal rather than fixed steps, ask for missing context, iterate on feedback and chain tasks [S].
- **Nudges:**
  - The agent surfaces decisions and asks for predefined critical inputs, and confirms before actions such as editing documents [S].
  - When a request matches an agent the user can run, the agent is suggested automatically (Oct 14, 2026) [S].
  - Sources (vaults, review tables, knowledge sources, connectors, agents) are suggested, and a request can produce several outputs [S].
- **Sharing and governance:**
  - Sharing levels are Run, View, Edit and Full access (Mar 11, 2026) [S].
  - Saved agents are usable at once; admin approval is needed only at the sharing levels the firm chooses (Oct 14, 2026) [S].
  - Publishing needs approval, admins get an oversight dashboard, and agents can be exported [S].
- **Content and planned features:**
  - Files, sources and review tables can be attached as context (Oct 28, 2026) [S].
  - Parallel background execution and scheduling are described as **planned** [S].

## 3. Contract precedent bank and benchmarking

- **Sources:** https://www.harvey.ai/platform/contract-intelligence and https://www.harvey.ai/blog/contract-review-agents-in-harvey (Sep 10, 2026).
- **Precedent bank:**
  - Executed deals feed a precedent bank. During review, the agent shows how the counterparty's pushback compares with positions accepted in executed deals [S].
  - The benchmark sits beside each redline, clause by clause, with reasoning and citations [S].
  - Labels: aligned with standards, push-back points, escalations [S].
- **Recommended playbook changes:**
  - The agent compares completed deals with current standards and flags positions that lag recent deals. Example: several NDAs accepted a term that is still flagged, so a new standard is proposed [S].
  - The recommendations are for team review and are never applied automatically [S].
- **Portfolio:** trends in liability caps, IP and governing law, and drift from market. Reporting covers risk exposure, negotiation patterns, review volume and turnaround [S].
- **Benchmark source:** the firm's own precedent, not external market data [I]. An executed contract may hold a one-off concession, so the benchmarks need a count and recency, not a single example [I].

## 4. Channels and DMS

- **Agentic DMS search** (Sep 30, 2026): iManage, SharePoint and Google Drive [S].
  - Each user's source-system permissions apply [S].
  - Search can be narrowed by site, folder, drive, author or exact phrase [S].
  - With large result sets it pauses for review [S].
  - Results enter the thread with links to the files [S].
- **Sync:** the exact sync mechanics are not stated. Snippets suggest iManage folders sync to a Vault daily or on demand, with iManage remaining the system of record [I].
- **Outlook:** covered in Phase 3.
- **Slack:** listed as a connector (searching messages and files). No public setup page for Slack or Teams bots was found [S].
- **Edura's design:**
  - One-way folder sync into Vault (Google Drive, SharePoint/OneDrive), honouring the source system's permissions.
  - Inbound email for Intake and Matters (an address per workspace; replies update the request or task).
  - A Slack bot that answers in threads and can create Intake requests.

## 5. Technical findings (APIs)

Researched 2026-11-11 from official documentation where reachable. "Unverified" means it came from a search snippet or memory and must be checked before relying on it.

- **CourtListener REST v4:**
  - **Auth:** `Authorization: Token <token>`.
  - **Citation lookup:** `POST /api/rest/v4/citation-lookup/`, form field `text` (≤ 64,000 characters), or `volume`/`reporter`/`page`. It returns an array with `citation`, `normalized_citations`, `start_index`, `end_index` and `status` (200, 404, 300 ambiguous, 400 unknown reporter, 429), plus `clusters`. The limits are 60 valid citations a minute and 250 per request. Statutes, id. and supra are not looked up.
  - **Citation graph:** `/api/rest/v4/opinions-cited/?cited_opinion=<id>` gives the opinions that cite X, with `depth` (how many times). `citing_opinion=<id>` gives what X cites. Parallel citations make the graph imperfect.
  - **No treatment data:** there is nothing like overruled, followed or distinguished. Treatment must be derived from the citing opinions' text.
  - **Search:** `GET /api/rest/v4/search/?q=…&type=o`. Paginate with cursor `next` URLs. The fields include `caseName`, `dateFiled`, `court`, `absolute_url`, `citation[]` and `citeCount`.
- **Google Drive v3:**
  - **Scopes:** `drive.file` only sees files picked in the Google Picker (a picked folder grants its contents, unverified). `drive.readonly` is a restricted scope that needs Google verification, and possibly a security assessment, when data is stored on servers.
  - **Changes:** `changes.getStartPageToken`, then `changes.list` following `nextPageToken`. `changes.watch` push notifications need a valid-certificate HTTPS address, last at most a week with no auto-renewal, and arrive with empty bodies that only signal to poll.
  - **Google Docs** have to be exported (`files.export`) to docx or pdf.
- **Microsoft Graph:**
  - **Delta:** `/drive/root/delta` or `/drives/{id}/items/{id}/delta`, following `@odata.nextLink` until `@odata.deltaLink`. Track items by id. A 410 means start again with a full resync (unverified). Shared folders need their own delta.
  - **Permissions:** least privilege is `Sites.Selected` (application, per-site admin grant). The delegated choice is `Files.Read.All` (unverified table).
  - **Download:** `/content` redirects to a pre-authenticated URL (unverified).
  - **Webhooks:** they need a public HTTPS endpoint with a `validationToken` echo and expire after a few days (unverified).
- **Inbound email:**
  - **Postmark** posts JSON: `From`, `To`, `Subject`, `MessageID`, `TextBody`, `HtmlBody`, `StrippedTextReply`, `Headers`, and `Attachments` (base64 `Content`). It retries on non-200 and stops on 403. Authentication is usually basic auth in the URL (unverified).
  - **Mailgun** signs with HMAC-SHA256 over timestamp + token, using the signing key.
  - **SendGrid Inbound Parse** sends multipart, with an optional ECDSA signature.
  - **Polling instead:** ImapFlow and mailparser can poll a mailbox.
  - **Threading:** `Message-ID`, `In-Reply-To`, `References`.
- **Slack:**
  - **Signatures:** HMAC-SHA256 of `v0:<timestamp>:<raw body>` with the signing secret gives `X-Slack-Signature: v0=<hex>`. Reject anything older than 5 minutes and compare in constant time.
  - **Socket Mode** needs no public endpoint (it uses an `xapp-` token).
  - **Scopes:** `app_mentions:read` and `chat:write`. Thread replies use `thread_ts`.
- **Teams:** the Teams SDK for TypeScript (`@microsoft/teams.apps`, 2.x). It needs an Azure Bot registration, a public messaging endpoint and a Teams app manifest.
