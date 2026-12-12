# Tasks

## 1. Tool catalog and controller (no visible change)

- [x] 1.1 Add `TOOLS` / `ToolDef` / `ToolId` to `lib/tool-panels/registry.ts` (groups, instances, aliases `review`→changes and `github`→prs, `defaultArea`, `isAvailable`) and verify a new `tool-catalog.test.ts` checks unique ids, Alt keys and URL params, a title key per tool, and that only browser and terminal are `multi`
- [x] 1.2 Add `components/workbench/tool-components.tsx` mapping every `ToolId` to a lazy component and verify the catalog test asserts every tool has a component
- [x] 1.3 Implement `components/workbench/workbench-controller.ts` (`openTool`, `closeTool`, `focusTool`, panel id scheme `tool:<id>[:<instance>]`, intent queue until Dockview `onReady`) and `stores/workbench-store.ts` (`shown` per view + read-only mirror from Dockview events); verify unit tests with a fake Dockview API cover singleton focus, multi-instance add, queued intents and mirror updates
- [x] 1.4 Route the Alt+key shortcuts, `?panel=` (`use-thread-project-sync.ts`), the thread ⋮ menu entries and notifications through `openTool` while today's layout still renders; verify existing unit/e2e tests for shortcuts and `?panel=` pass and `?panel=review` / `?panel=github` still open the right content (unit tests pass; the Playwright run is part of 7.1)

## 2. Individual Git and GitHub tool tabs

- [x] 2.1 Replace the `review` / `github` sub-tab panels with seven tool panels (Changes, History, Stash, Worktrees, PRs, Actions, Issues) opened by the controller (`components/workbench/dockview-workbench-dock.ts`, enabled while the desktop layout is mounted), with native Dockview tabs (close, float, popout); remove `RightTabHeader`; verified by real-Dockview tests in `DockviewLayout.integration.test.tsx` (open side by side, close one tab, restore after reload) and in an isolated instance (Alt+G, Alt+P, `?panel=history` after reload)
- [x] 2.2 Remove `syncRightPanels`, the right-pane props and sync hooks of `DockviewLayout`, and `right:` panel ids (layout key `v10`); `openPanels.right` stays only as the mobile review overlay's state, and `dock-state` maps the right panels onto tool tabs for the view workspaces; views accept tools through `viewAcceptsTool` (derived from `docks` / `reviewTabs` until 4.4); verified by `bun run typecheck` and the full client suite
- [x] 2.3 Turn Comments and Activity into ordinary tool tabs opened from the ⋮ menu through `toggleTool` (their own headers go in 6.1); verified by the controller tests and the client suite
- [x] 2.4 Verify a regression test proves switching from Changes to PRs keeps Changes' search text (`DockviewLayout.integration.test.tsx`: "switching from Changes to Pull Requests keeps Changes as it was")

## 3. Launcher and workbench toggle

