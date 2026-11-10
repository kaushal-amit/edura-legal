# 03 — REA front-end analysis of harvey.ai (public marketing site)

Captured 2026-11-10 (UTC) from a fresh headless Chrome 157 profile with no login and no form submission.
Scope: only the public `www.harvey.ai` pages. The logged-in app hosts are listed, not probed.
Purpose: reference for an **original** product. Do not reuse their assets, fonts, copy, logo, or brand colours as-is.

Labels used below:
- **[OBS]**: directly observed (REA Evidence, HTTP headers, HTML/CSS bytes).
- **[INF]**: inference from observations.
- **[UNK]**: unknown or not verified.

## 0. Evidence index (REA)

| Evidence ID | Tool | What it holds |
|---|---|---|
| `ev_6f8dcfd5…e536c9` | `inspect_web_page` (home, CDP attach, a11y text) | DOM (23,038 nodes), 61 scripts, 65 same-origin resources, response metadata/CSP, 419 DOM URLs |
| `ev_f9747899…2be5a0` | `inspect_web_page` (home, with script sources) | Script bytes used for the export |
| `ev_78ed7a31…a9b4ce` | `capture_web_screenshot` | Home viewport 1422x804 (shows cookie banner) |
| `ev_7f859711…aae82d` | `capture_browser_scenario` (launch, 1440x3600) | Full-height home screenshot and 909 network events. The "Reject all" cookie click failed; see §6 |
| `ev_85e425ff…b68866e` | `capture_browser_scenario` | /platform/agents screenshot |
| `ev_3e8276d0…0234dd` | `capture_browser_scenario` | /platform/vault screenshot |
| `ev_7489bfbc…dbb4a9` | `capture_browser_scenario` | /platform/legal-work-orchestration screenshot |
| `ev_5d7cdbe8…df74b` | `analyze_web_bundle` | 42 scripts parsed: vendor fingerprints Next.js and React, route literals, endpoint `/api/ashby/jobs` |
| `ev_e0d469ec…07562d` | `export_web_scripts` | 42 chunks exported plus a manifest |
| `ev_cfa1ee35…c9bcd` | `trace_web_module_imports` | 0 ES imports, because the chunks are classic (non-module) Turbopack scripts |

Supplementary (non-REA) sources [OBS]:
- `curl` of the home HTML and response headers.
- `/robots.txt` and `/sitemap.xml` (817 URLs).
- The 7 CSS chunks.
- `grep` over the REA-exported JS.

Screenshots are in `research/screens/`:
- `01-home-hero.png`: viewport capture; the cookie banner is visible.
- `02-home-full-1440x3600.png`
- `03-platform-agents-1440x3600.png`
- `04-platform-vault-1440x3600.png`
- `05-platform-legal-work-orchestration-1440x3600.png`

The lower portions of the tall captures are blank. Sections animate in on scroll (`motion-safe:opacity-0 translateY(32px)`), and REA scenarios cannot scroll. On some pages the Transcend cookie banner overlaps part of the mock-ups.

---

## 1. Front-end tech stack

