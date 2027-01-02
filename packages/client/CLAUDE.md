# packages/client — CLAUDE.md

`@/` is `packages/client/src/`; paths below are relative to it. Tour of the window: [overview.md](../../openwiki/architecture/overview.md). Stores and data layer: [client-platform-boundary.md](../../openwiki/architecture/client-platform-boundary.md).

## State and data

- **Where state lives.** Server-backed entity state lives in the **data layer** (`data/`, TanStack DB collections plus a shared query-core `QueryClient`). Zustand stores (`project-store`, `thread-store`, `ui-store`, …) hold UI state and the loaded thread payload (messages, tool calls) only.
- **`stores/app-store.ts` is for tests and stories**, to seed the three stores with one `useAppStore.setState`. Production code selects from `project-store` / `thread-store` / `ui-store` directly, because the facade's hook subscribes to all three and rebuilds their combined state on every change (`fitness:client-data-layer` fails on an `app-store` import elsewhere).
- **Signed-in user.** A browser keeps the interface state of one account (`funny:state-owner`, `lib/logout-cleanup.ts`). Put a signed-in user in the client with `useAuthStore.getState().adoptUser`, never `setState`: another account's state is removed and the page reloads first.

### Data layer (`data/`)

One `DataLayer` per session (`data/runtime.ts`), recreated when the user or active organization changes, so a logout drops every collection and cached request. One folder per entity. On reconnect `data/resync.ts` invalidates every query.

- **Collections or queries.** Collections hold rows with per-row writes. Queries on the shared `QueryClient` hold request-shaped data without per-row writes (runner providers, PR detail, the user profile, and branch listings in `data/projects/branches.ts`, the source of a project's current branch: `useProjectCurrentBranch` / `readProjectCurrentBranch`). `staleTime` and in-flight de-duplication give freshness: do not add a `lastFetch` / cooldown map to a store.
- **Reads.** Components import only from `data/*/hooks.ts` (live queries). Non-React code reads through `data/*/read.ts`. Only `hooks.ts` files may import React; the rest of `data/` stays renderer-independent.
- **Writes.** User actions go through `data/*/actions.ts`: optimistic transactions that roll back with a toast on failure (`data/optimistic-write.ts`). Server responses and realtime events become synced writes through the entity's loaders / `apply*Event` functions. Writes the UI waits on anyway (queue edits, profile saves) skip the optimistic step and record the server's confirmed response.
- **Fences.** A confirmed write fences the fields it changed (`data/threads/merge.ts`), so an older in-flight response cannot revert them.
- **No browser globals.** `data/` must not use `localStorage`, `window` or other DOM globals (`fitness:layering`, which also matches comments). Persistence belongs at the `stores/` boundary (context usage: the WS handlers save the row, `selectThread` restores it with `restoreContextUsage()`).
- **Tests and stories** seed through the entity's `testing.ts` (`seedProjects`, `withProjects`, …) or `seedPR`; reset with `replaceDataLayer(createDataLayer(...))`.
- **Guardrail.** `scripts/fitness/check-client-data-layer.ts` (in `bun run lint`) fails on collection writes outside `src/data/**` (the one shim is `stores/thread-row-writes.ts`), and on reintroducing the removed Zustand thread index (`threadsById`, the bucket arrays) or its helpers.

### Git state (`data/git/`, [ADR 0004](../../docs/adr/0004-one-git-state-per-checkout.md))

- **One Git state per checkout.** What is uncommitted belongs to a folder (a **checkout**, keyed by `@funny/shared/git-checkout`); commits, base lines and the pull request belong to a **branch comparison**. Each is one row. A thread's `GitStatusInfo` is the pure join of both (`entries.ts`), and shows its folder's changes only when its branch is the one checked out there.
- **Reads.** Views read with `hooks.ts` (`useOpenThreadGitStatus`, `useGitStatuses`, `useProjectGitStatus`, `useCheckoutChanges`, …), which also declare what they show; other code reads with `read.ts`. Never request Git state into a component's own state.
- **One planner** (`actions.ts`) decides which request answers: a project's threads go in one, the open thread included, and only what that one cannot answer (a sandbox, another user's or an archived thread, …) gets its own.
- **Asking.** What a view holds itself while it is open is asked through `askGit` (`ask.ts`), by where it is about (a checkout, or a repository) and never by thread: diffs (`diffs.ts`), the graph's pages, authors, reflog and commits (`history.ts`), a stash's files (`stashes.ts`).
- **Mark the change, keep no cache.** An answer asked for before a change (`checkoutMayHaveChanged`, `historyMayHaveChanged`, `stashesMayHaveChanged`) is never given to who asks after it: mark the change, do not keep a cache of your own.
- **Stash and worktree lists** are one query each: `useStashes` (per repository), `useProjectWorktrees` (`data/projects/worktrees.ts`, per project). Call `stashesMayHaveChanged` / `worktreesMayHaveChanged` after changing one.
- **Guardrail.** `fitness:client-git` fails on a use of `gitApi` outside `data/git/` (the `api` facade does not have it), and on another reader of the worktree list.

