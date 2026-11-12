# Functional QA, 2026-11-12 (agent Q1)

Method: Playwright (Edge) driving the running app at 1440 px, spot checks at 390 px. Demo account, localhost only.
Screenshots: `E:\edura-legal\.data\shots\qa\`. Scripts were scratch only; nothing in the repo was fixed.
Note: the API is proxied through `localhost:3000/api`, so network checks looked at `/api/*` on the web origin.

## Bugs and findings

| # | Journey | Step | Expected | Actual | Severity | Repro | Screenshot |
|---|---|---|---|---|---|---|---|
| 1 | 9 Settings | Plan tab (Plan & Billing group) | Plan page loads | "Something went wrong - Cannot GET /api/billing/overview". `/api/billing/status`, `/plans`, `/overview` all 404 on every page load (also fires on every app page as a 404 in the console). While the web code was mid-edit, the nav showed raw keys `billingP11.tabs.plan`, `SETTINGS.GROUPS.BILLING` plus `MISSING_MESSAGE` errors (12 dev issues); labels were fixed on re-check, the 404 remains | major | Sign in, open `/settings?tab=plan` | `settings-plan.png`, `settings-features.png` (raw keys visible) |
| 2 | 7 Workflows | Run built-in workflow on demo data | Demo Vault files selectable | Contract Summary, Client Alert, Legal Research Memo, Lease Abstract accept only .pdf/.docx. Every demo file is .txt, so all 13 Northwind files show "Type not accepted" and 0 can be selected. Vault upload says text files are supported. Only Deposition Outline accepts .txt | minor (major for demos) | Workflows > Contract Summary > Run workflow > project "Northwind" | `wf-run2.png` |
| 3 | 10 Global | Ctrl+K search | Finds all item types | "Harbor Freight" (chronology) and "termination notice periods" (research run) return "Nothing you can access matches". Threads, projects, matters, contracts, grids are found | minor | Ctrl+K, type `Harbor Freight` | n/a |
| 4 | 6 Spaces | Share a resource dialog | Excludes deleted items | A project moved to the recycle bin ("QA Test Project") is still listed as shareable | minor | Delete a project, open a space > Share a resource | `space-share.png` |
| 5 | 9 Settings | Profile > change name | Name editable | Name is read-only text (no input, no save). Cannot change or "change back" | minor (gap) | `/settings?tab=profile`, click Name | `probe_settings_tab_profile.png` |
| 6 | 7 Workflows | Run page model | Matches plan | Plan says "Deep (claude-opus-5-5)"; the run page then shows "claude-sonnet-5-5" | minor | Run Deposition Outline on Orion, compare Properties before and after approval | `wf-plan.png`, `agent-run-wait.png` |
| 7 | 7 Workflows | Plan step 2 text | Resolved query | Step shows the raw placeholder `{{inputs.witness}}` even after the step ran | minor | Same run | `agent-run-wait.png` |
| 8 | 2 Assist | Citation markers | Numbered from 1 | Answer with 4 sources shows markers 6, 7, 5, 8 | minor | Ask a question with Northwind attached | `assist-answer2.png` |
| 9 | 2 Assist | Answer quality | Complete | "Tie at 30 days: MSA-1000 and MSA-1003". The grid has 30 days for 1000, 1003, 1006 and 1009. Only 4 passages were retrieved | minor (observation) | Ask "shortest termination notice" | `assist-answer2.png` |
| 10 | 7 Agents | Cancelled run | Consistent progress | Run stopped at the checkpoint showed 3/5 while running, 4/5 in the list after cancel | minor | Stop the Deposition Outline run at the checkpoint | `wf-stopped2.png` |
| 11 | 6 Chronologies | New manual fact | Origin "Added manually" | Shows "Added manually - edited" without any edit (also on seed facts). Chronology with 6 accepted facts shows status "Not started" | minor | Add fact, view detail | `chron-fact.png`, `chron-detail.png` |
| 12 | 8 Documents | Version history | First save is version 1 | First "Save" on a new doc creates "Version 2" | minor | New doc > History > Save | `doc-history2.png` |
| 13 | 3, 4, 6, 8 | Destructive confirms | One consistent pattern | Vault file/project, grid column, matter, task, chronology, fact and document deletes use the browser `window.confirm`; spaces and API keys use in-app dialogs | minor (UX) | Delete any of these | n/a |
| 14 | 3, 8 | After "New project" / "New document" | Opens the new item | Stays on the list; user must click the new row | minor (UX) | Vault > New project > Create | `vault-proj.png`, `doc-new.png` |
| 15 | 7 Research | Page stability | Stable | Once, Playwright reported "Target crashed" on `/research/<id>` after the run finished (about 100 s of polling). Not reproduced in a 30 s re-open (heap steady at 74 MB) | minor (unconfirmed) | Approve a research run and keep the page open about 2 min | n/a |
| 16 | 10 Mobile | 390 px | Clean | Grid header at 390 px shows only Add column, Sync, "..." (Ask the grid, Export, Share not visible; not checked whether they are in the menu). Ctrl K hint shown on touch. No horizontal overflow on 14 pages | minor | Open grid at 390 | `m_vault_..._grids_f5bc9653_9.png`, `m-home.png` |
| E1 | Env | Web dev server | Stays up | `next dev` on :3000 exited by itself twice during the session (no error in log); I restarted it with `npx next dev --turbopack -p 3000` (log `.data/web-qa.log`). Cold compile after restart made first loads exceed 20-120 s | note | n/a | n/a |

## Passes (coverage, one line per journey)

1. Sign in/out: wrong password shows "Invalid email or password"; forgot-password gives a neutral "if that email has an account" message; sign out lands on /login and `/vault` redirects to `/login?next=%2Fvault`. PASS.
2. Assist: with Northwind attached a cited answer streamed in about 16 s; the citation opened the source with the passage highlighted; copy (message and response), export to docx and pdf downloaded, rename persisted after reload, delete confirmed and removed; New thread from home worked. Without a project attached the answer correctly says no documents in scope. PASS except #8, #9.
3. Vault: created a project, uploaded a .txt (Ready in under 2 s, summary generated), opened drawer (Summary and Document text), search hit and no-match, folder created and opened, file delete then restore from the recycle bin, project deleted to the recycle bin. I did not empty the recycle bin ("QA Test Project" is still there, left on purpose). PASS.
4. Review grid: open grid, cell panel (answer, reasoning, sources with verification), filters (flag, status, starred; none matched except "needs review" = 12), CSV export correct, add column ran 12 cells in about 18 s, column deleted afterwards. PASS.
5. Contracts: list, contract detail, all 5 tabs, finding detail, playbook list and detail. PASS (#1 aside).
6. Matters (create blank, task add, edit, status, comment, delete task, delete matter), chronologies (create, add fact, edit, delete, delete), intake (portal off shows "not available", enabled it, public form validation, submitted REQ-0001, triage AI reply, priority, assignee, internal note, resolve; portal switched off again; the resolved request REQ-0001 cannot be deleted in the UI and remains), spaces (create, edit, delete). PASS (#4, #11).
7. Workflows list and detail, run dialog validation, Deposition Outline on Orion (plan, approve, checkpoint, Stop via Send answer); agents list, run page, schedules page (empty), library; research run (2 searches, approved, report with 9 citations; no delete action exists in the UI, so it remains). PASS (#2, #6, #7).
8. Documents: create, type, comment, save version, export menu, delete. PASS (#12). Live collab socket connected on :4100.
9. Settings: invite (validation, create, revoke), API key create and revoke, feature flag toggle with Save and restore, language to German and back (sidebar, vault, matters, help translated), theme dark and light. PASS except #1, #5.
10. Global: Ctrl+K, notifications bell, help page and article list, theme, sign out, mobile tab bar (Assist, Vault, Matters, Scan, More) and 14 pages at 390 without overflow. PASS (#3, #16).

## Cleanup state

Deleted: all QA threads, matter, tasks, chronology, space, document, grid column. Revoked: API key, invitation. Portal returned to Off. Left behind (no UI delete or deliberately not hard-deleted): project "QA Test Project" in the recycle bin, intake request REQ-0001 (resolved), research run "Termination notice periods in Northwind MSAs", two cancelled Deposition Outline agent runs.
