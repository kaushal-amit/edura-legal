# Edura Legal: Performance, Forms and Responsive Guide (Phase 10)

This guide applies to every screen. It builds on the design system in `docs/13-ui-design-system.md`.

## 1. State management

**Server data.** Server data lives in **TanStack Query** (`@tanstack/react-query`). Never copy it into React state or a store. The defaults are in `src/app/providers.tsx`:
- data is fresh for 30s;
- the cache lasts 10 minutes;
- there is no retry on 4xx;
- one retry on network and 5xx errors.

**Client UI state shared across components.** This goes in **zustand** stores under `src/lib/stores/`.
- `ui.ts` holds:
  - sidebar rail;
  - tablet expansion;
  - closed nav groups;
  - mobile nav sheet;
  - command palette.
- The Assist composer store is in `lib/assist.ts`, and the thread stream in `lib/thread-stream.ts`.
- Add a store only when state is genuinely shared across distant components. Keep local state local (`useState`).
- Persist only real preferences, using `persist` with `partialize`.

**Query patterns.**
- **Lists with filters, search or pagination:** use `placeholderData: keepPreviousData`, so the old rows stay while the next page loads, with no flash to a skeleton.
- **Simple, safe mutations:** apply optimistic updates (toggle star, rename, status change):
  1. In `onMutate`, call `cancelQueries` and `setQueryData`.
  2. Roll back in `onError`.
  3. Invalidate in `onSettled`.
- **Prefetching:** prefetch the detail query on hover or focus of a list row when the detail page is the obvious next step. Use `queryClient.prefetchQuery` with the same key and fetcher.

## 2. Forms

Use `useZodForm`, `Form`, `FormField`, `FormRootError` and `SubmitButton` from `@/components/ui` (react-hook-form + zod). The reference implementation is `src/app/(auth)/signup/page.tsx`.

**Schemas.**
- Reuse the API schema from `@edura/shared` when one exists (for example `CreateMatterSchema`), or mirror its limits.
- Trim strings.
- Use `.email()` and `.url()`.
- Use `.min(1)` for required fields.

**Messages.**
- Messages are translated automatically: zod issues map to `validation.*`.
- For a custom rule, pass a key, for example `{ message: 'validation.passwordsMatch' }`.

**Errors.**
- Errors appear after a field is touched or on submit.
- Focus moves to the first invalid field.
- Inputs get `aria-invalid` and `aria-describedby`.

**Server errors.**
- Use `form.setError('root', { message: errorMessage(err) })`, shown by `<FormRootError>`.
- Use `form.setError('field', …)` when the API names the field.
- For a dialog that closes on success, a toast is fine.

**Submit button.**
- `SubmitButton` shows a spinner while `isSubmitting`. If you submit through a mutation, pass `loading={mutation.isPending}`.
- Don't disable the button just because the form is incomplete: a click should reveal what is missing.

**Controlled widgets.** Switches, checkboxes, pickers and comboboxes use `FormField`'s `render={({ value, setValue, invalid, id }) => …}`.

**Dialogs.**
- Call `form.reset()` when the dialog opens with new defaults.
- After a successful submit, close the dialog and reset the form.

**Scope.**
- Don't convert one-field inline inputs: search boxes, composers, chat inputs, filter selects and "rename in place". They stay as they are.
- Convert every form with a submit action and two or more fields, plus every create, invite, configure or settings form.

## 3. Loading states and skeletons

**Route level.** Every route has a `loading.tsx` with `<PageSkeleton variant=…>`. Variants:
- `home`
- `list`
- `table`
- `cards`
- `detail`
- `thread`
- `settings`
- `editor`

**Page level, while the first query loads.**
- Render the page frame (header, tabs) and a skeleton of the content: `SkeletonRows`, `Skeleton` blocks matching the real layout, or `PageSkeleton` for the whole page.
- Never show a centred spinner for page or list loads.
- Spinners are only for buttons and inline background work.

**No layout shift.** Skeleton heights should match the real rows (44px table rows, card heights).

**Error and empty states.** Every list has an empty state and an error state with retry (`ErrorState onRetry={() => q.refetch()}`).

## 4. Lazy loading

Use `next/dynamic` for code that isn't needed on the first paint:
- Editors (Tiptap and Yjs), charts (recharts), the graph SVG and diff views.
- Dialogs, sheets and side panels opened by a click (share, export, column editor, history, cite check). Mount them only while open: `{open && <ShareDialog … />}` with a dynamic import.
- Rarely used tabs: dynamic import of the tab's panel component.
- Pass a `loading: () => <Skeleton …/>` fallback sized like the result.
- Use `{ ssr: false }` only for browser-only code (editors, charts, `window`).

Other rules:
- Images: `next/image` with sizes, or `loading="lazy"` for user content.
- Long lists of more than about 100 rows use `@tanstack/react-virtual`. The review grid already does; check the others.

## 5. Responsive layout

Test at three widths:

| Width | Represents |
|---|---|
| **390** | Phone |
| **820** | Tablet portrait |
| **1440** | Desktop |

Also spot-check 1024 (tablet landscape).

The shell handles the following:
- **Phones:** a top bar, a sidebar sheet and the bottom tab bar.
- **Tablets (768–1279px):** the sidebar is an icon rail by default.
- **Desktop:** the full sidebar.

Each page must follow these rules:
- **No horizontal page scroll at any width.** Wide tables scroll inside their own container (`overflow-x-auto` on the table wrapper), or become stacked cards below `sm`.
- **Page padding:** `px-4` on phones, `sm:px-8` from 640px.
- **Headers:** title and actions wrap. On phones, keep the primary action and put the rest in the overflow menu (`ActionBar` collapses by itself).
- **Two-column layouts** (list plus detail, content plus side panel) stack below `lg`. The side panel becomes a `Sheet` or a full-width section on phones and tablets.
- **Dialogs:** full-width on phones (`w-[min(…,calc(100vw-32px))]`), with the body scrolling inside `max-h-[85dvh]`.
- **Touch targets:** at least 36px on phones. Inputs use `text-base` (16px) on phones to avoid iOS zoom (`text-base sm:text-ui`).
- **Units:** use `dvh` rather than `vh` for full-height areas on mobile.

## 6. Smoothness

Avoid these:
- Re-rendering large lists on every keystroke. Debounce search (180–250ms) and use `useDeferredValue` for client-side filtering.
- Memoising everything. `useMemo` and `useCallback` are only for expensive derivations or props of memoised children.

Do these:
- Transitions: 120–180ms, respecting `prefers-reduced-motion`. The CSS tokens already do this.
- Keep scroll position when data refreshes: no unmount and remount on refetch.

## 7. Verification

- `node scripts/check-i18n.mjs`
- `cd apps/web && NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit -p .`
- `MSYS_NO_PATHCONV=1 node scripts/ui-smoke.mjs --pages "<your pages>" --widths 390,820,1440 --shots .data/shots/<you>` reports:
  - page and console errors;
  - API 5xx responses;
  - horizontal overflow;
  - pages still loading.

  Look at the screenshots.
- Any new visible text goes in all six locales, with real translations.