### Observations
| Area | Finding | Source |
|---|---|---|
| Framework | **Next.js 16.3.8**, App Router (`window.next={version:"16.3.8",appDir:!0}`); header `x-powered-by: Next.js` | exported JS, headers, `analyze_web_bundle` fingerprint "Next.js"/"React" (high) |
| Bundler | **Turbopack** (`/_next/static/immutable/chunks/turbopack-*.js`, hashed chunk names) | inspect_web_page script list |
| Rendering | Static prerender + ISR: `x-nextjs-prerender: 1`, `x-nextjs-stale-time: 300`, `x-vercel-cache: HIT`, `age: 3337`, `cache-control: public, max-age=0, must-revalidate`; RSC prefetches `?_rsc=` for linked routes; `vary: rsc, next-router-state-tree, …` | headers, scenario network events |
| i18n | `x-matched-path: /en-US` (locale-prefixed internal route); `useTranslations()` calls in bundle; route literals `/:locale/resources/white-papers/:slug`; sitemap contains `fr-FR` entry | headers, JS |
| Hosting/CDN | **Vercel** (`server: Vercel`, `x-vercel-id: bom1::iad1::…` → edge Mumbai, function region iad1/US-East); HSTS 2y incl. subdomains | headers |
| CSP | Permissive: `default-src * 'unsafe-inline' 'unsafe-eval'` etc. | headers |
| CMS | **Sanity** (images `cdn.sanity.io/images/<project>/production/…` served through `/_next/image`; `api.sanity.io` string in bundle) | DOM URLs, JS |
| Styling | **Tailwind CSS v4** (`@layer properties`, `--tw-*`, `lightningcss` light/dark vars), utility classes in markup (`h-12 px-5 rounded-sm bg-primary-inverse …`) | CSS |
| UI primitives | Radix UI (strings), `vaul` (drawer), Embla carousel, `clsx`/cva-style variants, a `lucide` reference | JS grep |
| Animation | **GSAP 3.13.0** with ScrollTrigger; a Motion/Framer-style engine (`whileInView`, `whileHover`, `animationState`); CSS keyframes (`accordion-down`, `fade-in`, `selectFadeIn`); custom eases `--ease-in-out: cubic-bezier(.7,0,.3,1)`, `--ease-out: cubic-bezier(0,.7,.3,1)` | JS, CSS |
| Video | **Mux** (`mux-player`, `stream.mux.com`, `image.mux.com`, Fastly Mux edges, litix data), Cast SDK from gstatic loaded by the player | network events, JS |
| Math | KaTeX fonts/CSS (likely blog/research content) | CSS |
| Analytics / tags | Google Tag Manager (one container), Vercel Web Analytics (`/_vercel/insights/script.js`) and Speed Insights | DOM, network |
| Consent | **Transcend** (`transcend-cdn.com/cm/<id>/airgap.js`, `ui.js`, `cm.css`); banner "We use cookies" with Accept all / Reject all / More choices | network, screenshot |
| Marketing forms | **Marketo Forms 2.0** from `info.harvey.ai/js/forms2/js/forms2.min.js`; CSS form tokens `--form-*` | network, CSS |
| Chat/ABM | **Qualified** (`js.qualified.com/qualified.js`, loaded `lazyOnload`) | JS |
| Error monitoring | **Sentry JS SDK 10.71.0** (`@sentry/nextjs`), tunnelled via same-origin `POST /monitoring?o=…&p=…&r=us`; `tracesSampleRate:0`, `sendDefaultPii:false` | JS, network |
| Careers | Ashby job board via `/api/ashby/jobs` | `analyze_web_bundle` endpoint |
| Assets | Vercel Blob storage (`*.public.blob.vercel-storage.com` 404/thank-you images) | HTML |
| Fonts | Self-hosted woff2 under `/_next/static/immutable/media/` (next/font): `HarveySansDiatypeVariable` (variable sans; name indicates a custom cut of ABC Diatype), `HarveySerif` Regular + Italic (subset) with metric-matched fallbacks | DOM, CSS |

### Inferences
- [INF] The site is a statically prerendered, ISR-revalidated App Router site on Vercel, with content modelled in Sanity. A Sanity webhook probably triggers revalidation (stale-time 300 s).
- [INF] GSAP drives the scroll and hero animations. The Motion-style engine handles component-level in-view reveals.
- [UNK] Exact Sanity schema, GTM-loaded tags (LinkedIn/6sense etc. are not visible without consent), and whether any A/B testing exists.

---

## 2. Design language

### 2.1 Colour palette [OBS, from CSS custom properties]
Warm, desaturated "paper and ink" neutrals with very few accents.

| Token | Hex | Use |
|---|---|---|
| `gray-50-ivory` | `#FAFAF9` | Default page background (white theme), inverse text |
| `gray-100` | `#F2F1F0` | "gray" theme background, secondary surfaces |
| `gray-200` | `#E5E5E3` | Secondary border, hover |
| `gray-300` | `#CCCAC6` | Primary border (light) |
| `gray-400` | `#ADABA5` | Disabled text, input border |
| `gray-500` | `#8F8B85` | Muted text, button hover |
| `gray-600` | `#706D66` | Muted text (light) |
| `gray-700` | `#524F49` | |
| `gray-800` | `#33312C` | Secondary text (light) / borders (dark) |
| `gray-900` | `#1F1D1A` | Dark surfaces |
| `gray-950-ink` | `#0F0E0D` | Primary text, primary button bg, dark theme bg |
| `dark-casal` | `#333F40` | Teal-slate painterly backdrop |
| `dark-bronze` | `#593D3A` | Oxblood/bronze backdrop |
| `dark-velvet` | `#373340` | Plum backdrop |
| `light-blush` | `#D9CDCC` | Light accent |
| `red-500` / `red-50` | `#F26161` / `#FEEAEA` | Destructive |
| `green` | `#16A34A` | Success |
| `yellow` | `#EAB308` | Warning |
| `highlighter` | `#F6F202` | Text highlight mark |