- [x] 3.1 Build `ToolLauncher` (shadcn `Command`: grouped tools available in context and accepted by the view, search by title or keyword prefix, keyboard navigation, `data-testid`s; Tests opens the center test runner, Terminal a new bottom terminal until 5.2) and verify `ToolLauncher.test.tsx` and `tool-launcher-groups.test.ts` (filtering, scratch thread, unaccepted tools hidden, Enter, Escape)
- [x] 3.2 Add the `+` header action on right-area groups that opens a `tool:launcher:<n>` panel, and replace-on-choose / focus-singleton-and-close in the controller; verified by the controller and launcher tests and in an isolated instance (`+`, type "act", Enter → Actions tab)
- [x] 3.3 An empty workbench shows the launcher: showing it with no tab opens a New tab, and closing the last tool tab leaves one (the controller does it: Dockview's watermark only shows when the whole layout is empty); verified by the controller tests
- [x] 3.4 Add `WorkbenchToggle` in the thread's header and the board views' header (decided with the user) and `Ctrl+Alt+B` / `Cmd+Option+B`, hiding by group visibility; a single view suspends the workbench; verified by the controller tests and in an isolated instance (hide, show, Ctrl+Alt+B, settings and back)
- [x] 3.5 Delete `components/tool-rail/*`, `ToolRail.test.tsx`, `isRightPaneVisible` and the rail's CSS; move the e2e specs from `tool-rail-review` to Alt+G / `workbench-toggle`; verified by `bun run lint` on the client and the full client suite (the Playwright run is part of 7.1)

## 4. Side docks and persistence

- [x] 4.1 Open Files, Desktop and Factory lanes through the controller as workbench tabs; remove `files-panel-store`, `lanes-panel-store`, `dock-open-store`, the desktop store's `open` flag and the `sideDocks` path of `DockviewLayout`; `dock-state` opens and closes by `ToolId`; every workbench tab can float and pop out; verified by typecheck, the client suite and an isolated instance (Alt+F, Factory lanes)
- [x] 4.2 Persist per composed view its location and open tools in `view-workspaces` (older workspaces' docks map onto tools); restore on entry, drop tools the view does not accept, apply `defaultTools` once; verified by `views-workspace-plan`, `view-workspaces` and `use-view-workspaces` tests and an isolated instance (tools per view, factory lanes default, reload). Layout geometry stays in the global Dockview layout (design 5)
- [x] 4.4 Give composed views `tools` / `defaultTools` / `threadTools` and drop `docks` / `defaultDocks` / `reviewTabs` / `threadReviewTabs` (`lib/views/registry.ts`, `workspace-plan.ts`, `dock-state.ts`); verified by the views registry and workspace-plan tests
- [x] 4.3 Add `fitness:workbench-tools` (`scripts/fitness/check-workbench-tools.ts`, in `bun run lint`): no `tool:` panel id outside `components/workbench/`, no import of the removed stores or `tool-rail`; verified by its `--self-test` (deliberate violations) and `bun run lint` passing on the tree

## 5. Multi-instance Browser and Terminal

- [x] 5.1 The Browser is the thread's one browser (decided with the user: a singleton, not multi-instance): a `tool:browser` workbench tab kept in step with `browser-panel-store`'s `open` by `useBrowserTabSync`; the browser's own dock is removed from `DockviewLayout`; verified by `use-browser-tab-sync.test.ts`, the controller test (a second open focuses it) and an isolated instance
- [x] 5.2 Add Terminal to the launcher (a new PTY session placed as a workbench tab, `placement: 'right'`) while keeping the bottom area and `Ctrl+\``, which leaves the workbench's terminals alone; verified by a real-Dockview test (the terminal joins the workbench group and survives Ctrl+`) and an isolated instance (a live shell in the workbench tab)

## 6. Shared tab skeleton and cleanup

- [x] 6.1 Drop the own headers of `CommentsPane` (a `TabToolbar` keeps its count) and `ActivityPane` (the tab is its title and close); move `ChangesToolbar` and `WorktreeSettings` onto `TabToolbar` / `TabToolbarRefresh`; `ThreadBranchBar` is one line above the search row in Changes (its `inline` mode and `ChangesFilesPanel.headerExtra` are gone); the Stash search row stays when there is no stash; `PRChecksSection` sits below Actions' search row; verified by the `StashTab`, `ThreadBranchBar` and `WorktreeSettings` tests and the client suite
- [x] 6.2 Wrap the Actions tool in `GitHubProjectGate` (`ActionsPanel`) and make `WorktreesPanel` load only once its tab is visible (`WorktreeSettings` `visible`, once per project); verified by the `WorktreeSettings` test (nothing requested while hidden) and the gate's own tests
- [x] 6.3 Remove the desktop fallback to the legacy `ReviewPane` in `App.tsx` (done in phase 2 with the right-pane wiring; mobile keeps `ReviewPane`); verified by `grep` (no `ReviewPane` in `App.tsx`) and the `mobile-review` / `ReviewPane` tests in the client suite
- [x] 6.4 Update CLAUDE.md (Views, and a Workbench entry in place of `ToolRail`), `openwiki/architecture/overview.md` (client layout) and `openwiki/integrations/agent-desktop.md` (the Desktop tab); verified by `openspec validate unified-tool-workbench --strict` and no doc describing the tool rail as current

## 7. Integration

- [ ] 7.1 Run `bun run lint`, `bun run typecheck` and the client unit and e2e suites; then check the workbench in an isolated instance (`bun run dev:instance`) across threads, grid, kanban and factory views (launcher, toggle, reload, shortcuts) and verify no regression