**Git actions are commands (`data/git/commands.ts`).**

- An action of the user that changes Git is `gitCommands.<name>(view, …)` (a thread's checkout or a project's folder) or `projectGitCommands.<name>(projectId, …)`.
- The command declares the facts it can change (`status`, `files`, `history`, `branches`, `worktrees`, `other-checkouts`, `stashes`, `remote`) and, when it ends, well or not, every view of them reads again. A view never refreshes itself after an action.
- It is sent once and never retried.
- It acts on the checkout it is given, never on the open thread: an action that asks for confirmation takes its target when it asks (`useConfirmDialog`), so opening another thread meanwhile does not move it.
- A workflow (commit, push, merge, pull request) ends later, with the runner's event (`gitWorkflowEnded`).

### Thread rows

- **One row, one place.** Every thread row lives once, in the threads collection (`data/threads/store.ts`). List membership and order per project, scratch and shared bucket are list metadata (`data/threads/list-meta.ts`), not copies of rows.
- **Read rows** with the hooks re-exported from `lib/thread-selectors.ts` (`useThreadById`, `useThreadsForProject`, `useScratchThreads`, `useSharedThreads`, `useThreadsByProject`).
- **The open thread's changing fields** (status, title, branch) are read through `stores/thread-view.ts` or the `stores/thread-context` hooks, not off the loaded payload, which is a load-time snapshot.
- **Realtime row patches** (status, `lastAssistantMessage`, cost, stage) go through `patchThreadRow` in `stores/thread-row-writes.ts`; WS handlers of sidebar-visible fields use `patchSidebarThread(threadId, updater)` (`stores/thread-ws-handlers/shared.ts`), which writes through it. Never write the threads collection outside `src/data/` and that shim.
- **`stores/thread-mutations.ts`** only patches the loaded payload (`threadDataById`) and its `activeThread` mirror.

### Focused thread

- **One module answers** which thread the user has open and which are on screen ([GLOSSARY.md](../../GLOSSARY.md), "Threads on screen"): `lib/thread-focus.ts` (`focusedThreadId`, `isThreadFocused`, `visibleThreadIds`), and `useFocusedThreadId()` in React. It is the grid's selected column while the grid is shown, else the thread the URL names, else none.
- **Not the last thread opened.** The thread store's `selectedThreadId` / `activeThread` are the LAST thread opened and outlive its page. Do not read them, nor the grid's selection or the URL's thread, to decide what the user is looking at (`fitness:thread-focus`).
- **Name the thread.** An action about a named thread names it (`refreshThread(id)`).
- **Resync and grid columns.** After a gap in the realtime stream, `resyncThread` / `resyncLoadedThreads` refetch the visible threads, the focused one first, and mark the others stale (`refreshIfStale`). A grid column mounts its thread when it first comes on screen and stays mounted (`components/live-columns/use-has-appeared.ts`); the server is told every mounted column is open (`hooks/open-threads-announcer.ts`).

### Thread view data and titles

