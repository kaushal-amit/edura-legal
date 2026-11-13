# 02 — Persona walkthroughs (product / UX friction)

Analyst: W1 · Date: 13 Nov 2026 · Build: `main` working tree (Phase 12 + uncommitted changes) · Model: real Claude (Sonnet 5.5 on Auto)

Scope: product-level friction (value clarity, onboarding, time to first value, discoverability, workflow fit, trust signals, dead ends, missing next steps). This is not a code-bug list. Where a defect changes what the user experiences, it is noted as a product issue.

Method: scripted Microsoft Edge (Playwright) sessions at 1440×900 with screenshots in `.data/shots/product/` (file names below omit that folder). I walked five personas end to end:

- the **new firm admin** in a brand-new workspace created through `/signup`;
- the **associate** and the **litigator** in the seeded demo workspace (`demo@edura.test`);
- the **in-house / legal ops** user in my own signup workspace, using its public portal;
- the **client guest** in a Space created in my own signup workspace.

Severity scale: **3** = the user is blocked, loses work or is misled (trust risk) · **2** = noticeable hesitation, a workaround or an extra round-trip · **1** = polish or wording.

Environment notes:

- The dev server on :3000 went down partway through persona 5. I finished the guest walkthrough on the production build that was running on :3100, against the same API.
- Some infrastructure messages only appear in development: "Email off", a missing CourtListener token and legislation.gov.uk bot protection. They still matter as product findings, because self-hosted or partially configured customers will see the same screens.

---

## Measured time to value

Machine time is the wall-clock time the scripted browser measured. Human estimates add realistic reading and typing time.

| Milestone | Actions (clicks / keystrokes) | Measured machine time | Realistic human time | Notes |
|---|---|---|---|---|
| Landing → signup → workspace home | 1 CTA + 4 fields + submit | 8.6 s (welcome → home) | ~1 min | Email verification does not block (banner only). Good. |
| **Home → first cited answer** (attach a contract, ask a question) | **5** (+ → Attach files → pick file → type → Enter) | **22.0 s** (18.3 s model) | **~1 min (≈2 min from "Get started")** | Answer had clause-level citations, a side panel with the passage highlighted and "Verified against the source". Excellent. |
| **Home → first review grid** (new project, upload 2 docs, grid) | **10** (New project → name → Create → Upload → pick → Review grids tab → New review grid → name → purpose → Create grid) | **≈45 s** (upload + classify ≈6 s; grid create → "All cells complete" 25.1 s for 2 docs × 8 auto-suggested columns) | **~3 min** | Columns are suggested from "What are you reviewing for?". No hint on the home page that this path exists. |
| Invite first colleague | Settings → Members (Settings has 41 sections) → email → Invite | <5 s | ~1 min to find | The invitation is created but **not delivered** (email off, no copyable link). |
| Ask a question across a 13-document Vault project | 3 (project → Ask tab → question) | 24.1 s, 16 sources | ~1 min | Strong grouped answer. A first attempt was lost when the tab closed mid-answer (see A7). |
| Draft a client email from that answer | 1 prompt | 20.1 s | ~30 s | Opens in an editor with Export → Word (with or without citations). |
| Export to Word | 3 (Open editor → Export → Word) | ~2 s | — | Clean .docx. The contract **redline** export had 0 tracked changes (see A5). |
| Chronology from 3 litigation documents | 5 to create + 4 more to add sources | 37.7 s extraction → 6 facts, 2 inconsistencies | ~2 min | Documents default to *none selected*, so the first attempt creates an empty chronology. |
| Cite check (3 citations pasted) | 2 | 12.1 s | — | **1 of 3 citations detected, 0 resolved** in this environment. |
| Requester submits through the portal | 5 fields + file | 5.8 s | ~1 min | AI triage ran within seconds, but told the requester the attachment was empty (see I5). |
| Guest: invite → signup → first view of shared work | signup (4 fields) + verify | — | ~2 min | Lands on Spaces with one project. No welcome and no "what to do" prompt. |

Headline: **time to first cited answer is about 1 minute and time to first review grid about 3 minutes.** Both are best-in-class once the user knows where to go. The barriers are discoverability and what happens *after* the first output, not speed.

