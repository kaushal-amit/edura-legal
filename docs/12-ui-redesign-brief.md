# Edura Legal: UI Redesign Brief (Phase 9)

**Goal:** a modern, premium, professional interface that looks production-grade, with no loss of function.

**References** (screenshots in `.data/shots/ref-*.png`): the public sites of leading legal-AI products. Take the general design language only: warm paper backgrounds, ink-black primaries, editorial serif headlines with tight tracking, small quiet UI text, grouped minimal navigation and a lot of restraint. Never copy their logos, names, illustrations, copy or exact layouts.

**Current state:** screenshots are in `.data/shots/before/` (light, dark and mobile). Capture new ones with `node scripts/ui-shots.mjs --out .data/shots/after ...`, which signs in as the demo user. The data is seeded by `scripts/seed-demo.mjs`.

## 1. Problems to fix (from the audit)

1. **Flat navigation overload.** The sidebar lists about 23 items with no grouping. Its footer overlaps ("Recents" collides with Settings, and "Dark theme" is cut off).
2. **About 30 Settings tabs in one column.**
3. **Toolbars overflow or wrap.** The grid page shows about 10 equal-weight buttons running off-screen, and the contract page has mixed-size buttons on two rows.
4. **Colour noise.** Every grid cell is a coloured pill, and chips and badges are everywhere, so colour no longer carries meaning.
5. **No hierarchy.** Titles, sections, cards and buttons all have similar weight. Button heights and chip styles are inconsistent.
6. **Chrome noise.** A full-width warning banner sits on every page, and the composer toolbar has 10 equal controls.
7. **Weak details.** The accent is washed out (disabled-looking primary buttons), the cards are generic, and empty states and loading states are plain.

## 2. Visual identity (Edura, original)

**Light theme:**

| Role | Value | Note |
|---|---|---|
| Canvas | `#F7F6F3` | warm paper |
| Surface | `#FFFFFF` | |
| Raised / sunken | `#FBFAF8` / `#F1EFEA` | |
| Hairline border | `#E6E3DC` | |
| Strong border | `#D6D2C9` | |
| Ink (fg) | `#16161A` | |
| Muted | `#57544E` | |
| Subtle | `#8B877E` | |
| Primary action | ink background (`#16161A`), white text | |
| Accent | `#1E4D40` (deep evergreen), hover `#173D33` | links, focus, citations, selection, progress |
| Accent soft | `#E9F0EC` | |
| Positive | `#2F6B4F` | soft `#EAF3EE`; status colours muted, never neon |
| Caution | `#9A5B13` | soft `#FBF1E2` |
| Negative | `#A3302C` | soft `#FBEAE8` |
| Info | `#2C4F7C` | soft `#EAF0F8` |

**Dark theme (true dark, not inverted):**

| Role | Value |
|---|---|
| Canvas | `#0F1012` |
| Surface | `#16171A` |
| Raised | `#1C1D21` |
| Border | `#2A2B30` / `#36373D` |
| Fg | `#ECEAE6` (muted `#A9A59C`, subtle `#77736B`) |
| Primary | `#ECEAE6` background with ink text |
| Accent | `#7FB8A2`, soft `#16241F` |

All text and controls must meet WCAG AA contrast in both themes.

**Typography:**
- **Display:** the existing serif (Source Serif 4 is fine) for page titles, hero and empty-state headlines, with tracking -0.02em and weights 500–600.
- **UI:** Inter.
  - Base size 14px, line-height 1.5; secondary text 13px; labels and eyebrows 11–12px, medium weight, with letter-spacing 0.04em in uppercase.
  - Tabular numbers in tables and metrics.
- **Scale:** 12 / 13 / 14 / 16 / 20 / 24 / 30 / 40.

**Spacing, shape, depth:**
- A 4px grid.
- Radius 6 (controls), 10 (cards), 14 (dialogs and overlays).
- Shadows: hairline plus a soft layered shadow for raised surfaces. Popovers and dialogs get a larger soft shadow and a subtle backdrop blur.
- Motion: 120–180ms ease-out, and nothing bouncy. Respect `prefers-reduced-motion`.

**Iconography:** lucide at 16px (14px in dense areas), stroke width 1.75, consistently.

## 3. Components (in `components/ui`)

Rebuild them on the tokens above and keep their export names and props, so existing screens improve automatically. Add variants rather than breaking APIs.

- **Button:**
  - Variants: `primary` (ink), `secondary` (surface + border), `ghost`, `danger`, `accent` (evergreen, used rarely).
  - Sizes: `sm` 28px, `md` 32px, `lg` 40px; an `icon` size.
  - States: loading, disabled (clearly distinct from primary), and visible focus.
