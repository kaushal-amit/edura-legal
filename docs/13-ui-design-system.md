# Edura Legal: UI Design System (Phase 9)

This is the contract for every feature-area restyle. Brief: `docs/12-ui-redesign-brief.md`. Tokens live in `apps/web/src/app/globals.css`; components in `apps/web/src/components/ui/*`, all imported from `@/components/ui`. If something you need is missing, compose it from these pieces. Do not fork a one-off.

## 1. Rules (short)

- **No hex, rgb or Tailwind palette colours** (`bg-white`, `text-red-600`, `bg-black/40` and the like) outside `globals.css`. Use the token utilities below.
- **One primary (ink) action per view.** Everything else is `secondary` or `ghost`. Anything beyond one primary and two secondaries goes in `overflow` / `OverflowActions`.
- **Colour carries meaning only:** status, risk, verdict. Neutral is the default. In tables, show status as `StatusDot` and risk or verdict as `<Badge variant="dot">`. Do not fill cells with tinted pills.
- **Icons:** lucide, `h-4 w-4` (16px), or `h-3.5 w-3.5` in dense rows. Stroke 1.75 is applied globally, so don't pass `strokeWidth`.
- **Spacing:** a 4px grid. Leave 24–32px between page sections, 16px inside cards, and 12–16px between fields.
- **Text sizes:** `text-2xs` 11, `text-xs` 12, `text-ui` 13 (default UI text), `text-sm` 14, `text-base` 16, `text-xl` 20, `text-2xl` 24, `text-3xl` 30, `text-4xl` 40. Prefer these to `text-[13px]` (both work).
- **Every list** has three states: a skeleton loading state (`SkeletonRows` / `Skeleton`), an empty state (`EmptyState`) and an error state (`ErrorState`).
- **Strings:** don't change existing keys. Add every new user-visible string to all six `apps/web/messages/*.json` files, then run `node scripts/check-i18n.mjs`.
- **Behaviour, routes and API calls do not change.** These are visual changes only.

## 2. Tokens

Each token is a CSS variable on `:root` that `:root[data-theme="dark"]` redefines, and each has a Tailwind colour utility (`bg-*`, `text-*`, `border-*`, `ring-*`, `fill-*`, `divide-*`). The opacity modifiers work too (`bg-accent/10`).

| Token / utility | Light | Dark | Use |
|---|---|---|---|
| `bg` | #F7F6F3 | #0F1012 | Page canvas (`main` sits on it) |
| `surface` | #FFFFFF | #16171A | Cards, inputs, popovers |
| `surface-raised` | #FBFAF8 | #1C1D21 | Sidebar, table header, card footer |
| `surface-sunken` | #F1EFEA | #121316 | Wells, segmented-control track, code |
| `surface-2` | #F3F1EC | #1E1F23 | Hover fill, subtle chips |
| `surface-3` | #E9E6DF | #27282D | Selected/pressed fill (active nav item) |
| `border` | #E6E3DC | #2A2B30 | Hairlines (default) |
| `border-strong` | #D6D2C9 | #36373D | Control borders, emphasis |
| `fg` | #16161A | #ECEAE6 | Primary text |
| `fg-muted` | #57544E | #A9A59C | Secondary text, descriptions |
| `fg-subtle` | #6F6B63 | #8A867D | Meta, placeholders, eyebrows (AA-safe) |
| `primary` / `primary-fg` / `primary-hover` | ink / white | paper / ink | Primary buttons, send button, tooltips |
| `accent` / `accent-hover` / `accent-fg` / `accent-soft` | #1E4D40 … #E9F0EC | #7FB8A2 … #16241F | Links, focus, selection, citations, progress, checked controls |
| `positive`, `caution`, `negative`, `info` (+ `-soft`) | muted greens, ambers, reds, blues | | Status only |
| `negative-fg` | white | ink | Text on a solid `bg-negative` |
| `danger`, `danger-soft` | alias of negative | | Kept for existing `text-danger` uses |
| `highlight` | #F6E3A1 | #5C4A17 | Citation highlight (`mark.cite-hl`) |
| `thumb` | white | paper | Switch thumb |

