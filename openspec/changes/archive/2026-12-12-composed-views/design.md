# Design

## Context

- `App.tsx` decides the window's layout from booleans in `ui-store` (`settingsOpen`, `generalSettingsOpen`, `analyticsOpen`, `testRunnerOpen`, `automationInboxOpen`, `addProjectOpen`, `liveColumnsOpen`, `allThreadsProjectId`) plus two route fields (`workflowsProjectId`, `externalClaudeSessionId`). `isFullScreenView` ORs most of them, `hostsTools` re-admits analytics and tests, and `anotherViewOpen` / `useInboxFillsWindow` / `useLeftViewFillingWindow` repeat the same list with different members to decide which overlay wins.
- The left view (`lib/left-view.ts`) is URL-only: `/kanban`, `/factory`, `/inbox` fill the window; `?left=<view>` shows the view beside a thread. Kanban and factory already open threads through `useLeftViewPath`, so their opening behaviour is shared; what differs is the overlay (`FullWindowLeftView` for both, `FullWindowInbox` for the inbox, which also covers the tools).
- The panel registry (`lib/tool-panels/registry.ts`, from the in-flight `tool-panels` change) declares review, files, comments and activity. Terminal (per project, `terminal-store`), browser (per browser session, `browser-panel-store`) and tests (`testRunnerOpen`) are toggled from the rail by hand-written buttons. `tool-panels` kept them out of `openPanels` on purpose because their open state is not global.

## Goals / Non-Goals

**Goals:**

- One function answers "what is the active view and which kind is it", read by `App.tsx`, the rail and the URL sync.
- One catalog declares every tool dock; each composed view lists what it accepts.
- Each dock keeps the open state it has today (global, per project, per browser session).

**Non-Goals:**

- Splitting review into separate docks (Issues, PRs, Actions as docks of their own). The catalog makes it possible later.
- User-arranged layouts or new dock locations.
- Changing what any view or dock shows, or the mobile layout.
- Turning the view booleans in `ui-store` into routes (worth doing, but a separate change).
- The mobile layout (`MobilePage`), which keeps its own navigation.

## Decisions

### A view table in `lib/views/registry.ts`

```ts
type ViewId =
  | 'threads'
  | 'grid'
  | 'inbox'
  | 'kanban'
  | 'factory' // composed
  | 'settings'
  | 'preferences'
  | 'project-settings'
  | 'workflows'
  | 'analytics'
  | 'all-threads'
  | 'external-session'
  | 'add-project';
interface ViewDef {
  id: ViewId;
  kind: 'single' | 'composed';
  docks?: readonly DockId[]; // composed only
  reviewTabs?: readonly ReviewTabId[]; // when docks includes 'review'
  railSwitch?: { icon; labelKey; labelFallback }; // shown in the view switcher
}
```

`resolveActiveView(route, uiFlags, leftView)` is a pure function that returns the `ViewDef` from the parsed route, the existing `ui-store` flags and `leftViewOf`. It encodes today's precedence (settings over analytics over tests over inbox over the board…) once, and replaces `isFullScreenView`, `hostsTools`, `anotherViewOpen`, `useInboxFillsWindow` and `useLeftViewFillingWindow`. `useActiveView()` wraps it for React. Plain data and a pure function, so the precedence is unit-tested as a table. Alternative: route-based views only. Rejected for this change: the flags have many writers (shortcuts, command palette, deep links) and moving them is a separate change (Non-Goals).

Tests stays a `center` dock, not a view: it replaces the main dock while the other docks stay, which is what `hostsTools` does for it today.

### The dock catalog grows from the panel registry

`TOOL_PANELS` becomes `TOOL_DOCKS` in the same module, with `location: 'right' | 'bottom' | 'center'` and a `state` field naming the owner of its open flag:

- `'panels'`: `ui-store.openPanels` (review, files, comments, activity), as today.
- `'terminal'`: `terminal-store`, per project.
- `'browser'`: `browser-panel-store`, per browser session.
- `'tests'`: `ui-store.testRunnerOpen`.

A small adapter per owner (`isOpen(ctx)`, `toggle(ctx)`, `close(ctx)`) lets the rail and the shortcuts treat every dock alike without moving the state. This keeps the `tool-panels` decision (per-scope state stays where it is) and still gives one declaration per dock. Alternative: one `openPanels` map with scope keys. Rejected: it would duplicate state that terminal and browser already scope correctly.

### A saved workspace per composed view

A new `stores/view-workspaces.ts` keeps one snapshot per composed view:

```ts
interface ViewWorkspace {
  location: string; // path + search, e.g. /projects/p/threads/t?left=factory&panel=review&tab=ci
  docks: readonly DockId[]; // open docks when the view was left
  reviewSubTab?: ReviewTabId;
}
```

`useViewWorkspaces()`, mounted once in `App.tsx`, watches the resolved active view id. When it changes from composed view A to B:

1. Save A's snapshot (current location, open docks through each owner's `isOpen`, `reviewSubTab`).
2. If B was entered from the view switcher and has a snapshot, navigate to its `location` and apply its docks: open the listed ones, close every other dock (through each owner's `open` / `close`; the terminal acts on the current project, the browser on the current session). Without a snapshot, close the docks B does not accept and keep the rest.
3. If B was entered from a link (deep link, `navigate` from a card, back / forward), the URL wins: only close the docks B does not accept and leave the rest, then apply the URL's `?panel=` / `?tab=` as today.

A single view saves nothing and applies no docks: it hides them (it accepts none), and leaving it re-enters the previous composed view as a switcher entry, so its snapshot is applied. The switcher passes `{ fromSwitcher: true }` in the navigation state, which is how step 2 and 3 are told apart.

Persisted at the `stores/` boundary in localStorage (`views.workspaces.v1`, one JSON object keyed by view id), so it survives a reload; a snapshot whose location no longer parses (deleted thread, removed project) falls back to the view's home route. `reviewSubTab` becomes per view through the snapshot; the global value stays as the live value of the active view.

Alternative: keep only the URL per view (the location) and leave the docks global. Rejected: the docks are the part the user loses track of, and the terminal and browser are not in the URL. Alternative: filter docks at read time and never close them. Rejected: the stored flags would then disagree with what the user sees in each view.

The effect keys on the resolved view id, after the route has settled, so a navigation that passes through an intermediate state (queue → thread beside it, which only adds `?left=`) does not count as a view change.

### Review sub-tabs per view

`REVIEW_TABS` (today in `App.tsx`) moves next to the catalog, and each view that accepts review lists its `reviewTabs`. The right pane builds the dockview tabs from the active view's list. When `reviewSubTab` or `?tab=` names a tab the active view does not show, the pane shows the view's first sub-tab. The sub-tab is saved per view in the view's workspace (see above).

### Rail from the two tables

`ToolRail` renders only the docks of the active view with `inRail`; its view switcher and the `onShowSidebar` hook that expanded the thread list leave it. In a single view the rail is not rendered. Disabled-when-unavailable stays as in `tool-panels`.

### The global sidebar is a shadcn `Sidebar` outside dockview

`components/app-sidebar/AppSidebar.tsx` is a shadcn `Sidebar` with `collapsible="icon"`, placed as a flex sibling before the dockview (`[app sidebar | dockview | rail]`), the same reason the rail sits outside it: a saved layout cannot resize or lose it. Its parts follow the shadcn blocks: `SidebarHeader` with a project switcher (the _team switcher_ pattern: a `DropdownMenu` built from the current `SidebarProjectPicker` and `OrgSwitcher`, plus "project settings" and "add project"), `SidebarContent` with a `SidebarMenu` of the views built from the view table's `railSwitch` entries (renamed `nav`), and `SidebarFooter` with preferences and the _nav-user_ avatar menu built from today's `SidebarFooter`.

One `SidebarProvider` wraps the app and now owns the global sidebar, so the shadcn Ctrl+B handler (`components/ui/sidebar.tsx`) collapses it; its cookie / storage keeps the state across reloads. The thread list stops using `useSidebar()` for its own open state: it is the navigator of the dockview's left group, sized per view (the left group's width is saved per view in the view workspace), and it is shown only when the active view declares a navigator. `SidebarTopBar`'s collapse button and the rail's `onShowSidebar` are removed. The search button in `SidebarTopBar` stays with the thread list.