- **Input, Textarea, Select, Checkbox, Switch:** 32px height, hairline border, accent focus ring, and an inline error style.
- **Badge or StatusDot:** neutral by default; the tone only carries meaning (status or risk). Add a `dot` variant (a coloured dot plus neutral text) for dense tables.
- **Card:** surface, hairline border, radius 10. Optional header, footer and interactive hover.
- **PageHeader:**
  - eyebrow or breadcrumb, then serif title, then a muted subtitle;
  - right-aligned actions: one primary, up to two secondary, and the rest in a "More" menu (`OverflowActions` helper).
- **Toolbar or ActionBar:** a single row that never wraps; extra actions collapse into a menu at narrow widths.
- **Also:** Tabs (underline style), SegmentedControl, Table primitives (sticky header, hairline rows, hover, tabular numbers, right-aligned numbers), EmptyState (icon in a soft circle, serif title, one action), Skeleton, Dialog / Sheet / Popover / Menu (consistent padding and shadows), Toast styling, Kbd, Avatar, Tooltip.
- **Notice** (inline banner): compact, dismissible, with info, warning or critical tone.

## 4. App shell

**Sidebar (expanded 248px, collapsed 56px):**
- Top: workspace name or brand mark, the search trigger (Ctrl/Cmd+K) and a "New thread" primary button.
- Grouped nav with small uppercase group labels. Groups are collapsible and their state is remembered.
  - **Work:** Assist, Vault, Documents, Review grids.
  - **Practice:** Matters, Contracts, Chronologies, Research, Intake.
  - **Automate:** Workflows, Agents, Library.
  - **Monitor:** Watch, Graph.
  - **Admin** (admins only): Insights, Quality, Governance.
- Translate, Scan, Help and Notifications leave the primary nav. Translate and Scan are reachable from the Ctrl/Cmd+K quick actions and the relevant pages; Help and Notifications from the top bar.
- A "Recents" section shows the latest threads, scrollable and capped.
- Bottom: the user menu (avatar, name, workspace). It holds Settings, Theme (Light, Dark, System), Language, Help and Sign out.
- No overlap at any height; the middle section scrolls.

**Top bar (48px, inside the content area):**
- breadcrumb or page context on the left;
- on the right: a compact status indicator, the notifications bell and help.
- The email-transport warning becomes an admin-only status pill or Notice with a link to Settings → Integrations, not a full-width banner on every page.

**Mobile:** the existing bottom tab bar is restyled. The sidebar becomes a sheet, and nothing scrolls horizontally.

## 5. Key screens (shell agent)

- **Home (Assist start):**
  - a centred serif greeting;
  - a premium composer card;
  - suggestion chips;
  - "Continue where you left off" (recent threads, projects, grids) and suggested workflows as refined cards.
- **Composer:**
  - textarea plus one compact bar;
  - left: a "+" menu (Sources, Attach, DMS, Library, Dictate) and context chips;
  - right: a single settings popover (style, mode, model) and a round ink send button;
  - Improve sits as an icon button with a tooltip.
- **Settings:**
  - a left rail grouped into Account, Workspace, Security & compliance, Integrations & API, and AI & data, with a filter box;
  - content max width 880px;
  - each section uses a consistent "SettingsSection" layout (title, description, then cards).
- **Login, Signup, Forgot and Reset:** an editorial split layout, refined form, ink primary button and clear errors.

## 6. Area restyle rules (all areas)

- Use the components and tokens above; no hard-coded hex colours, no one-off sizes.
- One primary action per view. Secondary actions are secondary or ghost buttons; the rest go in an overflow menu.
- Tables and grids:
  - plain text values;
  - status shown as a dot plus text;
  - risk and verdict shown as a dot badge;
  - sticky header, comfortable 44px rows, ellipsis with tooltips.
- Detail pages: a header block (title, meta line, status), tabs, then content in cards or sections with consistent spacing (24–32px between sections).
- Every list has an empty state, a skeleton loading state and an error state.
- Don't change behaviour, routes, API calls or translation keys. If new UI text is needed, add the key to every locale file (en, de, fr, es, it, pt) with real translations; `pnpm check:i18n` must pass.

## 7. Verification

The following must stay clean:
- `npx tsc --noEmit -p apps/web` (with `NODE_OPTIONS=--max-old-space-size=6144`);
- `node scripts/check-i18n.mjs`.

The production build must succeed. Capture after-screenshots of the touched screens in light, dark and 390px mobile, and look at them: nothing may overflow, overlap or be clipped.