The names from before Phase 9 (`--surface-2/3`, `--ring`, `--shadow`, `--shadow-lg`, `--radius`) still work.

**Other variables:**
- `--ring` (focus ring colour) and `--overlay` (dialog backdrop);
- `--sidebar-w` (248px), `--sidebar-w-collapsed` (56px) and `--topbar-h` (48px). For full-height panes, use `h-[calc(100dvh-var(--topbar-h))]`.

**Shape and depth:**
- `rounded-md` 6px (controls), `rounded-lg` 10px (cards), `rounded-xl` 14px (dialogs and the composer).
- `shadow-card` (hairline), `shadow-raised` (hover / raised surface) and `shadow-pop` (menus, popovers, dialogs).

**Type:**
- `font-display`: the serif, weight 500, tracking -0.02em. Use it for page, dialog, section and empty-state titles only.
- `.eyebrow`: 11px uppercase label.
- `tabular-nums`: numbers in tables and metrics.

**Motion:**
- Use the `.anim-fade-in` / `.anim-pop-in` / `.anim-dialog-in` / `.anim-sheet-left|right` classes; the components already use them.
- Transitions are 150ms ease-out.
- `prefers-reduced-motion` is honoured globally.

**Base styles** are in `@layer base`, so utilities always win (for example, `focus:outline-none` really removes the global focus outline).

## 3. Components (`@/components/ui`)

### Button
```tsx
<Button>Save</Button>                                   // primary = ink (one per view)
<Button variant="secondary">Export</Button>             // surface + border ('outline' is an alias)
<Button variant="ghost" size="sm">Cancel</Button>
<Button variant="danger">Delete</Button>
<Button variant="accent">Run review</Button>            // evergreen, rare
<Button size="icon" variant="ghost" aria-label="Close"><X className="h-4 w-4" /></Button>
<Button loading={m.isPending}>Save</Button>             // spinner + disabled
```
- Sizes: `sm` 28px, `md` 32px (the default), `lg` 40px, `icon` 32×32, `icon-sm` 28×28.
- To style a link as a button, use `buttonVariants({ variant, size, className })`:
  ```tsx
  <Link className={buttonVariants({ variant: 'secondary', size: 'sm' })} href="…">
  ```
- `type` is not defaulted (a `<Button>` inside a `<form>` still submits), as before.

### Inputs
- `Input`, `Textarea` and `Select` (native, styled) are 32px with a hairline border and an accent focus ring.
- Inline errors: set `aria-invalid` on the control and pass `error` to `Field`.
  ```tsx
  <Field label="Email" htmlFor="email" hint="Work address" error={err} required>
    <Input id="email" aria-invalid={!!err} />
  </Field>
  ```
- `Checkbox`, `Switch` and `Label` keep their old props. `fieldCls` is exported for custom field-like elements.

### Badge, StatusDot
```tsx
<Badge>Draft</Badge>                                   // neutral pill (default)
<Badge tone="caution">Needs review</Badge>              // tinted pill: tone only when it means something
<Badge variant="dot" tone="negative">High</Badge>       // dot + neutral text: risk / verdict in tables
<Badge variant="outline">v3</Badge>
<StatusDot tone="positive" label="Ready" />             // status in lists and tables; `pulse` for in-progress
```
Tones: `neutral | accent | positive | caution | negative | info`.

### Card
```tsx
<Card>…</Card>                                           // surface, hairline, radius 10
<Card interactive>…</Card>                               // hover border + shadow (wrap in a Link)
<Card>
  <CardHeader title="Parties" description="From the cover page" actions={<Button size="sm" variant="ghost">Edit</Button>} />
  <CardBody>…</CardBody>
  <CardFooter><Button variant="ghost">Cancel</Button><Button>Save</Button></CardFooter>
</Card>
```