---

## Persona 1 — New firm admin (first run, empty workspace)

Account: `w1.admin@edura.test`, workspace **"Raman & Hale LLP"**. This workspace is left in place.

| # | Step | What happened | Friction | Sev | Suggested product change |
|---|---|---|---|---|---|
| F1 | `/welcome` (`p1-01-welcome`) | Clear value proposition: "Legal work, done with sources you can check". Nine capability blocks, Get started. | Nine blocks list features rather than outcomes. Nothing says what you can do in your first 5 minutes. | 1 | Add a "Your first 5 minutes" strip: upload a contract → cited answer → review grid. |
| F2 | `/signup` (`p1-02`, `p1-03`) | 4 fields, inline password policy, 1 click. | The workspace field hint says "Ignored if you were invited to an existing workspace". This is untrue: the invited guest in persona 5 still got their own empty workspace (G1). No question about role, practice area or jurisdiction, so nothing downstream can be tailored. | 2 | Ask "What do you mainly do?" (litigation / transactional / in-house / ops) and the default jurisdiction. Use the answers to order the navigation, suggested workflows and research sources. |
| F3 | First screen (`p1-04-first-screen`) | Assist home: greeting, composer, 4 chips, 6 suggested workflows, verify-email banner. | The workspace is empty, but there is no onboarding checklist, no sample matter and no "try it with a sample contract". The left rail shows **18 destinations** (plus Settings with 41 sections). Most suggested workflows need documents the user has not uploaded yet. | 2 | Add a dismissible first-run checklist (Upload a document · Ask a cited question · Build a review grid · Invite a colleague · Connect email/SSO). Offer an optional sample project. Collapse Monitor/Automate/Admin until they are used. |
| F4 | "Email off" pill (`p1-20-email-pill`) | A dialog reads: "Set EMAIL_TRANSPORT=smtp (with SMTP_URL) or postmark on the server". | Server configuration language shown to a lawyer-owner. The amber pill appears on every screen and has no owner-friendly action. | 1 | For non-technical owners, say "Email delivery isn't set up. Invitations and notifications won't reach people." and link to setup or support. Keep variable names in the admin docs. |
| F5 | Attach + ask (`p1-06`, `p1-07`, `p1-08`) | 5 actions, 22 s, cited answer with useful caveats (Effective Date undefined, UCTA not analysed). | The attached file is **not saved to Vault** and nothing offers to keep it. The answer header says **"Sources · 2"** for one document (it counts passages). | 2 | After an answer about an attached contract, offer next steps: **Save to a Vault project · Review against a playbook · Extract into a review grid**. Label sources as "2 passages · 1 document". |
| F6 | Citation click (`p1-09-citation-click`) | Side panel with the highlighted passage, "Verified against the source", and every statement citing it. | No friction. This is the product's strongest trust signal, but it is only discovered by clicking a small superscript. | 1 | Briefly highlight citations on the first answer ("Click a number to see the exact passage"). |
| F7 | Vault → New project (`p1-11`, `p1-12`) | The dialog explains what a project is. The empty project has drag-and-drop and lists supported file types. | — | — | — |
| F8 | Upload (`p1-13-uploaded`) | Files were Ready in about 3 s and **auto-classified** ("Services agreement", "Master supply agreement"). | No call to action after upload. The user must know to open the "Review grids" or "Ask" tab. | 2 | After the first upload, show a toast or banner: "2 documents ready — **Ask a question** or **Compare them in a review grid**". |
| F9 | New review grid (`p1-15-new-grid-dialog`) | All documents selected by default. "What are you reviewing for?" suggests columns. | Good. Before creating, the user cannot see which columns will be made ("2 documents × suggested columns"). | 1 | Show the suggested columns inline before Create. |
| F10 | Grid result (`p1-17-grid-done`) | 8 typed columns, all complete in 25 s. | Values are neutral: no red/amber flags, even for Beacon's free assignment to successors or uncapped data-protection liability. Dates show as `2024-01-14` rather than "14 January 2024". At 1440 px the important "Liability cap" column is off-screen. "Sync" is unexplained. There is no summary of what the grid means. | 2 | Add an optional risk layer (flag cells against a playbook or the stated purpose), a "Summarise red flags" action, lawyer-style dates, a pinned first column, and a tooltip on Sync. |
| F11 | Invite (`p1-18-members`, `p1-19-invited`) | The invitation is pending: "The person joins … when they sign up with the invited email address." | With email off, the invitee is **never told**. There is no copyable invite link and no warning on the Members page. Inviting is only reachable through Settings, and nothing on the home page prompts the owner to invite colleagues. | 2 | Add a "Copy invite link". Warn inline when email delivery is off. Add "Invite your team" to the first-run checklist. |
| F12 | Empty states (`p1-empty_*`) | Vault, Matters, Contracts, Spaces and Intake explain the next action. Contracts says "Two example playbooks … are ready to use". | Good overall. Review grids ("Create a review grid from a Vault project") gives no button to get there. | 1 | Add a "Go to Vault" button, or create a standalone grid from that page. |
| F13 | Insights, empty (`p1-empty_insights`) | KPI tiles. "Hours saved: Not set — Set the ROI assumptions below" (7 minute fields + hourly rate). | The owner's most important number, value, is blank by default, while AI cost is shown first. | 2 | Pre-fill industry-default minutes per action (editable) so hours saved appears from day 1. Put value before cost. |
| F14 | Settings (`p1-empty_settings`) | 41 sections in 6 groups, with a filter. | Overwhelming for an admin on day 1. Nothing shows what is set up and what is not. | 2 | Add a "Workspace setup" overview card: members, email, SSO, playbooks, sources, billing, each with a status and a link. |

