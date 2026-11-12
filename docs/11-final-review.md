# Edura Legal: Final Review (after Phase 8)

Date: 2026-11-12. This covers feature parity with Harvey (functionality only; no Harvey branding is used) and what has been verified to work.

## 1. Feature parity

**Basis:** an independent audit (`docs/09-feature-parity.md`) checked 202 Harvey capabilities, taken from the public site, release notes and press, against the actual code rather than our own docs.

| | Before Phase 8 | After Phase 8 |
|---|---|---|
| Implemented | 137 | 193 |
| Partial | 29 | 0 counted as partial, though some items have known limits (section 3) |
| Missing | 27 | 0 |
| Out of scope | 9 | 9 |

Phase 8 built every partial and missing item that is in scope. The "after" column counts an item as implemented once its code, API, UI and tests exist and pass. It is an internal assessment, not a second independent audit. Some items are narrower than Harvey's version; section 3 lists those limits.

**Out of scope, and why:**
- **Licensed partner content** (LexisNexis, Octus, Wolters Kluwer, Tirant lo Blanch, SCC Online, Lovdata, Djøf and others): needs content licences.
- **Proprietary models and benchmarks** (Tenet, LAB): not public.
- **Integrations that need vendor accounts** (iManage, NetDocuments, PacerPro, Ansarada, Ironclad, Aderant, Box, Intapp, Microsoft 365 Copilot and Teams chat search): need partner programmes.
- **Native iOS and Android apps:** the installable PWA covers phones.
- **Audio transcription and DICOM:** need a speech or imaging model.

## 2. What is verified

**Automated tests (all passing on 2026-11-12):**

| Suite | Tests |
|---|---|
| API (in-process, real Postgres and Redis) | 612 |
| AI | 458 |
| Retrieval | 64 |
| Worker | 30 |
| Sources | 28 |
| Observability | 16 |
| SDK | 11 |
| Collaboration server | 9 |

**End-to-end flows on real Claude:** smoke (Phase 1), Phase 2, 3, 4 and 5, and Phases 6–7, all passing.

**CI on GitHub** (`.github/workflows/ci.yml`):
- Runs on every push to `main`: build, typecheck, translation-key check, all tests, and the Phase 1–5 flows (mock model), plus Helm and workflow lint.
- The run for the Phase 8 commit `4b7179d` passed (lint, Helm, build, typecheck, translation-key check, all tests, scripted flows).

**Database migration 0008:** checked three ways, with no schema drift in any:
- on a fresh database;
- on the dev database;
- as a real upgrade from 0007, with existing shares migrated correctly.

**Web app:**
- The production build succeeds.
- 58 pages render without server errors.
- Browser spot checks: sign-in, home, Settings including account security, Vault in German, Assist, Ctrl/Cmd+K search, the grids home, governance and documents.

## 3. Known limits

**Security and access**
- Changes to a connector's tool description are detected when its tool list is refreshed, not on a schedule.
- OIDC sign-out also ends the identity provider's session when the provider supports RP-initiated logout (register `<web origin>/login` as a post-logout redirect URI). Edura does not refresh OIDC tokens: after sign-in it uses its own sessions.

**Ingest**
- OCR covers English, German, French and Spanish.
- Image description has been tested on the mock model only.
- `.pst` files and legacy `.doc`/`.xls` files with passwords are not supported.

**Office editing**
- Edits are saved as clean new versions, not tracked changes.
- Excel edits cannot insert rows.
- PowerPoint speaker notes and charts are not edited.

**Translations**
- Translations are machine-generated (de, fr, es, it, pt) and have not been reviewed by native speakers.
- A few shared label maps and date helpers are still English.

**Integrations and email**
- Drive/SharePoint agentic search is in Assist only, not in agent runs.
- Gmail, Outlook, Teams, Drive and SharePoint are tested against simulated services. Real use needs your own app registrations (see the README).
- Email needs SMTP or Postmark configured. Otherwise messages are only logged, and admins see a banner.

**Deployment**
- The Docker images, Helm chart and backup scripts are written and lint-checked.
- They have not been built or run on this machine.

## 4. How to run it

See the README:
- `docker compose up -d`
- `pnpm install`, `pnpm build`, `pnpm db:migrate`
- then start the API, worker, collaboration server and web app.

The local demo account is `demo@edura.test` / `Northwind-Briefing-2026`.