### PageHeader
```tsx
<PageHeader
  eyebrow={tr('shell.groups.practice')}     // or breadcrumb={[{ label: 'Contracts', href: '/contracts' }, { label: name }]}
  title={name}
  subtitle="One sentence."
  meta={<><StatusDot tone="positive" label="Signed" /><span>Updated 2 Nov</span></>}
  actions={<><Button variant="secondary">Share</Button><Button>Run review</Button></>}
  overflow={[{ id: 'dup', label: 'Duplicate', onSelect: dup }, { id: 'del', label: 'Delete', danger: true, onSelect: del, separatorBefore: true }]}
  bordered={false}                          // when tabs follow directly
>
  <TabsList>…</TabsList>                    // optional: rendered inside the header, under the title
</PageHeader>
```
The old props (`title`, `subtitle`, `actions`) are unchanged.

### ActionBar / Toolbar, OverflowActions
- `ActionBar` is one row that never wraps. Actions that don't fit (measured live) move into "More". Put the primary first with `variant: 'primary'`; it and "More" always stay visible.
- `leading` (search, filters, segmented control) sits on the left. It is clipped first on very narrow screens, so give its controls fixed widths and hide non-essential parts below `sm`.
  ```tsx
  <ActionBar
    leading={<><Input className="w-56" placeholder={t('search')} /><SegmentedControl … /></>}
    actions={[
      { id: 'new', label: t('newColumn'), icon: <Plus className="h-4 w-4" />, variant: 'primary', onSelect: add },
      { id: 'run', label: t('runAll'), icon: <Play className="h-4 w-4" />, onSelect: run, loading: running },
      { id: 'export', label: t('export'), href: exportUrl },
      { id: 'share', label: t('share'), onSelect: share, priority: 1 },          // higher priority stays inline longer
      { id: 'del', label: t('delete'), danger: true, overflow: true, separatorBefore: true, onSelect: del },
      { id: 'admin', label: '…', hidden: !isAdmin, onSelect: … },                // gating inline
    ]}
  />
  <OverflowActions actions={[…]} />   // a stand-alone "⋯" menu (row actions, card corners)
  ```
- `ActionItem` fields: `id`, `label`, `icon`, `onSelect` | `href`, `variant`, `disabled`, `loading`, `danger`, `hidden`, `overflow`, `iconOnly`, `separatorBefore`, `priority`.
- `ToolbarSeparator` draws a vertical hairline between groups.

### Tabs, SegmentedControl
- Tabs are underline style (ink underline on the active tab); the API is unchanged.
- `SegmentedControl` handles 2–5 options, such as a view or period switch:
  ```tsx
  <SegmentedControl value={view} onValueChange={setView} aria-label="View"
    options={[{ value: 'table', label: 'Table', icon: <Table2 /> }, { value: 'cards', label: 'Cards' }]} size="sm" />
  ```

### Table primitives
```tsx
<TableContainer className="max-h-[70vh]">          {/* frame + scroll; header sticks */}
  <Table>
    <TableHeader><TableRow><TableHead>Name</TableHead><TableHead numeric>Pages</TableHead></TableRow></TableHeader>
    <TableBody>
      <TableRow interactive selected={sel} onClick={open}>
        <TableCell truncate title={doc.name}>{doc.name}</TableCell>
        <TableCell numeric>{doc.pages}</TableCell>
      </TableRow>
    </TableBody>
  </Table>
</TableContainer>
```
- Rows are 44px with hairline dividers and a hover tint.
- Headers are 11px uppercase.
- `numeric` right-aligns and uses tabular numbers.
- `truncate` adds an ellipsis; always pass `title` with it.

### Empty, loading, error
```tsx
{q.isLoading && <SkeletonRows rows={6} />}               // or <Skeleton className="h-4 w-40" />
{q.isError && <ErrorState description={errorMessage(q.error)} onRetry={() => q.refetch()} />}
{q.data?.length === 0 && <EmptyState icon={<FileText />} title={t('emptyTitle')} description={t('emptyBody')} action={<Button>{t('upload')}</Button>} />}
```
- `EmptyState` and `ErrorState` take `compact` for use inside cards and popovers.
- The `EmptyState` icon is sized to 20px in a soft circle automatically.