---

## Persona 2 — Associate (daily work), demo workspace

| # | Step | What happened | Friction | Sev | Suggested product change |
|---|---|---|---|---|---|
| A1 | Home (`p2-01-demo-home`) | "Continue where you left off" shows recent threads, Vault projects and grids. | Good. No "My tasks due" or matter deadlines on home, although the matter has dated tasks (13 Nov due today). | 2 | Add a "Today" card: my tasks due, reviews awaiting me, intake assigned to me. |
| A2 | Matters → "Northwind Q4 renewals" (`p2_matters`, `p2-02-matter`) | Phase board (Intake/Review/Negotiation/Signature), 9 tasks, agent tasks with review gates. | The matter is **not the hub of the work**. Its tabs are Board, Contracts, Facts and Discussion only. There are no Documents, Threads, Drafts or Grids tabs, although the matter links a Vault project. | 3 | Make the matter the hub: tabs for Documents (the linked project), Threads, Drafts, Grids, Research and Chronologies, plus an "Add existing…" picker on each. |
| A3 | Matter → Contracts tab (`p2-04-matter-contracts`) | "No contracts on this matter". | The MSA reviewed for the same client and project exists but is not linked. The only action is "Go to Contracts", and there is no way to attach an existing review from here. | 2 | Offer "Link existing contract". Auto-suggest links by client or Vault project. |
| A4 | Task "Produce the MSA issues list" (`p2-03-matter-task`) | Assigned to Agent with workflow "MSA Issues List" and "Run agent". | An issues list already exists in the contract review (11 findings). The matter task does not know about it, so the user may pay for and review the same work twice. | 2 | When a matching contract review exists, offer "Use existing review as the output" or "Attach review". |
| A5 | Contract review (`p2-06-contract`, `p2-08-contract-summary`) | Excellent structure: Deviates / Needs review / Not found; risk per clause; clause text; assessment; precedent; suggested redline with Accept / Edit / Reject; verified source. | 1) The review says **"The party we act for is not stated, so the redline is drafted neutrally"**, but the upload dialog (`p2-09-upload-contract`) never asks. The linked matter's client is the *Supplier*, while the playbook is "SaaS MSA (customer)". 2) Jargon: "Outside the ladder"; "Not found" (a lawyer says "Missing"); unlabelled coloured counters "• 4 • 1 • 6". | 3 | Add **"We act for"** (party and role) to contract upload, prefilled from the matter client. Warn when the playbook side conflicts with it. Rename "Not found" → "Missing", "Outside the ladder" → "Outside playbook positions". Label the counters. |
| A6 | "…" → Export redline (`p2-07-contract-menu`) | Downloaded `Master-Services-Agreement-redline-v1.docx`. | The file contained **0 tracked changes**, because no finding had been accepted. No warning was shown. A lawyer could send the counterparty an unchanged document believing it is the mark-up. The export is also hidden in an overflow menu. | 3 | Before export: "0 of N suggested redlines accepted — Accept all / Export suggestions as tracked changes / Export clean". Promote "Export redline" to a primary button. |
| A7 | Vault project → Ask (`p2-12-project-ask`, `p2-13-project-answer`) | Suggested prompts. Answer in 24 s grouped 13 agreements with 16 citations and sensible caveats. | 1) **Closing the tab mid-answer stopped generation** ("(Response stopped.)"). The user must ask again, and a "Remember this?" memory prompt still appeared over the stopped answer. 2) The answer again had to guess **"Who 'we' are"**. 3) The output is naturally a table of 13 rows, but there is no "Open as review grid". | 2 | Keep generation running on the server after the tab closes, then notify on completion. Suppress memory prompts on failed answers. Add an "Open as review grid" next step for list-shaped answers. |
| A8 | Draft client email (`p2-14-draft`) | "Draft document" card → editor with formatting and "All changes saved". | 1) The **Drafts panel says "No drafts in this thread"** while a draft document exists (`p2-15-draft-export-menu`): two different things are both called "draft". 2) The client email keeps "[1]" citation markers and "Dear [Name]", although the client is known. The preview renders as `Dear \[Name\]`. 3) There is no "Save to matter" and no "Open in Outlook / copy as email". | 2 | Unify drafts into one list. For email-type drafts, strip citation markers by default and fill names from the matter. Add "Copy as email / Send via Outlook add-in" and "File to matter". |
| A9 | Export to Word (`p2-16-editor-export`) | Export → "Word with citations / without citations" → clean .docx. | Good. Assist answers have a second export icon with different options (Word / Excel / PowerPoint / PDF), so there are two export menus. | 1 | Use one export component with the same options everywhere. |

