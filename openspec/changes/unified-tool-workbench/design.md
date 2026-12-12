# Design

## Context

Today (see proposal.md - Why) the right side is built from three mechanisms in `components/DockviewLayout.tsx` and `components/dockview/*`:

- `openPanels.right` in `ui-store` picks one of `review` / `github` / `comments` / `activity`; `syncRightPanels` (`use-layout-panel-ops.ts`) removes the panels of the previous choice and adds those of the new one. `review` and `github` add one Dockview panel per sub-tab with `RightTabHeader` (no close, no popout); `comments` / `activity` add a single panel.
- `sideDocks` (files, browser, desktop, lanes) are Dockview panels with native tabs, each opened through its own store (`files-panel-store`, `browser-panel-store`, `desktop-panel-store`, `lanes-panel-store`), reached through `stores/dock-state.ts`.
- `TOOL_DOCKS` / `TOOL_PANELS` (`lib/tool-panels/registry.ts`) feed the `ToolRail`, the Alt+key shortcuts and `?panel=`; `lib/views/registry.ts` lists per view `docks`, `defaultDocks` and `reviewTabs`; `stores/view-workspaces.ts` saves open docks and the review sub-tab per composed view.
- The terminal is a bottom group of the same Dockview, owned by `terminal-store` per project; the browser panel is per session.

The whole app already runs in one Dockview instance (openspec `tool-panels`, phase 3), so moving tabs between the right area and the bottom area is a Dockview capability, not new infrastructure.

## Goals / Non-Goals

**Goals:**

- One catalog and one `openTool` path for every tool and every entry point.
- Dockview owns which tool tabs are open; nothing else keeps a copy that can disagree.
- Each step lands as its own mergeable phase with the app working in between.

**Non-Goals:**

- Mobile layout (`ReviewPane` with Radix tabs stays for mobile only).
- Opening files, diffs or PRs as their own tabs (the tab id scheme leaves room for it).
- Changing what any tool shows beyond the shared skeleton.

## Decisions

### 1. The tool catalog replaces `TOOL_PANELS` / `TOOL_DOCKS`

`lib/tool-panels/registry.ts` exports `TOOLS: readonly ToolDef[]`, plain data as today:

```ts
type ToolId =
  | 'changes'
  | 'history'
  | 'stash'
  | 'worktrees'
  | 'prs'
  | 'actions'
  | 'issues'
  | 'files'
  | 'browser'
  | 'desktop'
  | 'comments'
  | 'activity'
  | 'lanes'
  | 'terminal'
  | 'tests';
interface ToolDef {
  id: ToolId;
  group: 'git' | 'github' | 'workspace' | 'thread' | 'factory';
  icon: LucideIcon;
  titleKey: string;
  titleFallback: string;
  keywords: string[];
  instances: 'singleton' | 'multi'; // multi: browser, terminal
  altKey?: string;
  urlParams: string[]; // 'changes', plus legacy 'review'; 'prs' plus 'github'
  defaultArea: 'right' | 'bottom' | 'center'; // terminal: bottom, tests: center
  isAvailable: (ctx: ToolContext) => boolean;
}
```

The test runner is a catalog entry with `defaultArea: 'center'`: the launcher lists it, and choosing it opens the existing center test view instead of a tab. Components are mapped in a separate client module (`components/workbench/tool-components.tsx`, lazy) so the catalog stays importable from tests and non-React code. Views list accepted tools as `tools: ToolId[]` and `defaultTools`; `reviewTabs` disappears (a board view simply does not accept `stash` / `worktrees`).

_Alternative:_ keep `review` / `github` as catalog entries with sub-tab metadata. Rejected: it keeps the group concept the user asked to drop.

### 2. Dockview is the single owner of open tabs; a controller is the only writer