Themes [OBS]: sections switch with `data-theme="white|gray|black"`. The home page has 8 white, 1 gray and 7 black sections. Semantic tokens (`--text-primary`, `--background-primary`, `--border-primary`, `--text-muted`, …) are remapped per theme. Dark (`black`) uses ink `#0F0E0D` with ivory text. There is no OS-level dark mode toggle; dark is used per section, not per user.

The in-product mock-ups use status chips [OBS, screenshots]:
- amber "In progress" / "Awaiting response"
- blue "Ready for review"
- green "Done" / "Not disputed"
- pink/red "Disputed"
- purple "Ready for review" in the orchestration table

### 2.2 Typography [OBS]
- **Display / headings:** a custom serif (`HarveySerif`, 400 regular plus italic only). Line-height 1.05, letter-spacing −0.0125em (h0/h1) or −0.01em, `liga`/`calt` on, `text-wrap: balance/pretty`.
- **Body / UI:** a custom variable grotesk (`HarveySansDiatype`), line-height 1.3. Medium (500) is used for buttons and nav.
- **Scale tokens:** xs 12, sm 14, base 16, md 20, lg 24, xl 28, 2xl 32, 3xl 36, 4xl 40, 5xl 48, 6xl 56, 7xl 64, 8xl 72, 9xl 80, 10xl 96 … 14xl 160 px.
- **Responsive heading classes:**

  | Class | Font | Sizes (px) |
  |---|---|---|
  | `heading-0` | serif | 112 → 160 |
  | `heading-1` | serif | 48 → 72/80/96 (hero h1) |
  | `heading-2` | serif | 36 → 64 |
  | `heading-3` | serif | 28 → 40 |
  | `heading-4` | sans, weight 500 | 28 → 40 |

- **Body classes:** `body-0` 24, `body-1` 20, `body-2` 16, `body-3` 14 (sans 400).
- **Section pattern:** a sans h3 (e.g. "Get More Done with Agents") sits beside a right-column lead paragraph. "Statement" paragraphs mix ink with gray-500 text ("Take on more at once. *Deploy a team of agents…*").
- **Product mock-ups:** the serif appears for workspace titles (e.g. "Project Meridian", "Whitford Lane's Command Center"). Everything else in the mock-ups is small sans.

### 2.3 Spacing, layout, radius [OBS]
- Base spacing unit is `--spacing: .25rem`. Semantic spacing steps grow by breakpoint:

  | Token | Range |
  |---|---|
  | `xs` | 8–10 px |
  | `sm` | 14–20 px |
  | `md` | 28–40 px |
  | `lg` | 56–80 px |
  | `xl` | 112–160 px |
  | `2xl` | 140–200 px |

- Page max width is 1728 px, nav max 1920, media max 1092, post column 675. Breakpoints are `sm` 431 and `md` 1025.
- The grid is 12 columns with 32 px outer gutters at 1440. Feature rows are split 6/6: media card on the left, title, lead and three stacked feature bullets separated by hairlines on the right.
- Header is 72 px (`4.5rem`) plus a 44 px announcement banner. The nav blurs on scroll: `--nav-blur-amount: 16px`, tint is ivory at 72% or ink at 60%.
- Radii are small: `xs` 2, `sm` 4, `md` 6, `lg` 8, `xl` 12 px. Buttons use 4 px. Media cards use about 8–12 px. Form inputs are 4 px with a 48 px height.

### 2.4 Components [OBS]
- **Primary button:** solid ink, ivory text, `h-12 px-5 rounded-sm font-medium`, hovers to gray-500, `transition-colors 300ms ease-out`.
- **Secondary button:** outlined (1 px ink border, transparent), e.g. "Login ▾" and "Watch Video" with a play icon. On dark cards it is an outlined ivory button.
- **Media cards:** full-bleed painterly, grainy "brush-stroke" textured backgrounds in casal, bronze or velvet tones. A floating light product screenshot sits on top with a soft shadow and 8–12 px radius. These textures are a strong brand signature and must not be copied.
- **Customer logos:** a grayscale logo wall in a 6-column grid.
- **Feature list:** three items, each with a 1 px top border, a sans title and a muted description.
- **Breadcrumb:** "Platform / Agents" above the hero h1. Hero h1 sits left; lead plus CTA sit in the right column.
- **Mega-menu:** columns with group labels (Platform / Apps / Connect), link title + "→" and a one-line description, "New" badges, and a "Featured" card column.