---

## Persona 3 — Litigator, demo workspace

| # | Step | What happened | Friction | Sev | Suggested product change |
|---|---|---|---|---|---|
| L1 | Chronologies list (`p3_chronologies`) | Seeded chronology shows "Sources 0 · Facts 6". | Accepted facts with **no source** ("This fact has no source passage", `p3-01-chronology`) are not visually flagged. That undermines the "sourced chronology" promise. | 2 | Flag unsourced facts with a badge and a filter. Optionally require a source or a note to accept. |
| L2 | New chronology (`p3-02`, `p3-03`) | **Perspective** field ("Whose side you act for…") is excellent. Picking a project lists its documents. | Documents default to **0 of 3 selected** (review grids default to all). Creating gives an empty "Not started" chronology (`p3-04-chron-result`). | 2 | Default to all processed documents. Block Create, or warn, when no documents are selected. |
| L3 | Sources → Add sources (`p3-05`, `p3-06`) | Dialog to pick a project and files. | The project shows "Choose a project…" although the chronology is already linked to one. The user re-selects it, ticks "Add every processed file", then Add: 4–5 extra actions. | 2 | Preselect the linked project. Make "all files" the default. |
| L4 | Extraction (`p3-07`, `p3-08-chron-facts`) | Progress "0 of 3 documents read". 6 facts in 38 s with source quotes, people, issues and **2 inconsistencies**. Keyboard triage (A/R). | Two near-duplicate facts (both 20 May 2024, the same email) are not merged or flagged. | 1 | Suggest merges for same-date, same-source facts. |
| L5 | Research form (`p3_research`, `p3-09-research-home`) | Jurisdiction and source pickers, search budget, plan approval before running. | The form exposes source plumbing: "Needs a CourtListener token", "legislation.gov.uk Unavailable … bot protection", "Web search: Not enabled for this workspace", "Set COURTLISTENER_TOKEN". In this setup **a US litigator has no case law**. For a question about internal MSAs, SEC EDGAR, EUR-Lex and eCFR were selected anyway. | 3 | Move source setup into Settings → Integrations with an owner-friendly connect flow. Tell members "Case law not connected — ask your admin". Choose default sources from the question (Vault-only questions should not search EDGAR). |
| L6 | Research report (`p3-10-research-report`) | Summary, analysis table, authorities, open questions, next steps. "Continue in Assist", "Export .docx", "Cite check report". | Heading "**q1:** Termination notice periods…" leaks a plan-step ID. With a 2-search budget it marked as "uncertain" two agreements whose parties Assist had found. | 1 | Hide step IDs. Show "Searched 2 of 12 budget — run deeper?" when results are thin. |
| L7 | Cite check (`p3-11-citecheck-tab`, `p3-12-citecheck-result`) | 12 s. Banner: "citations were found by pattern only". | **Only 1 of 3 citations detected.** It missed the English report citation *Hadley v Baxendale (1854) 9 Exch 341* and the state reporter *84 N.H. 114*. The one found was "Not resolved". The deliberately mis-applied authority was not questioned. There is no way to delete a cite check run. | 3 | Support UK/Commonwealth and state reporter formats. Show "x citations found, y could not be checked". Add a proposition-support check that compares the sentence with the cited holding. Add Delete. |

