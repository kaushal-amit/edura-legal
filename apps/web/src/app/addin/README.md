# Edura Word and Outlook add-ins

Task panes served by the web app:

| Path | What |
|---|---|
| `/addin/word` | Word task pane (Ask, Edit, Review, Save) |
| `/addin/outlook` | Outlook read-mode task pane (Summarize, Draft reply, Save to Vault) |
| `/addin/connect` | Sign-in dialog opened by the panes; creates a one-time pairing code |
| `/addin/manifest/word.xml`, `/addin/manifest/outlook.xml` | Add-in-only XML manifests (`?download=1` to save) |
| `public/addin/*` | Icons (16, 32, 64, 80, 128) and `commands.html` (manifest FunctionFile) |

Office.js is loaded from `https://appsforoffice.microsoft.com/lib/1/hosted/office.js` in `addin/layout.tsx` only.
The panes call the API with `Authorization: Bearer <token>` (see `components/addin/api.ts`); the token comes
from the pairing flow (`POST /api/auth/addin/code` then `POST /api/auth/addin/token`) and lives in
`localStorage['edura-addin-token']`.

## HTTPS dev server

Office only loads add-ins over HTTPS (localhost included). Run the web app with a trusted dev certificate:

```sh
pnpm --filter @edura/web exec next dev -p 3000 --experimental-https
```

Next creates a local certificate with mkcert the first time (accept the trust prompt). The manifests point at
`NEXT_PUBLIC_ADDIN_ORIGIN` (default `https://localhost:3000`); set it in `.env` when the add-in is served
from another host, and add that origin to the API's `WEB_ORIGIN`.

## Sideloading

Download the manifests from Settings → Office add-ins (or `curl -k https://localhost:3000/addin/manifest/word.xml -o word.xml`).

- **Word on the web / Windows / Mac:** Home → Add-ins → More add-ins → My add-ins → Upload my add-in → choose `word.xml`.
  On Windows desktop you can also use a shared-folder catalog (Trust Center → Trusted Add-in Catalogs).
- **Outlook (new Outlook, Outlook on the web, classic):** open https://aka.ms/olksideload (Get add-ins → My add-ins →
  Custom add-ins → Add from file) and choose `outlook.xml`. Open any message: the Edura button is on the ribbon.
- **Organisation-wide:** Microsoft 365 admin centre → Settings → Integrated apps → Upload custom apps.

Then open the pane, choose **Connect to Edura** (or paste a pairing code from Settings → Office add-ins).

## Dev harness (no Office needed)

`/addin/word?harness=1` and `/addin/outlook?harness=1` replace Office.js with an in-memory fake
(`components/addin/harness/**`): a Word document with search (255-character limit enforced), tracked
`insertText`, comments and a change log, or a sample email with attachments and a reply window. The fake is
installed only when Office reports no host, so it never activates inside real Office. "Connect to Edura" in
the harness opens `/addin/connect` as a browser pop-up; pasting a pairing code works everywhere.

## Requirement sets

- Word: WordApi 1.3 minimum (search, ranges). Tracked changes and comments need WordApi 1.4; without it the
  pane says so and applies edits untracked. `.docx` export uses `getFileAsync(Compressed)`; if unavailable
  the body text is sent as `.txt`.
- Outlook: Mailbox 1.1 minimum. Attachment content needs Mailbox 1.8; without it only the email is saved.