### 2.5 Iconography and motion
- [OBS] Icons are thin 1.25–1.5 px line icons (lucide-like) in the mock-ups and nav chevrons. Inline SVG flags appear in the Login region menu.
- [OBS] Motion uses scroll-triggered fade-and-rise reveals (opacity 0 → 1, translateY 32 → 0) under `motion-safe:`, so they respect reduced-motion. Other motion: accordion and select animations at 0.2–0.3 s with the custom `cubic-bezier(.7,0,.3,1)`, GSAP ScrollTrigger, and Mux autoplay videos.
- [INF] The hero product mock-ups are probably partly animated or video (Mux) rather than static images.

### 2.6 Product UI mock-ups shown (functional layout notes, for our own original design)

**Home hero: "Command Center" analytics** (`02-home-full`)
- **Left sidebar (dark ink):**
  - wordmark, bell and search icons
  - primary items: New Thread, Agents, Vaults, Command Center (active, lighter pill), More
  - an "Apps" group (Contract Intelligence)
  - "Recents" (thread titles), View History
  - "Spaces" (colored letter avatars: Acme Acquisition, Project Compass, Delphi Litigation), View Spaces
  - user avatar and name at the bottom
- **Main area (light):**
  - serif title "<Org>'s Command Center"
  - top-right: "Peers" toggle, "View all analytics", a dark "Ask Harvey" button
  - an info banner "There are 15 recommended actions…"
  - a 2x2 grid of KPI cards: DAU/MAU 49.5% with a delta and a dense bar/line sparkline, with 6 months / 2026 selects; Product usage, a grouped bar chart per product (Assistant, Workflow agents, Playbooks, Word, Shared Spaces, Review tables, Outlook); Active users 305; Top power users (horizontal bars)

**Home "For Law Firms" card: Space / matter workspace**
- A compact icon rail on the left (New, Agent, Vault, More, Apps, Spaces, Pinned, Recent).
- Header: client matter #, a letter-avatar plus serif title "Project Titan — Acme Co", and an "External" tag.
- Tabs: Home, Tasks, Vault, Agents, Library, Artifacts, History.
- Body:
  - document chips
  - a prompt that references a workflow chip ("Please use [Compare Fund Term Sheet…] for the documents attached")
  - a "Vaults" card grid (Diligence Room, Vendor Contracts…)
  - a "Library" grid of playbook/workflow cards with pin icons

**Home "For In-House" card: Contract Intelligence review queue**
- Serif title, then the line "Harvey auto-reviewed 10 contracts for you since your last visit".
- Stat tiles: 26 Ready to review, 9 Assigned to you.
- Tabs: My reviews (17) / All (6).
- Table columns: Reviewed doc (file name plus counterparty), Status chip, AI summary (with "Drafting edits…" shimmer or red/amber/green issue counts), Last updated.

**/platform/agents: agent thread with right-hand context panel** (`03`)
- A slim icon rail on the left.
- Thread header: back arrow, title "Response to DRL", "Set client matter" placeholder; Share and panel-toggle icons on the right.
- Center chat column: a user message in a gray bubble on the right, assistant messages as plain text, status updates ("Search complete…"), and the closing "I've created all the documents required…".
- Bottom composer: "Ask … anything" with + (attach), settings/sliders, mic, and a send arrow.
- Right panel, collapsible sections:
  - Progress: "4 of 4 steps", a checklist that strikes completed steps through
  - Context: an Outputs/Sources segmented control, file count and search, a .docx file list, "Add to Vault" and "Download" buttons
  - Properties: Agent, Knowledge sources (DMS/EDGAR chips), Model name
- Below the fold:
  - parallel-agent task list: task, status chip (Awaiting response / In progress / Ready for review), source chip (Web, file)
  - "Agent Plan" card with a checklist and spinners: Ingest dataroom → Extract key terms → Analyze red flags → Benchmark → Create report
  - Feature bullets: Review and Approve Work (plan preview and approval), Nudges, Auditability (every claim cited, every step logged)
  - "Build Custom Agent" two-pane builder: chat-based Q&A on the left, an agent spec form on the right (Schedule, Sources, Playbooks, Files, rich-text Instructions, Save)

