# Proposal

## Why

The window has grown views one at a time, and each decides on its own whether it keeps the tools: `App.tsx` lists the full-screen views in `isFullScreenView`, then re-admits some of them through `hostsTools` (analytics, tests), and the inbox, the kanban board and the factory queue each have their own overlay (`FullWindowInbox`, `FullWindowLeftView`). The rail shows every tool everywhere and disables the ones that do not apply, and terminal, browser and tests are wired outside the panel registry. There is no rule that says which views are a single page and which are a workspace of several docks, so every new view (and every new tool) re-opens the question.

## What Changes

- **Two kinds of view.** A **single view** fills the window with one content and no tool docks: settings, preferences, project settings, workflows, **analytics** (today it keeps the tools), the all-threads list, external Claude sessions and the add-project / clone / login / setup screens. A **composed view** is a workspace of docks: a navigator on the left, a main dock in the center and the tool docks the view accepts around it.
- **The composed views:** threads (thread list + thread), grid (thread list + thread columns), and the three **board views**, inbox, kanban and factory: the board is the main dock, and opening an item opens its thread in the center with the board moving to the left column (`?left=<view>`). The three follow the same rule for opening a thread and accept the same docks.
- **One dock catalog.** The panel registry (`lib/tool-panels/registry.ts`) grows into the catalog of every tool dock: review, files, comments, activity, terminal, browser and tests. Each entry declares its location (`right`, `bottom`, `center` for tests) and who owns its open state (the shared `openPanels`, the per-project terminal store, the browser session). Each composed view declares which docks it accepts.
- **Git stays one dock, with sub-tabs per view.** Review keeps its sub-tabs (Changes, History, Stash, Worktrees, PRs, Actions, Issues), and each view lists the ones it shows: the board views drop Stash and Worktrees. Splitting review into separate docks is out of scope.
- **Each composed view remembers its state**: the thread it had open, its open docks and its review sub-tab. Leaving it closes the docks the next view does not accept; coming back from the view switcher restores it as it was, also after a reload. A link that names a thread or a dock wins over the saved state. Single views show no dock and save nothing.
- **A global sidebar** (shadcn `Sidebar`, collapsing to icons with Ctrl+B, never hidden) at the window's left edge holds the project selector (with the organization, "all projects", the project's settings and adding a project), the views, the preferences and the user's avatar menu. They leave the thread list, which today carries the project picker, the user menu and the settings button although they apply to every view, and the right rail, which today holds the view switcher and opens and closes the thread list.
- **A view's navigator belongs to the view**: the thread list in threads and grid, the board in a board view once a thread is open. Nothing toggles it from outside, and a view without one shows none.
- **The rail follows the view** and holds only tool docks: those the active view accepts. A dock the view accepts but the open thread cannot use (a scratch thread's review) stays disabled, as today. **BREAKING** for muscle memory only: analytics no longer shows the tool docks, docks now belong to a view (opening the factory no longer carries the threads view's tests dock), and the rail's tool icons disappear in single views, the view icons move from the right rail to the global sidebar, and Ctrl+B collapses the global sidebar instead of the thread list.
- **Single views show no tool rail**; the global sidebar is their way back.

## Capabilities

### New Capabilities

- `composed-views`: the global sidebar, which views exist, whether each is single or composed, which docks a composed view accepts and where they go, how a thread opens from a board-like view, and what the rail shows in each kind of view.

### Modified Capabilities

None in `openspec/specs/`. The in-flight `tool-panels` change (not archived) owns the registry and the rail; this change builds on it and states in its own spec where its rail and grid requirements now depend on the active view.

## Impact

- One new localStorage key, `views.workspaces.v1`.
- Client only: `App.tsx` (`isFullScreenView`, `hostsTools`, `FullWindowInbox`, `FullWindowLeftView`, `LeftSidebar`), `lib/tool-panels/registry.ts`, `lib/left-view.ts` / `hooks/use-left-view.ts`, `components/tool-rail/ToolRail.tsx`, a new global sidebar (`components/app-sidebar/`), the thread list's top bar and footer (`components/sidebar/SidebarTopBar.tsx`, `SidebarFooter.tsx`, `SidebarProjectPicker.tsx`, `OrgSwitcher.tsx`), `stores/ui-store.ts` (the view flags), `KanbanSidebarView` / `KanbanView` / `FactoryQueueView` (thread opening), `AnalyticsView`, and the unit and e2e tests of the rail, the left views and analytics.
- No server, runtime or API change.