### Notice (inline banner)
```tsx
<Notice tone="warning" title="Email is off" onDismiss={hide} action={<Button size="sm" variant="secondary">Fix</Button>}>
  Messages are stored, not sent.
</Notice>
```
- Tones: `info | warning | critical | success | neutral`. `role` is set automatically (`alert` for critical).
- Use it inside pages and cards, never as full-bleed app chrome.

### Dialog, Sheet, Popover, Menu, Tooltip
- **`DialogContent`** takes `title`, `description`, `className` and the new `footer`. Use `DialogFooter` for a right-aligned action row: Cancel as ghost, then the primary.
- **`Sheet`**: `<Sheet open onOpenChange><SheetContent side="right" title=… description=… footer=…>…</SheetContent></Sheet>`. Use it for detail panels and side forms; `side="left"` is the mobile navigation.
- **`Popover`**: `PopoverContent` (radius 10, `shadow-pop`). The new `PopoverAnchor` positions a popover against another element.
- **`Menu`**: `MenuContent`, `MenuItem` (`danger`), `MenuLabel`, `MenuSeparator`, `MenuRadioGroup` / `MenuRadioItem`. New: `MenuCheckboxItem`, `MenuSub` / `MenuSubTrigger` / `MenuSubContent`, `MenuGroup` and `MenuShortcut`.
- **`Tooltip`** takes `content`, `side` and the new `align`. Its style is ink.
- Toasts (sonner) are styled by tokens in `globals.css`; call them as before.

### Small pieces
- **`Kbd`**: `<Kbd>Ctrl K</Kbd>`.
- **`Avatar`**: `<Avatar name="Ada Lovelace" src={url} size="xs|sm|md|lg" />`. `initialsOf(name)` is exported.
- **`Breadcrumbs`**: `items={[{ label, href? }]}`.

### Settings layout
```tsx
<SettingsSection title={t('title')} description={t('description')} actions={<Button variant="secondary" size="sm">…</Button>}>
  <SettingsCard>
    <SettingsRow label={t('digest')} description={t('digestHelp')}><Switch … /></SettingsRow>
    <SettingsRow label={t('language')} htmlFor="lang"><Select id="lang" className="w-48">…</Select></SettingsRow>
  </SettingsCard>
  <Card className="p-4">…free-form content…</Card>
</SettingsSection>
```
- The Settings page sets the width (880px; Audit and Usage get 1040px) and shows the group eyebrow.
- A section starts with its own `SettingsSection` title. The local `SectionHeading` in `components/settings/ProfileMemory.tsx` should migrate to `SettingsSection`.

## 4. Page patterns

### List page
```
<PageHeader title subtitle actions={<Button>New …</Button>} />
<div className="px-4 py-6 sm:px-8">                 // content padding matches the header
  <ActionBar leading={search + filters} actions={[secondary actions…]} className="mb-4" />
  loading → <SkeletonRows/> · error → <ErrorState/> · empty → <EmptyState/> · else <TableContainer>… or a card grid (gap-3, sm:grid-cols-2 lg:grid-cols-3, <Card interactive>)
</div>
```

### Detail page
```
<PageHeader breadcrumb={[…]} title meta={status + owner + dates} actions={≤1 primary + ≤2 secondary} overflow={[…]} bordered={false}>
  <TabsList>…</TabsList>
</PageHeader>
<div className="mx-auto w-full max-w-[1200px] space-y-8 px-4 py-6 sm:px-8">   // 24–32px between sections
  <Card><CardHeader title …/><CardBody>…</CardBody></Card>
</div>
```