- **Requests from a thread's view run where the thread runs.** API functions about the open thread's workspace (files, search, symbols, skills, raw-file URLs) use `requestInThread` / `urlInThread` / `threadContextHeaders` (`lib/api/_core.ts`). Gate host-only affordances with `canOpenOnHost(thread)`; never branch on `runtime === 'sandbox'` at a call site.
- **Thread titles.** A stored title is the start of the prompt and can open with a `<referenced-files>` block. Never show `thread.title` raw: draw it with `<ThreadTitle thread={thread} />` (`components/thread/ThreadTitle.tsx`), which owns the whole look. A caller only names the place (`variant`: `row`, the default, `card`, `header`, `popover` in a hover card, `toast` as a toast's whole title, or `inline` inside a button, link or menu item), never a class or a size.
- **A title as a string.** Use `threadDisplayTitle` (`@funny/shared/thread-title`) only where a string is needed (a sentence of a toast or dialog, tooltips, chips, notifications). A rename field starts with `editableThreadTitle` and saves `renamedThreadTitle`, which keeps the attachments.

## Window: toolbar, views, workbench

### App toolbar and project scope (openspec `composed-views`)

- **`AppToolbar` (`components/app-toolbar/`) is the same in every view**, and nothing hides it. A view's header repeats none of its buttons or figures. Its test ids keep the `app-sidebar-` prefix.
- **Live figures (`LiveStats`)** follow the project filter and count a repository once.
- **New thread** does what the shown view registers (`useNewThreadActionRegistration`: a grid column, the board's backlog); from any other view it opens the grid, which starts the thread.
- **Dots, not counts.** The inbox and the activity panel show a dot (`ButtonIndicator`, `components/ui/button-indicator.tsx`), never a count, which is in the button's tooltip.
- **The project filter is a filter, never a place.** The funnel `ProjectScopeButton` opens the command palette (Ctrl+K), a multi-select project filter only: a click adds or removes a project; no settings, no add project. The pick is the **project scope** (`lib/project-scope.ts`), read and changed through `useProjectScope`.
- **Where the scope is kept.** A scoped view (`/kanban`, `/factory`, `/inbox`, `/list`, `/analytics`) carries it in its query (`?projects=<id>,<id>`); build its links with `scopedViewPath`. The threads and grid views (`/`, `/projects/<id>[/threads/<id>]`, `/grid`, `showsScope`) show it in the same query, which sets it when a link names projects and is filled from the pick remembered on the device when it names none. Anywhere else it is that remembered pick alone. The project in a page's path (`/projects/<id>/threads/<id>`) is that page's project, not the scope.
- **Neither changes the filter.** Workflows belong to one project: without exactly one picked, their button opens `/workflows`, which asks which (`WorkflowsProjectPicker`). **Project settings** (`ProjectSettingsDialog`) opens a project's settings.
- **Switching views.** Views open through `useViewSwitch` (`hooks/use-view-switch.ts`), whose navigations carry `VIEW_SWITCH_STATE` so the view is restored as the user left it.
- **`Sidebar` is the thread list** of the threads and grid views. It has no project picker or user menu; `selectInboxThreads` decides its Inbox.

### Views (`lib/views/registry.ts`, openspec `composed-views`, `unified-tool-workbench`)

- **Single or composed.** A **single** view fills the window under the app toolbar and has no tools; it hides the workbench without closing its tabs. A **composed** view (threads, grid, and the boards inbox, kanban, factory) has a navigator, a main dock and the workbench.
- **One decision point.** `resolveActiveView` (read through `useActiveView`) is the one place that decides the active view and the precedence between view flags. Do not add another `isFullScreenView`-style expression in `App.tsx`.
- **Tools per view.** A view lists the tools it accepts (`tools`, `viewAcceptsTool`). On a board, Changes and History show only an open thread's git (`threadTools`). `defaultTools` open once, tracked in the saved workspace.
- **Settings and Preferences are not views** but a dialog over the current view (`components/settings/SettingsDialog.tsx`), opened with `openPreferences` / `openProjectSettings` from `ui-store`. An old `/preferences/:page` or `/projects/:id/settings/:page` URL opens it and goes back to the page under it (`hooks/use-view-route-sync.ts`).
- **Each composed view keeps its own workspace** (`stores/view-workspaces.ts`, `hooks/use-view-workspaces.ts`, planned by the pure `planViewEntry`): location and open tools, restored when it is entered from the view switcher or back from a single view. A link wins over the saved state; a tool the view does not accept is closed; a board view opens on its board, not on the thread that was open beside it. A workspace saved by an older build maps its docks onto tools (`savedWorkspace`).
- **Threads opened from a board** (kanban, factory queue: `?left=<view>`) show in a popup that covers the board only (`components/BoardThreadPopup.tsx`, `threadInPopup`), so the workbench and the terminal stay usable.
- **The URL alone names the left view** (`lib/left-view.ts`, `useLeftView`). Never keep it in a store, and open a thread from a left view through `useLeftViewPath`.

### Workbench (openspec `unified-tool-workbench`)

- **One catalog.** Every tool is declared once in `TOOLS` (`lib/tool-panels/registry.ts`, with its `?panel=` values, the legacy `review` / `github` included); its component is in `components/workbench/tool-components.tsx`. Add a tool to the catalog and to the views that accept it, never as a new boolean or header button.
- **One writer.** Open, focus and close a tool only through the workbench controller (`components/workbench/workbench-controller.ts`: `openTool`, `toggleTool`, `closeTool`, `openLauncher`, `toggleWorkbench`). Dockview owns the tabs (`tool:<id>` panels), the controller is their only writer, and `stores/workbench-store.ts` is a read-only mirror for React. `fitness:workbench-tools` fails on a `tool:` panel id outside `components/workbench/`.
- **View workspaces** open and close tools by id through `stores/dock-state.ts` (the controller, or `side-dock-state` for the terminal and the tests).
- **Pane toggles, no tool rail.** `PaneToggles` (`components/pane-corners/`), one button at each top corner of the views' area, shows and hides the left pane (Ctrl+B, `stores/navigator-store.ts`) and the workbench (Ctrl+Alt+B), keeping its tabs. A header that can lie under a corner takes `ref={cornerClearance}` and `CORNER_CLEARANCE` to make room, and never has a toggle of its own.
- **Where it shows.** The workbench and its toggle show only where `showsWorkbench` (the view registry) says: with threads on screen, so never in the inbox, nor on another board with no thread open.
- **Singletons.** Every tool is a singleton but the Terminal. The Browser is the thread's one browser; its tab is kept in step with `browser-panel-store`'s `open` by `useBrowserTabSync`.
- **Terminal.** It keeps its bottom area (Ctrl+`); opened from the launcher it is the same `bottom:` panel placed in the workbench (`placement: 'right'`). The test runner is a center view.
- **Hidden tabs.** A tab hidden behind another stays mounted. One listed in `PAUSED_TOOLS` (`tool-components.tsx`) also stops its effects and redraws until it is shown (`PausedWhileHidden`): list a tool there only if its effects can run again each time it is shown.
- **Mobile** keeps `ReviewPane` and `ui-store.openPanels.right`.

## Scratch threads

No project, no git, no worktree, always `mode = 'local'` (else `400 scratch-thread-must-be-local`). Runner's half: `packages/runtime/CLAUDE.md`; domain: [openwiki/domain/threads-and-worktrees.md](../../openwiki/domain/threads-and-worktrees.md).

- **Shape.** `projectId` is `''` at the boundary (the DB's `NULL`); `Thread.isScratch` is optional at the type level.
- **Named predicates only.** Every divergence between scratch and normal threads is behind `lib/thread-variant.ts`: `isScratch(thread)`, `canDoGitOps(thread)`, `canShowPowerline(thread)`, `canConvertToWorktree(thread)`, `canFetchGitStatus(thread)`, `getThreadRoute(thread)`, `getSidebarBucket(thread)`. DO NOT sprinkle `if (thread.isScratch)` elsewhere: for a new axis of divergence add a predicate there, not at the call site. `findThreadById(threadId)` in `stores/store-bridge.ts` looks a thread up when only the id is in scope.
- **Guardrail.** `fitness:scratch-predicates` (`scripts/fitness/check-scratch-predicates.ts`, in `bun run lint`) fails on a read of `.isScratch` outside the predicate modules. Copying the field into another `isScratch` field is allowed; request flags (create / list inputs, the compose form's mode) are listed in its `REQUEST_INPUTS`.
- **No git, ever.** `/api/git/:threadId/*` answers `400 git-not-allowed-for-scratch`. The client hides the review pane, diff, commit, push and PR affordances; `canFetchGitStatus(thread)` matches the runner's git middleware: keep both layers aligned.
- **Routing.** Compose: `/scratch/new` (`startNewScratchThread()` and the `newThreadIsScratch` flag in `ui-store.ts`, which `ThreadView` reads); detail: `/scratch/:threadId`. Build URLs with `getThreadRoute(thread)`, which covers scratch and normal routes.
- **v1 scope.** No per-project scratch entry point, no "promote scratch → project", no team-shared scratch.

## Live streams (browser, desktop, device)

The runner's half (profiles, reservations, pairing, iOS) is in `packages/runtime/CLAUDE.md`.

- **Quality.** One choice, `StreamQuality` (`auto` / `high` / `saver`, `@funny/shared/stream-quality`), kept per stream in `stores/stream-quality-store.ts` and picked with `components/StreamQualityMenu.tsx`. A panel sends the level, never pixels or a bitrate.
- **Video.** Decode every H.264 stream with `lib/realtime/stream-video.ts` (WebCodecs, one decoder per stream from `createWebCodecsStreamVideo`). A runner event type must be listed in `isRunnerUserEventType`, enforced at both ends.
- **Lifetime.** The desktop and device streams run only while a panel renews them (`POST /api/desktop/stream`, `POST /api/device/stream`). One desktop is shown at a time (`shownDesktop`, `stores/desktop-panel-store.ts`).
- **Device touch.** The Device panel sends gestures live (`POST /api/device/touch`, operations in `@funny/shared/device-touch`), one request in flight with moves merged (`lib/device-touch-sender.ts`, gestures in `hooks/use-device-touch.ts`). Do not go back to a tap or swipe replayed after the mouse is let go. On iOS (`isIosDevice`, `@funny/shared/ios-device`) everything is in points, never pixels.
- **Emulator controls** (`/api/device/emulator`, vocabulary in `@funny/shared/emulator-controls`) are for emulators only: a phone has no console. The Start menu keeps its choices on the device (`stores/emulator-start-store.ts`) and disables save state for an AVD in `coldBootAvds` of `GET /api/device/status`.
- **The Device panel acts as the user**: no reservation. Validate a phone address with `isPhoneAddress` (`@funny/shared/phone-connect`).

## UI Rules

**All UI work here MUST use shadcn/ui components and Tailwind CSS. These rules are mandatory.**

- **shadcn/ui first.** Before creating any UI element, check `components/ui/`. Never build buttons, dialogs, dropdowns, inputs, tooltips or similar primitives from scratch.
- **Install what is missing** (`cd packages/client && bunx shadcn@latest add <component>`), never hand-write what shadcn/ui provides. Import base components from `@/components/ui/`.
- **`cn()` for class names.** Compose Tailwind classes with `cn()` from `@/lib/utils`, never raw string concatenation for conditional classes.
- **No additional UI libraries** (Material UI, Chakra, …): shadcn/ui + Tailwind CSS + Radix UI primitives only.
- **`data-testid` on every interactive element** (buttons, inputs, selects, checkboxes, toggles, clickable areas), for Playwright. Kebab-case, `{area}-{element}-{qualifier}`: `sidebar-search`, `review-commit-title`, `` `kanban-card-${id}` ``.

### Make new settings findable

The Preferences and Project Settings sidebars filter a static index of the settings UI, `components/settings/settings-index.ts` (openspec `settings-filter`), because closed pages are not mounted.

- When you add a setting row or a section header, add its entry there (i18n key or literal title, description, optional keywords). Index only static UI, never user data.
- Render it with the indexed primitives of `components/settings/SettingRow.tsx`: `SettingRow` / `SettingsSection` take a required `settingId` (`null` for an element deliberately not indexed); `SettingAnchor` marks a hand-laid-out setting.
- `fitness:settings-index` (in `bun run lint`) fails on an indexed id that nothing renders and on a raw `settings-section-header` class.

### Control heights

A text field, a select, a search field, a button, a toggle group or a tab list has one of two heights, by where it is. Every control in one row has the same.

| Where                                                                                             | Height | How                                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| A form, a settings page, a dialog, a card's actions, the bar at the top of a view                 | 32px   | the default (`sm`): pass no `size`; an icon button `icon-sm`                                                                    |
| A panel's toolbar (search, filters, the browser's URL), or a control edited in place inside a row | 28px   | `size="xs"`, an icon button `icon-xs`; a `SearchBar` in a toolbar `variant="outline"`; `TabsList` and `TabsTrigger` `size="sm"` |

- **Smaller**, only for an action inside a list row or a card's title line: `icon-2xs` (24px), `icon-3xs`, `2xs` and `3xs` (20px).
- **The text size comes with the height** (14px and 12px). Do not set either by hand: `h-*` or `size-*` on one of these controls fails `fitness:client-styling`. The scale is `components/ui/control-size.ts` (Storybook: "UI/Control heights").
- **A menu** (`DropdownMenu`, `Select`, `ContextMenu`, `Command`) has one size, 32px rows with 14px text, whatever the size of the control that opens it.
- **A `Textarea`** has 14px text in a form and `size="xs"` (12px) in a panel.
- **Outside the rule:** the borderless search row that heads a palette or a menu (Ctrl+K, `CommandInput`, `variant="bare"`); a terminal tab's name (`inline`); a control on a phone (`touch`, `lg`, `icon`).
- **Phone.** Every phone screen's top bar is `components/mobile/MobileHeader.tsx`, its buttons `icon-touch`, 44px. What a finger taps elsewhere is 44px too, on a phone only: `icon-sm-touch`, `phone:min-h-touch`, or `touch-target` around a control that stays small.

### Checkboxes and radios

White with a black mark in every theme, light or dark (`--choice`, `--choice-foreground`, `--choice-border` in `globals.css`), never filled with `--primary`: that is black in the light themes, where an unchecked box looked checked. Use `Checkbox` and `RadioGroupItem` and do not recolor them.

### Chip fonts

A chip's font follows what it shows: a literal identifier (branch name, commit SHA, file path) is monospace, a word to read (a GitHub label, a run or thread state) is the normal font. In the powerline (project / branch) the project's name has the font it has in the sidebar's Projects and the branch is monospace; `PowerlineBar` decides it from the segment's key (`project`). Show a branch with `BranchBadge` and a label or state with `LabelBadge` (`components/ui/label-badge.tsx`), and do not override their font at a call site.

### Respect the global font size setting and theme

All UI text, code in diffs, terminals, Monaco editors and chat messages included, **MUST** scale with the user's font size setting. Never hardcode pixel font sizes (`fontSize: 13`, `text-[11px]`). The scales are in `@/stores/settings-store`:

- **Diff panels:** `DIFF_FONT_SIZE_PX[fontSize]` and `DIFF_ROW_HEIGHT_PX[fontSize]`, aligned with the Monaco editor (`DIFF_FONT_SIZE_PX === EDITOR_FONT_SIZE_PX`, row height ≈ `round(1.5 × fontSize)`) so the diff and the code editor share one baseline: do NOT point the diff back at `CODE_*`. Render with the CSS variables `--diff-font-size` and `--diff-row-height`.
- **Terminals and Monaco editors:** `EDITOR_FONT_SIZE_PX[fontSize]` (`TERMINAL_FONT_SIZE_PX` is the same scale). An xterm.js terminal reads the size from the store at creation and has a reactive `useEffect` that syncs `terminal.options.fontSize` + `fitAddon.fit()` when the setting changes.
- **Code in chat** (the size of the message text, `text-sm`: `WaitingCards`, prose code blocks, the `--code-font-size` var): `CODE_FONT_SIZE_PX[fontSize]` and `CODE_LINE_HEIGHT_PX[fontSize]`. The diff does not use this.
- **Code in a tool card** (a file read or written, a command, its output, JSON): `font-mono text-xs leading-relaxed`, the same in every card; `text-sm` is for the card's header.
- **Prose / chat messages:** `PROSE_FONT_SIZE_PX[fontSize]` and `PROSE_LINE_HEIGHT_PX[fontSize]` with `canvasFont(px, useActiveFont('--font-reading'))` (`@/hooks/use-pretext`, `@/hooks/use-active-font`) for pretext layout measurements.
- **Monospace text** is drawn at about 90% of its font size everywhere, by one rule in `globals.css` (`--mono-size-adjust`, a `font-size-adjust` on `font-mono` and the code elements), because its wide letters look larger than the text beside them. Do not make it smaller at a call site. Diffs, Monaco and terminals have their own scale instead (`mono-own-scale` turns the rule off).
- **Fonts.** A theme names two fonts, `--theme-font-sans` and `--theme-font-mono`. Never name a font in a component: read the one in use with `useActiveFont`.
- **Small UI text:** the rem steps `text-4xs` (8px) / `text-3xs` (9px) / `text-2xs` (10px) / `text-compact` (11px), never `text-[Npx]`.
- **Monaco theme.** The dark theme is defined once in `lib/monaco-theme.ts`; every `<Editor>` passes `beforeMount={defineFunnyDarkTheme}` and `theme={monacoThemeFor(resolvedTheme)}`. Monaco themes are global, so a second `defineTheme('funny-dark', …)` recolors every editor.
- **Keyboard focus.** `globals.css` draws one ring for the whole app (`:focus-visible`, the theme's `--ring`, `--focus-ring-width`). Do not write `focus-visible:ring-*` in a component: `focus-ring-outset` moves it out (filled controls, inline chips), `focus-ring-within` draws it on a compound field, `outline-hidden` drops it where focus shows another way.
- **Theme.** All components MUST respect the active theme (light/dark): use its CSS variables (`hsl(var(--foreground))`, `bg-card`, `text-muted-foreground`), never a hardcoded color like `#1b1b1b` or `rgb(255,255,255)`.
- **Lint.** `fitness:client-styling` (in `bun run lint`) fails on a component's own focus style (`focus-visible:ring-*`), `text-[Npx]`, pixel `fontSize`, Tailwind arbitrary colors (`text-[#…]`), inline color literals, `defineTheme(` outside `lib/monaco-theme.ts`, a height class on a control (see Control heights), and a native `title=` tooltip on an HTML element (use `WithTooltip` / `Tooltip` from `components/ui/tooltip`; `<iframe>` and `<img>` keep theirs). A deliberate exception carries `ui-rules-allow: <reason>` on the line or the line above.

## Logging & Telemetry

**Always send logs to Abbacchio** (OTLP), through the existing utilities.

- **Logs:** `createClientLogger(namespace)` from `@/lib/client-logger.ts`, one per module/store. No bare `console.log` / `console.error`.
- **Metrics/Traces:** `metric()` and `startSpan()` from `@/lib/telemetry.ts`. New stores, hooks and significant UI interactions get log calls and spans (API call duration, user action traces).
- **Lint** (`abbacchio/*`, `tools/oxlint/abbacchio`): a unit on every metric, no ids in its attributes, spans ended, the caught error in the log. New log messages are constant, with their values as fields.
- **Export is enabled by the endpoint, not by the environment.** `VITE_OTLP_ENDPOINT` turns client telemetry on in development too (same rule as the runtime). `VITE_OTLP_ENABLED=false` silences a tab.

### Log levels are PERMANENT — do not add/remove logs per investigation

Instrumentation is a fixed fixture of the code: leave detail in place and toggle visibility at runtime. Choose the level by frequency, not by importance right now:

- `error` / `warn` — unexpected failure paths. **Always on** in prod; never gate behind any flag.
- `info` — milestones per session (WS connect, transport name, `agent:result` received, route and auth changes). **Always on** in prod.
- `debug` — high-frequency traces (every WS chunk, RAF flush, status transition, render cycle). **Off in prod by default**, toggled at runtime. `trace` (per-keystroke, per-frame) is reserved.

**Default level:** `info` in prod, `debug` in dev, set in `client-logger.ts` (`resolveClientLogLevel()`): do NOT change it. The `AbbacchioProvider` console capture in `main.tsx` reads the same resolver, so there is one level for the whole client; never hardcode a `level` prop there.

**Runtime toggles** (DevTools console; work in prod, apply at once with no reload): `__funnyLog.setLevel('debug')`, `.setNamespaceLevel('ws', 'debug')`, `.clearNamespaceLevel('ws')`, `.clear()`. A namespace override wins over the global floor until it is cleared.

- **`client-logger.ts` owns the resolution.** Do NOT set a level directly on a logger returned by `createClientLogger` (one shared instance per namespace): `Logger.child()` delegates through the prototype, so a child that sets its own level shadows the parent permanently and stops following the toggles.
- **localStorage keys:** `funny:log-level` (global floor: `trace|debug|info|warn|error|fatal`) and `funny:log-ns:<namespace>`. Written by hand they take effect on the next page load. **Do not introduce new toggle keys or rename these**: other agents, scripts and runbooks depend on them.

### Metric / log decision rule

- High-frequency event you want to see **always** (every result, WS connect, API call), or a line that would say "X happened with value Y" → **metric**, NOT a log: `metric('x', y, { attributes: {...} })`.
- Causal chain across async boundaries (WS event → store applied) → **span** via `startSpan()`, not two log lines.
- Discrete milestone or unexpected condition → `info` / `warn` / `error` log.

### Permanent instrumentation points — do not remove

They diagnose production-only issues without redeploying. When refactoring around them, KEEP them, and add any new always-on metric/span that diagnoses a class of prod issue to this list. How to read each one: [openwiki/architecture/client-platform-boundary.md](../../openwiki/architecture/client-platform-boundary.md#permanent-client-telemetry).

- **`service.version`** on every record (`@funny/shared/lib/telemetry-identity`): the short commit, plus `-dirty`. A dev page keeps the commit it was loaded with, even after a hot update: reload it to measure new code.
- **`ws.connected`** (counter, `transport`) — `hooks/use-ws.ts`, every Socket.IO connect. `transport=polling` means a reverse proxy fails the WS upgrade (dropped trailing events).
- **`ws.transport_upgrade`** (counter, `transport`) — polling upgraded to websocket. Missing samples = the upgrade never happened.
- **`ws.protocol_incompatible`** (counter) — `lib/realtime/protocol-mismatch.ts`: the server rejected `browser.v1`. Explains a browser panel stuck on "Spawning Chrome…" until a reload.
- **`ws.connect_refused`** (counter, `reason` = shutting-down|origin) — `lib/realtime/connect-refusal.ts`. `shutting-down` with no `ws.connected` after it means the client's retry never got through.
- **`ws.result_received`** (counter, `status`) — `hooks/ws-event-dispatch.ts`, every `agent:result`. Tells "event never arrived" from "arrived but the store didn't apply".
- **`ws.dispatch_result`** (span, `status`) — the result→store-applied path. Surfaces React 19 transition lag.
- **`review.refresh_outcome`** (counter, `outcome` = applied|superseded|aborted|error, `files`, `source`) — `hooks/use-diff-data.ts`, every Changes-tab diff-summary refresh. Separates the two ways the review pane wrongly shows "No changes" on a dirty tree: the fetch returned 0 files, or the epoch/abort guard discarded a good answer.
- **`review.reset_gate`** (counter, `decision` = refresh|defer|skip-branch-hydration) — `hooks/use-review-state.ts`, the reset effect that refreshes on thread/project switch. No sample for a switch ⇒ the effect never ran; `defer` ⇒ the right pane was closed.
- **`thread.open_fits_in_view`** (counter, `fits`) — `components/thread/use-report-open-fit.ts`, once per thread open. Diagnoses recaps offered on one-screen threads (openspec `thread-recap`).
- **`thread.scroll_restore`** (counter, `outcome` = bottom|anchor|progress) — `components/thread/use-frozen-scroll.ts`, once per thread switch. Diagnoses "thread reopens at the wrong scroll position".
- **`ui.long_frame`** (gauge, ms; `dominant` = script|style-layout|other, and the scripts to blame) — `lib/long-frame-telemetry.ts`, every frame of 100 ms or more that blocked the main thread. Diagnoses "the UI is slow / scroll is jerky".
- **`ui.react_commit`** (gauge, ms; `surface`, `phase`, `base_ms`, `visible`, `cause`) — `components/RenderProfiler.tsx` (`lib/react-commit-telemetry.ts`; causes from `useRenderCause`, `lib/render-cause.ts`), every React commit of 50 ms or more in a wrapped surface. Names the component behind a `ui.long_frame` that only says `react-dom`. No samples from production.
- **`thread.load.commit_ms` / `thread.load.paint_ms`** (gauges; `path` = select|live, `priority`, `messages`) — `lib/thread-load-commit-telemetry.ts`, marked in `stores/thread-store-select.ts` and `stores/thread-store-live-refs.ts`, reported by `hooks/use-thread-load-commit-telemetry.ts`: publish of a fetched thread → React commit → next frame. Explains `http.client.handling_ms` for `threads.get`; works in production.
- **`thread.load.queue_ms`** (gauge, `path` = live) — `stores/live-landing-queue.ts`, how long a grid column's fetched thread waited to land; not part of `paint_ms`.
- **`thread.load.fetch`** (counter; `source` = data-actor|live|refresh, `mode` = full|reused|updated|changed, `reason` of a full download) — `lib/thread-snapshot-reuse.ts` (`stores/thread-store-refresh.ts` for `refresh`), every `threads.get` that loads a thread. Shows whether reopens reuse the kept snapshot or bypass `fetchThreadForOpen`.
- **`http.client.shared`** (gauge; `method`, `path`) — `client-core/src/api-client.ts`, each GET that shared the answer of an identical GET started less than `SHARED_GET_WINDOW_MS` before. Names routes with two callers to merge at the source.
