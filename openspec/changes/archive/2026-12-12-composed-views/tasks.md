# Tasks

## 1. View table (no visible change)

- [x] 1.1 Add `lib/views/registry.ts` with every view (`kind`, accepted docks for composed views, rail switch metadata) and a unit test that ids are unique and every composed view declares docks
- [x] 1.2 Add the pure `resolveActiveView(route, uiFlags, leftView)` and a table test that pins today's precedence (settings, preferences, workflows, external session, analytics, tests, inbox, add-project, all-threads, grid, kanban/factory filling the window, `?left=` views, threads); verify the test passes against today's behaviour
- [x] 1.3 Add `useActiveView()` and replace `isFullScreenView`, `hostsTools`, `anotherViewOpen`, `useInboxFillsWindow` and `useLeftViewFillingWindow` in `App.tsx` with it, analytics still hosting tools for now; verify the client tests, `DockviewLayout` tests and `bun run typecheck` pass

## 2. Dock catalog and rail by view

- [x] 2.1 Grow `TOOL_PANELS` into `TOOL_DOCKS` with terminal (`bottom`), browser (`right`) and tests (`center`) entries and a `state` owner per dock, with adapters over `ui-store`, `terminal-store` and `browser-panel-store`; verify with registry and adapter unit tests (toggle terminal per project, browser per session)
- [x] 2.2 Check the active view's accepted docks before opening from `?panel=` and the Alt shortcuts; verify with a test that `?panel=tests` in the factory view does not open it
- [x] 2.3 Add `stores/view-workspaces.ts` (one snapshot per composed view: location, open docks, review sub-tab; persisted as `views.workspaces.v1`, falling back to the view's home route when the location no longer resolves); verify with store unit tests for save, restore, persistence and the fallback
- [x] 2.4 Add `useViewWorkspaces()`, mounted once in `App.tsx`: on a view change save the old view, restore the new one when entered from the switcher (`fromSwitcher`), otherwise let the URL win and close only the docks the new view does not accept; verify with tests for every scenario of "Each composed view remembers its own state" (factory leave and return, tests closed in factory and back in threads, per-view docks, first visit, link wins, analytics and back, reload) and that queue → thread beside it is not a view change
- [x] 2.5 Move `REVIEW_TABS` next to the catalog and build the review dock's tabs from the active view's `reviewTabs`, falling back to the first tab for a hidden `reviewSubTab` or `?tab=` without overwriting it; verify with tests that the factory shows no Stash / Worktrees and that `?panel=review&tab=stash` opens on Changes there
- [x] 2.6 Build the rail's dock icons from the catalog and the active view (only accepted docks, disabled when unavailable; the view switcher stays on the rail until group 4 moves it); verify with `ToolRail` tests for threads and factory
- [x] 2.7 Rename the rail's hand-written terminal / browser / tests buttons onto catalog entries, keeping their `tool-rail-*` test ids; verify the ToolRail test and the affected e2e specs
- [x] 2.8 Update the `ToolRail` entry in `CLAUDE.md` ("Key components") to describe the view table, the dock catalog, the per-view workspaces and the per-view rail; verify `bun run lint`

## 3. Analytics single, inbox on the board host

- [x] 3.1 Mark analytics as a single view (no docks); verify with a `resolveActiveView` case and a test that analytics shows no dock and no tool icon, and that closing it restores the previous view's docks
- [x] 3.2 Move the inbox onto the shared board host (`FullWindowLeftView` → `FullWindowBoard`) so it leaves the docks around it; verify with a test that opening a thread from the inbox keeps `?left=inbox` and the rail shows the inbox's accepted docks
- [x] 3.3 Give inbox, kanban and factory one shared board-view definition (same docks, same review sub-tabs) and check the three open threads through `useLeftViewPath`; verify with a test that the three give the same rail dock icons and review tabs

## 4. Global sidebar

- [x] 4.1 Add `components/app-sidebar/AppSidebar.tsx` (shadcn `Sidebar`, `collapsible="icon"`) as a sibling before the dockview, with the views menu from the view table (active view marked, inbox unread count, tooltips when collapsed, `app-sidebar-view-<id>` test ids); verify with a component test that each item opens its view and the active one is marked
- [x] 4.2 Add the project selector in its header from `SidebarProjectPicker` and `OrgSwitcher` (organization, all projects, the projects, project settings, add project; `app-sidebar-project-*` test ids) writing `selectedProjectId`; verify with tests that picking a project filters the thread list and the kanban board, keeps scratch threads listed, and that "project settings" opens the selected project's settings
- [x] 4.3 Move preferences and the user menu (profile, shortcuts, logout) from `components/sidebar/SidebarFooter.tsx` to the global sidebar's footer (`app-sidebar-preferences`, `app-sidebar-user-menu`, `app-sidebar-logout`); verify with tests that they work from the global sidebar and that the thread list renders no footer
- [x] 4.4 Give the `SidebarProvider` to the global sidebar (Ctrl+B / Cmd+B and its button collapse it to icons, state kept across reloads); stop the thread list from using `useSidebar()`, remove `SidebarTopBar`'s collapse button, the thread list's project picker and the rail's `onShowSidebar` and view switcher; verify with tests for Ctrl+B, reload, and that switching views never toggles the thread list
- [x] 4.5 Show the navigator column only for views that declare one, with its width saved per view in the view workspace; verify with tests that the factory with no thread has no navigator and that the thread list keeps its own width in the threads view
- [x] 4.6 Update e2e specs that use `sidebar-user-menu`, `sidebar-settings`, `sidebar-logout`, `sidebar-collapse`, `sidebar-project-picker*` and `tool-rail-<view>` to the new test ids, and update `CLAUDE.md` ("Key components": `Sidebar`, `ToolRail`, the new global sidebar); verify `bun run lint` and the affected Playwright specs

## 5. Integration

- [ ] 5.1 Run `bun run lint`, `bun run typecheck` and the client tests, and check by hand in the browser: the global sidebar (collapse with Ctrl+B, reload, project switch, preferences, logout), Ctrl+B in the prompt editor and Monaco, every single view (no rail, way back through the global sidebar), threads / grid / inbox / kanban / factory rails, leaving and re-entering each view (same thread, docks, sub-tab), deep links with `?panel=` and `?left=`, reload, back from a board