Panel ids: `tool:<toolId>` for a singleton, `tool:<toolId>:<instanceId>` for browser / terminal, `tool:launcher:<n>` for New tabs. `components/workbench/workbench-controller.ts` wraps the Dockview API and exposes `openTool(toolId, opts?)`, `closeTool(panelId)`, `focusTool`, `openLauncher()`, `setShown(bool)`. A small Zustand store (`stores/workbench-store.ts`) holds only `shown` per view and a **read-only mirror** of the open panel ids updated from Dockview's `onDidAddPanel` / `onDidRemovePanel` / `onDidActivePanelChange`, so React readers (launcher's "already open" marks, shortcuts) subscribe without touching Dockview. Writes go only through the controller; the mirror is never written elsewhere (fitness check, decision 8).

Intents that arrive before Dockview mounts (a `?panel=` on first load) are queued in the controller and drained on `onReady`.

_Alternative:_ store-first (store lists open tabs, a reconciler adds/removes Dockview panels, as `syncRightPanels` does now). Rejected: that reconciler is exactly what destroys tabs today, and a user drag/close in Dockview would have to be written back, creating two sources of truth.

### 3. The launcher is a panel, not a popover

`+` is rendered with Dockview's `rightHeaderActionsComponent` on groups in the right area. It adds a `tool:launcher:<n>` panel (component `ToolLauncher`, shadcn `Command` for search and keyboard). Choosing a tool calls `openTool(toolId, { replace: launcherPanelId })`: for a new tab the controller adds the tool panel at the launcher's position and removes the launcher; for an open singleton it focuses it and removes the launcher. Dockview's watermark only shows when the whole layout is empty (the center is always there), so the controller itself puts a New tab in an empty workbench (see decision 4).

_Alternative:_ a popover/command palette. Rejected: the user asked for the Antigravity model, and a panel can be split and placed like any tab.

### 4. Workbench toggle replaces the rail

`components/tool-rail/*` is deleted. The toggle (`WorkbenchToggle`, `data-testid="workbench-toggle"`) sits **in the headers** (decided with the user): at the right of the thread's header (beside ⋮) and at the end of the board views' shared header (`ViewHeaderBar`: kanban, factory). With the workbench shown, its own tab bar also has `+` (New tab) and a hide button (`WorkbenchHeaderActions`). Bound to `Ctrl+Alt+B` / `Cmd+Option+B` (Ctrl+B stays the global sidebar). Hiding sets the right area's grid groups invisible rather than removing panels, so tabs and their React state survive. A single view suspends the workbench (hidden without changing `shown`) and leaving it brings the tabs back. Closing the last tool tab leaves a New tab; closing the last New tab hides the workbench.

_Alternatives:_ a floating corner button (it covers header actions) and a one-button strip (it keeps a rail-like column), both rejected.

### 5. Persistence through the view workspace

Composed views list `tools` / `defaultTools` / `threadTools` (`lib/views/registry.ts`; `viewAcceptsTool`, `toolNeedsThread`) instead of docks and review sub-tabs. `view-workspaces` stores, per composed view, its location and the **list of open tools** (`ViewWorkspace.tools`, catalog order); `planViewEntry` decides which tools to open and close on entry, drops tools the view does not accept and opens `defaultTools` once. A workspace saved by an older build (docks + review sub-tab) is mapped onto tools when read (`savedWorkspace`). The Dockview layout itself (positions, splits, sizes) is still saved globally under the layout key (`v10`), so within a session the tabs keep their geometry; `dock-state` opens and closes by `ToolId`, through the controller for workbench tools and through their stores for the terminal, the browser and the test runner (`side-dock-state`).

_Alternative:_ serialize the Dockview subtree per view (`api.toJSON()` filtered to `tool:*`). Rejected for now: restoring a partial grid per view fights the global layout restore, and the list of tools covers the spec. _Known limit:_ a tool reopened on entry goes to the end of its group, not its former position.

### 6. The terminal and the browser

