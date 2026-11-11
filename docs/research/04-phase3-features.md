# Phase 3 research: Facts & Chronologies, Intake, Office add-ins, mobile

Researched 2026-11-11 from public pages (help-center pages need a login, so those details come only from search snippets). [S] means stated on the page; [I] means inferred. Everything is paraphrased; Edura's design is original.

## Facts & Chronologies and Fact Graph

- **Sources:** https://www.harvey.ai/platform/facts-and-chronologies and https://www.harvey.ai/blog/fact-graph-for-litigation-disputes-internal-investigations (published Nov 5, 2026).
- **Facts:**
  - Turns a matter's document record into structured facts. Each fact links to the exact source line [S].
  - Facts link to people, events, issues and other facts. Events far apart in time can be connected ("who knew what and when") [S].
  - Inconsistencies are flagged when new documents arrive, including new evidence that fills a gap or challenges an earlier account [S].
- **Work product:**
  - It drafts chronologies, witness interview outlines, deposition memos, hearing or trial prep, memos and briefs, all linked to sources [S].
  - When the record changes, it updates that work product and flags earlier work that is now outdated [S].
- **What stays together:** facts, sources, review decisions and work product. The audit log shows how information was assessed [S].
- **Interface:** a litigation fact table with a fact detail panel [S]. No columns, enums or confidence scores are published [S].
- **Status:** early access, aimed at disputes, litigation and investigations [S].

## Intake

- **Sources:** https://www.harvey.ai/platform/intake and https://www.harvey.ai/blog/harvey-intake-claude-for-legal-artifact (Oct 28, 2026).
- **Capture:** requests arrive from email, Jira, Slack, ServiceNow and DMS channels, with context and attachments. Updates go back to the original channel [S].
- **Requesters without a seat:** they can open requests, add details, ask questions, check status and see results [S].
- **Configuration:** request types, required details per type, escalation triggers, and default owners and reviewers per type [S].
- **Routing:** team-defined rules send each request to an approved agent, a solution (Contract Intelligence) or a lawyer [S].
  - Agents gather missing context, run, and escalate to a lawyer for review [S].
  - Contracts are handed to Contract Intelligence and followed through negotiation, signature and renewal [S].
- **Team queues:** a shared triage queue with assignment and rebalancing, and a "My Tasks" view per lawyer [S].
- **Audit:** a full trail of each request, the AI's work, the team's review and the final response [S].
- **Named examples:** sales contracts, vendor agreements and DPAs against approved positions, HR policy questions with cross-border escalation, marketing claims with high-risk escalation [S].
- **Not published:** status values, data fields and limits [S].

## Word add-in

- **Sources:**
  - https://www.harvey.ai/platform/ecosystem
  - Blog: "Improved Word experience" (Nov 18, 2025)
  - Blog: "Run custom agents in Microsoft Word" (Sep 23, 2026)
- **How edits work:** the AI returns a list of suggestions, each naming one change, with a preview [S].
  - Each one can be applied, applied with a comment, or discarded; or all can be applied at once [S].
  - Applied edits go in as Word tracked changes [S].
  - Threads can be reopened later [S].
- **Context:** the open document, on highlighted text or the full document. Other Vault documents can be pulled in [S].
- **Tools:**
  - Playbook review covers all changes, including ones not tied to a playbook rule [S].
  - Other tools: Redact (PII), Translate, Proofread, Convert to Template, Fill Template, and Review Definitions [S].
- **Other:** versions can be saved to Vault, linked to the matter [S]. It accepts .docx and PDF [S, snippet]. Admins deploy it through the Microsoft 365 Admin Center [S, snippet].

## Outlook add-in

- **Source:** https://www.harvey.ai/platform/ecosystem.
- **What it does:** summarises email threads, meetings and priorities; drafts first-pass replies from documents; flags messages that need the user's judgement [S].

## Mobile

- **Source:** https://www.harvey.ai/platform/ecosystem.
- **Platforms:** native iOS and Android apps [S].
- **What it does:** dictate queries, scan documents, draft responses, review past work, search documents, verify sources, with secure login [S].
- **Edura's version:** a responsive, installable PWA. It uses the camera for scanning and the browser's speech recognition for dictation [I].