**/platform/vault: project vault** (`04`)
- Header: "Project Acme Virtual Data Room · 345 files", with Queries (history) and Share on the right.
- Mode buttons: "Review table" | "Draft document".
- Centered prompt box: scope chip (folder), multi-line query, Files / Sources / Improve (prompt rewrite) actions, settings icons, and a send button. "Matters ▾" and "Prompts ▾" selectors sit above it, and suggested workflow chips sit below.
- Files table: Name / Category (colored-dot chips such as Financial Statement, Corporate Governance) / Type / Last modified / Size. The header row carries "Last synced 1 min ago" (DMS), Refresh, Search and Filters.
- Review table: "Force Majeure Clause … Review" grid with checkbox and index columns, a file column with PDF icons, and one column per extracted question holding colored verdict chips (Disputed / Somewhat Disputed / Not Disputed).
- Feature bullets:
  - Review tables
  - Deep analysis over vaults (cited reports)
  - Synthesize extracted data points (Q&A over a table)
  - Vaults up to 100k docs
  - DMS integrations: iManage, NetDocuments, SharePoint/OneDrive, Google Drive
  - Sharing with external partners
- Upload modal: drag and drop with Upload, or choose from DMS buttons.
- "Create knowledge base" form: Project name, Description.

**/platform/legal-work-orchestration: matter task board** (`05`)
- Workspace header: avatar tile "PM", serif title "Project Meridian", matter number.
- Tabs: Home, Tasks (active), Vaults, Agents, Library, More.
- Toolbar: Filters, "Assigned to me" chip, a "+ Create task" split button.
- Grouped task table: Title / Status / Assignee / Created by. Collapsible phase groups (Preparation ✓ Completed Sept 1, Target Screening, Due Diligence "4 tasks · 50% complete"). Both people and the AI agent can be assignees.
- Notification toast from the assistant: "@Marcus, the task is ready for your review… 81 contracts reviewed · 34 triggered · 21 Tier 1 classifications awaiting your approval. Show more".
- Feature bullets: Space Templates (reusable task templates), Tasks (assign to agent, colleague or client), Visibility.

---

## 3. Page and route inventory, and navigation

### 3.1 Header nav [OBS, from SSR HTML]
- Announcement bar (funding news, links to the blog), dismissible.
- Logo, then the menus below.
- **Products ▾**
  - Platform: Overview `/platform`, Agents, Vault, Knowledge (legal/regulatory/tax research), Spaces, Command Center, Memory, Legal Work Orchestration (New)
  - Apps: Contract Intelligence, Horizon Scanning, Intake (New), Facts & Chronologies (New)
  - Connect: Connector Library (New, "via MCP"), Ecosystem
- **Solutions ▾**
  - Overview: In-House, Law Firms, Mid-Size Firms
  - Industries: Healthcare & Life Sciences, Energy & Utilities, Technology, Media/Entertainment/Telecom, Public Sector
  - Practice Area & Teams: Litigation, Transactional, Innovation
  - Featured blog card
- **Customers** `/customers`
- **Security** `/security`
- **Resources ▾**: Blog, Resources Hub, Research, Press Kit, Support Hub (help.harvey.ai), plus a Featured Academy card (academy.harvey.ai)
- **Company ▾**: About `/company`, Careers, Newsroom, plus a Featured card
- **Login ▾**: region menu with flag icons, US / EU / AU (see §4)
- **Request a Demo** → `/contact-sales`

### 3.2 Footer [OBS]
- Product, Solutions and Company columns, plus Law Schools, Blog, Resources, Academy, Help Center.
- Legal links: Legal, Privacy Policy, Press Kit, "Your Privacy Choices" `/opt-out`.
- Socials: X, LinkedIn, YouTube, Instagram.
- Compliance badges link to ISO, AICPA (SOC), FedRAMP, the EU Commission (data transfers), CA OAG and AIUC.

### 3.3 Sitemap counts [OBS, `/sitemap.xml`, 817 URLs]

| Path prefix | Count |
|---|---|
| blog | 564 |
| resources | 107 (videos 59, webinars 25, guides 12, reports 7, white-papers 3) |
| customers | 72 case studies |
| legal | 25 |
| platform | 16 |
| solutions | 11 |
| events | 4 |
| about | 3 |
| year-in-review | 2 |
| research | 2 |