---

## Persona 4 — In-house counsel / legal ops (own workspace + public portal)

| # | Step | What happened | Friction | Sev | Suggested product change |
|---|---|---|---|---|---|
| I1 | Intake queue (`p4-01-intake`, `p1-empty_intake`) | Triage / My tasks / All / Resolved, with filters. Four default request types with SLA targets (NDA 48 h, Vendor/DPA 72 h, Policy 120 h, Marketing 24 h). | Good defaults. The empty demo queue gives no sample request to explore. | 1 | Seed one example request in new workspaces, or offer "Submit a test request" that opens the portal. |
| I2 | Portal and routing (`p4-02-portal-routing`, `p4-03-portal-enabled`) | Lives in Settings → Intake. One toggle + Save gives a public link. | The settings page states "**No email is sent; the link is the only way back.**" There are no routing rules by default, so everything lands Unassigned. | 3 | Email the requester a confirmation and their private link (or use SSO for internal requesters). Offer a starter routing rule ("All requests → me"). |
| I3 | Portal form (`p4-04`, `p4-05`) | Clean form with type-specific fields (vendor name, personal data). | No "Needed by" field: the requester typed "need sign-off by Friday" in the title. The required "Vendor name" was accepted blank. | 2 | Add an optional "Needed by" date that feeds the SLA. Enforce required type fields. |
| I4 | Confirmation (`p4-06-portal-submitted`) | "Your reference is REQ-0001. Save this private link … We do not email it, and it is **shown only once**." | Business requesters will lose the link, and their only way to see questions from Legal goes with it. | 3 | As in I2: email the link and allow lookup by email + reference. |
| I5 | AI triage (`p4-08-request-detail`) | Within seconds: summary, flags ("Unrestricted assignment to affiliates", "Personal data involved"), suggested type, priority High. | It said "**the attachment provided is empty**" (it ran before the file was processed; the file is 1.2 KB of text). It then **automatically messaged the requester** asking them to re-attach and for the vendor name already in the title. Status changed to "Waiting for requester" without a lawyer seeing it. The message renders as raw "- " bullets. | 3 | Wait for attachments to be processed before triage. Hold AI-written messages to requesters as drafts for lawyer approval (workspace setting). Render markdown. |
| I6 | SLA | "Due in 3d" from the type's 72 h target. | Ignores "by Friday", and today was Friday. | 2 | Parse deadlines from the request text. Show the SLA and the requested date side by side, and flag conflicts. |
| I7 | Routing "Run now → Contract review" (`p4-10-route-done`) | No contract was created. A second automatic message to the requester: "Please attach the contract as a Word (.docx) or PDF file". | Dead end. The contract upload dialog accepts text files, so the routing rule is stricter than the product. The lawyer sees no on-page error, and the requester is asked again for something they already supplied. | 3 | Accept every format that contract upload accepts. If routing fails, show the reason to the lawyer and do not message the requester. |
| I8 | Insights (`p4-11-insights-demo`, `p1-empty_insights`) | KPIs, actions by feature, cost by matter, ROI calculator, "Features not enabled yet" nudges. | 1) **Hours saved "Not set"** by default, while cost ($5.04) is prominent. 2) **No intake metrics**: volume, SLA met %, cycle time, requests by department. 3) Chronology, Research and Intake showed **0 actions** right after I had used them, so value is under-reported for litigation and intake users. 4) Token counts use lakh grouping ("4,67,919") in an English UI. | 2 | Default ROI assumptions. Add an intake/SLA panel. Count every feature in actions. Format numbers per workspace locale. |