- **Terminal** (the only multi-instance tool): a terminal opened from the launcher is the same `bottom:<tabId>` panel and PTY session as any terminal (`terminal-store`), created with `placement: 'right'` so its first placement is a tab of the right workbench instead of the bottom area. Dragging it between the bottom area and the workbench moves the Dockview panel; its React tree is portaled and its renderer stays mounted, so the session is not restarted. Ctrl+`shows and hides only the terminals outside the workbench's groups, and a group that holds a workbench tab keeps the workbench's header actions. *Alternative:* a`tool:terminal:<id>` panel rendering the same session — rejected: the bottom sync would render the session twice.
- **Browser** (a singleton, decided with the user): the open thread's browser is the session its agent drives with `funny_browser`, and `browser-panel-store` keeps one such session. Its `open` flag stays the state that attaches or detaches the thread's session; `useBrowserTabSync` keeps the `tool:browser` tab and that flag in step (closing the tab closes the panel; the agent, a thread row or a restored layout opening one opens the other). The browser's own dock in `DockviewLayout` is removed. _Alternative:_ one session per tab — rejected for now: the store holds one session, and the agent only sees the thread's.
- `files-panel-store`, `lanes-panel-store`, `dock-open-store` and the desktop store's `open` flag are removed; their open state is whether the panel exists in Dockview. `openPanels.right` stays only as the mobile review overlay's state. `stores/dock-state.ts` is the view workspaces' facade over the controller and `side-dock-state` (terminal, tests).

### 7. Shared tab skeleton

Every list tool renders `TabToolbar` → `TabSearchRow` → content. `ChangesToolbar` and `WorktreeSettings` move onto `TabToolbar` / `TabToolbarRefresh`; `StashTab` keeps its search row when empty; `ActionsTab` moves `PRChecksSection` below the search row and is wrapped in `GitHubProjectGate`; `WorktreesPanel` uses `useDockPanelVisible`. `ThreadBranchBar` keeps one position (above the search row) in Changes. `CommentsPane` and `ActivityPane` drop their own headers: the Dockview tab is the header, and their actions move into a `TabToolbar`.

### 8. Guardrails

Extend the client lint fitness checks: a raw `addPanel` / `removePanel` with a `tool:` id outside `components/workbench/` fails; imports of the removed per-dock stores and of `tool-rail` fail. A unit test walks `TOOLS` to check every tool has a component, a title key and a unique Alt key and URL param.

## Risks / Trade-offs

- [Every tool now mounts on its own and several may be open] → tools load only while visible (`useDockPanelVisible`), and Dockview's `renderer: 'always'` is kept only for terminal and browser, where remounting is costly; list tools use `onlyWhenVisible` and keep their state in the lifted context or query cache.
- [Users lose the one-click rail icons] → Alt+key shortcuts stay for every tool, the launcher opens with focus in the search box, and the most recent tools can be listed first in the launcher.
- [Old saved layouts and links] → layout key bump resets once; `?panel=review` / `?panel=github` stay as aliases.
- [Hiding by group visibility may misplace floating or popped-out tabs] → floating and popout panels are left as they are when the workbench is hidden; only the docked right area hides.
- [Lifted `ReviewPaneStateContext` was needed because tabs were destroyed] → keep it in this change; simplifying it is a follow-up.

## Migration Plan

Delivered in phases that merge separately, each leaving the app working:

1. Catalog + controller: `TOOLS`, `openTool`, panel id scheme; existing entry points (shortcuts, `?panel=`, ⋮ menu, rail) go through `openTool` with today's layout.
2. Split Git/GitHub into individual tool tabs with close/float/popout; remove `syncRightPanels` and `openPanels.right`.
3. Launcher (`+`, New tab, empty watermark), workbench toggle, remove `ToolRail`.
4. Fold side docks into the controller; remove per-dock stores; persistence through `view-workspaces`; layout key bump.
5. Multi-instance Browser and Terminal, Terminal in the launcher.
6. Shared tab skeleton; drop the desktop fallback to the legacy `ReviewPane`; docs (CLAUDE.md "ToolRail" / "Views" paragraphs, openwiki).

Rollback: each phase is a revert of its own commits; phases 1–2 do not change persisted data, and the layout key bump in phase 4 only discards layouts.

## Open Questions

- Order inside the launcher: fixed groups only, or a "recent" section on top. Can be decided while building the launcher without changing the spec.