Single pages: videos, security, press, newsroom, legal-engineer, contact-sales, connector-library-request, company, careers.

Platform pages in the sitemap:
- overview
- agents, vault, knowledge, spaces, memory
- command-center
- contract-intelligence, horizon-scanning, intake, facts-and-chronologies
- legal-work-orchestration
- connector-library, ecosystem, partnerships
- **harvey-mobile** (in the sitemap but not in the nav)

Redirects [OBS]: `/platform/assistant` → 308 → `/platform/agents`, and `/platform/workflows` → 308 → `/platform/agents`. "Assistant" and "Workflows" were folded into "Agents".

Additional route literals found in JS [OBS, `analyze_web_bundle`]:
- `/blog/all`, `/blog/author`
- `/research/all`
- `/forum/new-york`
- `/pwc-submission-form`
- `/subscribe`, `/unsubscribe`
- `/year-in-review/2024`
- `/company/careers`

`robots.txt`: `Allow: /` for all agents.

---

## 4. Public hints about the logged-in app (listed only, not probed)

[OBS] Only the hosts below were seen. None of them was requested.

| Host | Where seen |
|---|---|
| `https://app.harvey.ai/` | Login menu (US flag), JS |
| `https://eu.app.harvey.ai/` | Login menu (EU flag), JS |
| `https://au.app.harvey.ai/` | Login menu (AU flag), JS |
| `https://help.harvey.ai/` | Support Hub / Help Center |
| `https://academy.harvey.ai/` | Harvey Academy |
| `https://info.harvey.ai/` | Marketo forms host (marketing, not the app) |
| `outlook.office.com` | Outlook integration links in bundle content |

[INF] The app is deployed per data-residency region (US, EU, AU) on separate subdomains. That suggests separate regional stacks.

[UNK] No API hostnames for the product app appeared on the marketing site. The only same-origin API seen is `/api/ashby/jobs` (careers). We did not look for login URLs, SSO providers or app API paths, by design.

Product capabilities stated publicly that are relevant to an original design [OBS, page text]:
- agents with plan preview and approval, nudges, and step logs
- parallel agents and scheduled agents
- multi-format input and output
- vaults of up to 100k documents
- review tables
- DMS connectors (iManage, NetDocuments, SharePoint, Google Drive)
- external sharing
- knowledge bases
- spaces with tasks, templates and @mentions
- usage analytics with a peer benchmark
- MCP connector library
- Word and Outlook add-ins
- a model picker (the mock-up shows a third-party frontier model name)

---

## 5. Unknowns and limits
- The lower parts of the full-page captures did not render: content is reveal-on-scroll and REA scenario actions have no scroll primitive. Section content was taken from the SSR HTML instead.
- Third-party scripts behind consent (GTM-loaded pixels) were not observed, because the banner was never accepted.
- The Transcend banner could not be dismissed via role locator. It probably lives in a shadow DOM. It overlays parts of the Agents and Vault captures.
- No source maps were fetched (fetching is disabled by default), and module-level source was not reconstructed.
- `harvey-mobile`, `facts-and-chronologies`, `intake`, `memory`, `knowledge`, `spaces` and `command-center` pages were not screenshotted.

## 6. REA tool outcome log
| Tool | Result |
|---|---|
| `inspect_web_page` | Worked. Output was very large (3.4 MB), and the version with script sources exceeded the 10 MB MCP budget, so it was retrieved via `export_evidence_bundle` |
| `capture_web_screenshot` | Worked (viewport only) |
| `capture_browser_scenario` (launch) | Worked for page loads and tall-viewport screenshots. The `click` on role=button "Reject all" timed out, and the 5-page run exceeded the MCP response budget, so I recovered it via `export_evidence_bundle` |
| `analyze_web_bundle` | Worked (42 scripts; fingerprints, routes, endpoints) |
| `export_web_scripts` | Worked (42 chunks) |
| `trace_web_module_imports` | Ran, but returned 0 imports because the chunks are not ES modules. `REA_BROWSER_EXECUTABLE` is unset, which would only matter for literal imports |
| `observe_web_session` | Not used: it needs a user to operate the page, and nobody did |
| `inspect_web_network_capture` | Not used: no HAR file was available. Network data came from scenario events |
| `export_evidence_bundle`, `close_binary` | Worked; the session is closed |