---

## Persona 5 — Client guest via a Space (own workspace)

Setup as host, in 4 actions: Spaces → New space (name + external party) → share the Vault project ("can edit", note "Supplier contracts for your review") → add guest `w1.client@edura.test`. The guest then signed up and verified.

| # | Step | What happened | Friction | Sev | Suggested product change |
|---|---|---|---|---|---|
| G1 | Guest signup | Signup required a "Workspace name". It created a **separate empty workspace "Northbridge Retail" owned by the guest**, then verification joined them to the firm's workspace as a guest and switched to it. | The client now owns an unused workspace (billing and confusion risk). As noted in F2, the signup hint says the field is ignored when invited. | 2 | Detect pending invitations from the email before signup, hide the workspace field, and don't create a workspace for invited guests. |
| G2 | Landing (`p5-07-guest-landing`) | Lands on Spaces: "Shared rooms with Raman & Hale LLP. You see only what both sides have approved." The left rail shows only Matters and Spaces. | No welcome, no note from the firm on landing, no "what you need to do" (review, approve, upload). The guest has no notifications, although they were added to a Space. | 2 | Add a guest home: the firm's message, items needing my approval or comments, requested documents, and key dates. Notify on join. |
| G3 | Space (`p5-08-guest-space`) | Resources / Members / Activity. 1 approved project with the host's note. | The header promises "**Two-sided approval**", but the project became visible as *Approved* without guest approval, because it was shared before the guest joined. Guests cannot share items into a Space ("Guests cannot share resources into a space"). There is no Discussion tab to message the firm. | 2 | Ask a new guest to confirm items shared before they joined, or reword the promise. Add a Space discussion tab and a "Send documents to the firm" request flow. |
| G4 | Shared project (`p5-09-guest-project`, `p5-10-guest-ask`, `p5-11-guest-grids`) | "Shared · edit". The guest can upload, create folders, **Ask (AI) over the firm's documents and create review grids**. The firm's grid "Supplier key terms" is visible. | Breadcrumbs say "Work › Vault" and "Practice › Spaces", which is firm jargon to a client. The host's share dialog does not say that "edit" includes AI use billed to the firm. | 2 | Rename guest breadcrumbs to "Shared with you". Split share permissions: view / comment / upload / use AI. Show guest AI usage in Space analytics. |
| G5 | Matters (`p5-13-guest-matters`) | "Matters shared with you will appear here." | Fine. | — | — |

---

## Cross-cutting top 15 product improvements

Ranked by user impact (how many users, and how often it costs time or trust). Effort: S ≈ days, M ≈ 1–2 weeks, L ≈ several weeks.