### Table / grid
- Cells hold plain text. Status is `StatusDot`; risk and verdict are `<Badge variant="dot">`.
- The header is sticky (inside `TableContainer` with a max height) and rows are 44px.
- Long values truncate and carry a `title` for the tooltip.
- Toolbars above grids are an `ActionBar`; never a wrapping row of equal buttons.

### Settings section
`SettingsSection` → one or more `SettingsCard`s of `SettingsRow`s. Forms inside cards use `Field`, and the save button sits in the section `actions` or at the end of the card (`CardFooter`).

### Toolbar with overflow
- One primary action plus up to two secondaries inline. The rest go in `overflow` (`PageHeader`) or in the `actions` of an `ActionBar`, which collapses automatically.
- Destructive actions go last, with `danger` and `separatorBefore`.

## 5. App shell (for reference; owned by the shell)

- **Sidebar** (`components/shell/Sidebar.tsx`, groups defined in `nav-config.ts`):
  - Work: Assist, Vault, Documents, Review grids.
  - Practice: Matters, Contracts, Chronologies, Research, Intake, Spaces.
  - Automate: Workflows, Agents, Library.
  - Monitor: Watch, Graph.
  - Admin (admins only): Insights, Quality, Governance.
  - Rules: guests see only guest items, and feature flags hide items. Open and closed groups are remembered in `localStorage['edura-nav-groups']`.
- **Moved out of the nav:**
  - Translate and Scan: Ctrl/Cmd+K quick actions and the Assist home tool row (Scan is also in the mobile tab bar).
  - Help: the top bar and the user menu.
  - Notifications: the bell in the top bar, with "View all notifications" at the bottom of its popover.
  - Settings, Theme (Light, Dark, System), Language and Sign out: the user menu.
- **Top bar** (48px):
  - the page context (`Group › Page`) on the left;
  - on the right: the demo-mode and email-transport status pills (admins only), the bell and Help.
  - Don't add page titles or actions to the top bar. They belong in `PageHeader`.
- **`main`** scrolls. Pages should not set `h-screen`; use `min-h-full` or `flex-1`.

## 6. Do / don't

| Do | Don't |
|---|---|
| `<Button>` (ink) once per view; `secondary` / `ghost` otherwise | Several solid buttons side by side, or `bg-accent` buttons by hand |
| `StatusDot` / `Badge variant="dot"` in tables | A tinted pill in every cell |
| `ActionBar` + overflow | `flex-wrap` rows of ten buttons |
| `EmptyState` / `ErrorState` / `SkeletonRows` | A bare "No items" `<p>` or a lone spinner |
| `text-fg-muted` / `text-fg-subtle` for secondary text | `opacity-60` on text, or grey palette classes |
| `font-display` for titles only | Serif in buttons, labels or table cells |
| `Notice` inside the page | Full-width coloured banners at the top of a page |
| `rounded-lg` cards, `rounded-md` controls | Mixed radii and `rounded-2xl` one-offs |
| `bg-[var(--overlay)]` via `Dialog` / `Sheet` | `bg-black/40` overlays |

## 7. Changes that affect existing screens

- `Button` `primary` is now **ink**, not evergreen. Use `variant="accent"` where the evergreen colour had meaning (rare).
- `md` buttons and inputs are 32px (they were 36px) and `lg` is 40px (it was 44px). Check fixed layouts that relied on the old heights.
- `Badge` is a fixed 20px pill (`text-2xs`). Multi-line badge content is not supported.
- `Tabs` use an ink underline (it was the accent).
- `rounded-lg` is now 10px and `rounded-xl` 14px. The `text-sm`, `text-2xl` and `text-4xl` line heights and sizes follow the scale in §1.
- The global CSS is layered, so `.font-display` no longer overrides a utility's `leading-*` and similar classes.
- `EmailTransportBanner` takes `variant: 'banner' | 'compact' | 'pill'`; `compact` still works. `WorkspaceNotice` renders as an inline `Notice`.
- `useTheme()` also returns `preference` and `setPreference('light' | 'dark' | 'system')`.
