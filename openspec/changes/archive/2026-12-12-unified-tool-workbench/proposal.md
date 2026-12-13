# Proposal

## Why

The right side of a composed view mixes three panel models that look the same on the tool rail but behave differently: two exclusive tab groups (Local: Changes / History / Stash / Worktrees, GitHub: PRs / Actions / Issues) that share `openPanels.right` and destroy each other's tabs (and splits, and local state) when the user switches between them; two single panels without a Dockview tab (Comments, Activity), one with a close button and one without; and four independent side docks (Files, Browser, Desktop, Factory lanes), each with its own store, tab, close and popout. A user cannot keep Changes and PRs open side by side, cannot close a Git tab from the tab itself, and every new tool needs a decision about which of the three models it joins. Editors such as Antigravity solve this with one workbench of ordinary tabs and a searchable "+" launcher that opens any tool; Funny already runs on Dockview, which supports exactly that.

## What Changes

- **One workbench of first-class tabs.** Every tool on the right is an ordinary Dockview tab with icon, title, close button, drag to reorder, split, float and popout: Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Factory lanes, and Terminal (the test runner stays a center view, listed in the launcher). No tab is closed or rebuilt because another tool was opened.
- **Git and GitHub are split into individual tools.** The `review` (Local) and `github` docks with sub-tabs are replaced by seven tools, each opened, closed and remembered on its own. **BREAKING** for the composed-views requirement "Git is one dock with sub-tabs per view".
- **A "+" launcher.** The workbench's tab bar has a `+` button that opens a **New tab** page: a search box and the tools available in the current context, grouped (Git, GitHub, Workspace, Thread, Factory). Choosing a tool turns the New tab into that tool, or, for a singleton already open, focuses it and closes the New tab. An empty workbench shows the launcher.
- **The tool rail is removed.** **BREAKING** for the tool-panels requirement "A tool rail opens and closes panels". The right workbench is shown and hidden with one toggle in the window's top-right corner (and a keyboard shortcut); the existing Alt+key shortcuts, `?panel=`, the thread's ⋮ menu and notifications open tools through the same `openTool` action.
- **Singletons and multi-instance tools.** Every tool is a singleton (opening it again focuses the existing tab) except Terminal, which opens a new tab each time. The Browser is the thread's one browser (the session its agent shares), so it is a singleton too (decided with the user during implementation).
- **Terminal lives in both places.** It keeps its bottom dock and `Ctrl+\`` toggle by default, and can also be opened as a workbench tab from the launcher; Dockview moves tabs between the two areas.
- **One open-tools state.** The per-panel stores (`ui-store.openPanels.right`, `lanes-panel-store`, `files-panel-store`, `browser-panel-store`, `desktop-panel-store`) are replaced by one workbench state per composed view: which tool tabs are open, their order and the active one. The view workspace (`view-workspaces`) saves and restores it; `defaultDocks` becomes default tools.
- **One tab skeleton.** The tools share a header (`TabToolbar` + `TabSearchRow`), load only while visible (`useDockPanelVisible`, including Worktrees), and the GitHub tools all sit behind `GitHubProjectGate` (including Actions).
- Saved Dockview layouts are discarded once (new layout key). **BREAKING** for saved layouts only.
- Out of scope: the mobile review (`ReviewPane` with its tab bar stays the mobile layout; the `mobile-review` spec is unchanged), the left navigator, and opening individual files as tabs.

## Capabilities

### New Capabilities

- `tool-workbench`: which tools exist and where, how a tool is opened from the launcher, the keyboard, the URL and other entry points, singleton and multi-instance behavior, the workbench toggle that replaces the rail, the Terminal in both areas, per-view persistence of open tools, and the shared tab skeleton.

### Modified Capabilities

- `tool-panels`: the registry, rail, disabled-icon, one-panel-per-location and reload requirements are removed (replaced by `tool-workbench`); the grid-selection requirement is reworded for the launcher.
- `composed-views`: "Git is one dock with sub-tabs per view" and "The rail follows the active view" are removed; the tool catalog becomes the per-view list of accepted tools (the test runner stays a center view, listed in the launcher); the view-state requirement saves the workbench instead of docks and a review sub-tab; mentions of the rail are dropped.

## Impact

- Client only: `lib/tool-panels/registry.ts` (becomes the tool catalog), `components/tool-rail/*` (removed), `components/DockviewLayout.tsx`, `components/dockview/*` (`use-layout-panel-ops`, `PanelHost`, `RightTabHeader`, `use-panel-hosts`, `layout-ids`, `popout-dock`, `dock-placement`), `stores/dock-state.ts`, `stores/ui-store.ts`, the per-dock stores, `stores/view-workspaces.ts` / `hooks/use-view-workspaces.ts`, `lib/views/registry.ts`, `hooks/use-thread-project-sync.ts` (`?panel=`), keyboard shortcuts, `ThreadHeaderActions` (⋮ entries), the review-pane panels (`ChangesPanel`, `WorktreesPanel`, `ReviewPaneStateContext`), `ChangesToolbar`, `WorktreeSettings`, `StashTab`, `ActionsTab`, `CommentsPane`, `ActivityPane`, the `App.tsx` fallback to the legacy `ReviewPane` on desktop, i18n strings, and the unit / e2e tests using `tool-rail-*` test ids.
- No server, runtime or API change.