Alternative: put the views in the dockview's left edge group above the navigator. Rejected: the edge group is part of the saved layout and is the navigator's place, and a collapsible icon column is what the shadcn `Sidebar` already gives.

### The selected project is global

`project-store.selectedProjectId` already exists; the global selector writes it, and every view reads it (the thread list's filter, kanban and factory boards, review in project mode). It is not part of a view's workspace: switching views keeps the project. Scratch threads ignore it (`getSidebarBucket`).

### Board views share one host

Inbox, kanban and factory are the same pattern: the board view is the main dock until an item is opened, then it moves to the left column and the thread takes the center (`?left=<view>`). They already open threads through `useLeftViewPath`. `FullWindowLeftView` serves kanban and factory; the inbox's `FullWindowInbox` differs only in also covering the tools. The inbox moves onto `FullWindowLeftView` (renamed `FullWindowBoard`), so the three fill the navigator and center, leave the docks around them, and share one view definition shape (same docks, same review sub-tabs).

### Analytics becomes single

`analyticsOpen` stops being in `hostsTools` (which disappears). Its view def has no docks, so the open docks are hidden while it is open and the previous view's workspace is restored when it closes.

## Risks / Trade-offs

- [Four columns (global sidebar, navigator, main dock, right docks) on a laptop screen] → The global sidebar collapses to a ~48 px icon column with Ctrl+B and remembers it; board views without a thread show no navigator.
- [Ctrl+B is also bold in Monaco and in the prompt editor] → The shadcn handler already runs today for the thread list; keep its behaviour (it ignores nothing), and check by hand that Ctrl+B in the prompt and in Monaco still does what it did before.

- [The precedence between overlapping flags changes by accident] → Port today's behaviour into a table test of `resolveActiveView` first, before deleting the old expressions.
- [Users who used terminal or review on top of analytics lose that] → Called out in the release notes; a single view's entry can be changed to composed in one line of the view table.
- [Restoring a view navigates, which adds a history entry and could fight a link] → The switcher is the only caller that restores (`fromSwitcher`); links, cards and back / forward never restore. Restoring uses `replace` when the switcher already pushed the view's home route.
- [A terminal snapshot taken in one project applied in another] → The terminal dock opens or closes for the current project only; its sessions are not recreated.
- [Closing docks on a spurious view change (an intermediate route during navigation)] → The close effect keys on the resolved view id and is covered by tests for the board → thread navigation, which passes through `?left=`.
- [Inbox covered the tools on purpose (it hid the sidebar's 40px strip)] → The board host already stops at the center panel's edges with `useCenterPanelInset`; the sidebar strip is collapsed the same way it is for kanban.
- [e2e tests that expect disabled tool icons in single views] → Update them in the same commit as the rail change.

## Migration Plan

Four PRs, each revertible: (1) view table and `resolveActiveView` replacing the inline expressions, no visible change; (2) dock catalog with terminal, browser and tests entries, the per-view accepted docks and review sub-tabs, per-view saved workspaces, rail filtering; (3) analytics as single view and the inbox on the shared board host; (4) the global sidebar, with the project selector, views, preferences and user menu moved out of the thread list and the rail. One new localStorage key (`views.workspaces.v1`); no existing stored state changes.