| Rank | Improvement | Evidence | Impact | Effort |
|---|---|---|---|---|
| 1 | **"We act for" as a first-class field** on matter, contract upload and Assist scope (party + role). Prefill from the matter client, warn on playbook-side conflict, and pass it to review, Assist, research and drafting. | A5, A7, L2 (chronology already has it) | Very high: every contract review and many answers | M |
| 2 | **Guard the redline export**: warn when 0 suggestions are accepted, offer "export suggestions as tracked changes", and make Export redline a primary button. | A6 | Very high (risk of sending an unchanged document) | S |
| 3 | **Intake: never auto-message requesters without lawyer approval, and triage only after attachments are processed.** Accept all contract formats in routing; show routing failures to the lawyer. | I5, I7 | High (trust with the business; dead end) | S–M |
| 4 | **Requester communication**: email the confirmation and private link, allow lookup by email + reference, add a "Needed by" date that feeds the SLA. | I2, I4, I6 | High for in-house | M |
| 5 | **Next best action after every output**: after an answer → save file to Vault / review against playbook / extract to grid; after upload → Ask / Build grid; after a grid → Summarise red flags; list-shaped answer → Open as grid. | F5, F8, F10, A7 | High (turns one-off answers into workflows) | S–M |
| 6 | **First-run onboarding**: role question at signup, setup checklist (upload → ask → grid → invite → email/SSO), optional sample project, progressive navigation. | F2, F3, F14 | High (activation) | M |
| 7 | **Matter as the hub**: Documents, Threads, Drafts, Grids, Research and Chronologies tabs, "link existing" pickers, auto-link by client or project, reuse an existing review for matching agent tasks. | A2, A3, A4 | High for firms | L |
| 8 | **Case law and cite check that work for litigators**: admin-level integration setup instead of env vars, member-facing "not connected" messaging, UK/Commonwealth and state reporter detection, "x of y could not be checked", proposition-support check, delete runs. | L5, L7 | High for litigation (a core promise) | M–L |
| 9 | **Show value by default**: prefilled ROI minutes, hours saved before cost, count every feature (chronology, research, intake), intake SLA dashboard, per-item "≈ time saved" on grids and reviews. | F13, I8 | High for buyers and renewals | S–M |
| 10 | **Background-safe AI runs**: answers continue on the server when the tab closes, with a notification when ready. No memory prompts on stopped answers. | A7 | Medium–high | M |
| 11 | **Invite that works without email**: copyable invite link, inline warning when delivery is off, invite step on home. Invited guests should not get their own workspace. | F11, G1 | Medium–high (team expansion) | S |
| 12 | **Guest home and two-way Space**: welcome note, "needs your action" list, Space discussion, guest document upload or request, granular share permissions (view / comment / upload / AI), consistent two-sided approval. | G2, G3, G4 | Medium–high (client-facing quality) | M |
| 13 | **Unify drafts and exports**: one Drafts list including Assist-generated drafts, client-email mode without citation markers and with names filled, one export menu, "send via Outlook / file to matter". | A8, A9 | Medium | S–M |
| 14 | **Review grid risk layer and readability**: flag cells against a playbook or stated purpose, red-flag summary, lawyer date format, pinned columns, explain Sync. | F10 | Medium | M |
| 15 | **Lawyer-language and consistent defaults pass**: "Missing" not "Not found"; "Outside playbook positions"; labelled counters; "2 passages · 1 document"; no env var names or plan-step IDs; chronology documents default to all and the linked project is preselected; flag unsourced accepted facts. | A5, F4, F5, L1–L3, L6 | Medium (cumulative polish and trust) | S |

---

## Cleanup and artefacts

**Demo workspace (`demo@edura.test`).** I deleted my test Assist thread (project question + draft email) and my test chronology "W1 test — Orion v Helix facts". One cite check run (Hadley / Brown / Hawkins text) remains, because the product has no way to delete cite checks (see L7). I accepted, rejected and edited nothing in the seeded contract review; the redline export only downloaded a file.

**Own signup workspace, left in place.** Workspace **"Raman & Hale LLP"**, owner **`w1.admin@edura.test`**. It contains:

- Vault project "Northbridge supplier contracts" (2 files);
- review grid "Supplier key terms";
- one Assist thread;
- the public portal (enabled) and request REQ-0001;
- Space "Northbridge Retail — supplier renewals" with guest `w1.client@edura.test`;
- a pending invitation for `w1.associate@edura.test`.

The guest's signup also created an empty workspace "Northbridge Retail" owned by `w1.client@edura.test`. Test credentials are kept outside the repo in the analyst's session scratchpad.

**Screenshots:** `.data/shots/product/p1-*` (first run), `p2-*` (associate), `p3-*` (litigator), `p4-*` (in-house/intake), `p5-*` (guest).
