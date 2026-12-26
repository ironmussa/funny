# tool-workbench Specification

## Purpose

Defines the right-side workbench of a composed view: one area of ordinary tabs, each holding one tool, opened from a searchable launcher and the existing entry points, so every tool behaves the same and any combination of tools can stay open together.

## Requirements

### Requirement: Every tool is an ordinary workbench tab

The right side of a composed view SHALL be one workbench area whose tabs each hold one tool. The tools are: Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Factory lanes and Terminal. Every tool tab MUST show its icon and title and offer the same actions: close from the tab, drag to reorder, drag to split beside another tab, float and pop out to a window. Opening, closing or focusing one tool MUST NOT close, rebuild or reset another open tool tab.

#### Scenario: Git and GitHub tools side by side

- **WHEN** the user has Changes open and opens Pull Requests
- **THEN** both tabs are open in the workbench, Changes keeps its scroll position, filters and search, and the user can split them side by side

#### Scenario: Close from the tab

- **WHEN** the user clicks the close button on the History tab
- **THEN** the History tab closes and every other open tool tab stays as it was

#### Scenario: Same actions on every tool

- **WHEN** the user opens the tab context of any tool (Changes, Comments, Files, Browser, …)
- **THEN** it offers close, float and pop out like every other tool

### Requirement: Git and GitHub tools are individual

Changes, History, Stash, Worktrees, Pull Requests, Actions and Issues SHALL each be a separate tool that is opened, closed and remembered on its own. There MUST be no Local or GitHub container tab and no sub-tab bar inside a tool tab.

#### Scenario: Opening one Git tool

- **WHEN** the user opens Stash from the launcher
- **THEN** only a Stash tab opens; Changes, History and Worktrees are not opened with it

### Requirement: A launcher opens tools

The workbench's tab bar SHALL have a `+` button that opens a **New tab** holding the launcher: a search box with focus and the list of tools available in the current context, grouped as Git (Changes, History, Stash, Worktrees), GitHub (Pull Requests, Actions, Issues), Workspace (Files, Browser, Desktop, Terminal, Tests), Thread (Comments, Activity) and Factory (Factory lanes). Typing MUST filter the list by tool name and keywords; the keyboard (arrows, Enter, Escape) MUST work without the mouse. Choosing a tool MUST replace the New tab with that tool, or, when the tool is a singleton already open, focus its tab and close the New tab. Escape or closing the New tab MUST leave the other tabs unchanged. A tool not available in the current context or not accepted by the active view (for example Git tools on a scratch thread, Factory lanes outside the factory view) MUST NOT be listed. Choosing Tests opens the test runner in the center instead of a tab.

#### Scenario: Open a tool by search

- **WHEN** the user clicks `+`, types "act" and presses Enter
- **THEN** the New tab becomes an Actions tab

#### Scenario: Singleton already open

- **WHEN** Changes is open and the user chooses Changes in a New tab
- **THEN** the existing Changes tab gets focus and the New tab closes

#### Scenario: Context filters the list

- **WHEN** the open thread is a scratch thread and the user opens the launcher
- **THEN** no Git or GitHub tool is listed

#### Scenario: Empty workbench

- **WHEN** the workbench is shown and the user closes its last tab
- **THEN** the workbench shows the launcher instead of an empty area

### Requirement: Singleton and multi-instance tools

Every tool SHALL be a singleton, except Terminal. Opening a singleton that is already open MUST focus its tab, from every entry point. The Browser MUST be the open thread's one browser, the session its agent shares, so it is a singleton too. Opening Terminal MUST open a new tab each time, and each instance MUST keep its own session.

#### Scenario: The browser is the thread's one

- **WHEN** a Browser tab is open and the user opens Browser again
- **THEN** the existing Browser tab gets focus, still showing the thread's session, and no second tab opens

#### Scenario: Second terminal

- **WHEN** a terminal tab is open and the user opens Terminal again
- **THEN** a second terminal tab opens with a new session and the first keeps its own

#### Scenario: Shortcut to an open singleton

- **WHEN** Pull Requests is open behind another tab and the user presses its shortcut
- **THEN** the Pull Requests tab gets focus and no new tab opens

### Requirement: No tool rail; one workbench toggle

The window SHALL NOT show a tool rail. A single toggle in the window's top-right corner, and a keyboard shortcut, SHALL show and hide the right workbench of a composed view. Hiding the workbench MUST keep its open tabs, and showing it again MUST restore them. A single view MUST NOT show the toggle or the workbench, and neither MUST the inbox, with or without a run open beside it, nor another board view (kanban, factory) while no thread is open from it. The factory's board SHALL open Factory lanes in a popup from its header. The hidden tabs MUST come back with the next view that shows the workbench.

#### Scenario: Hide and show

- **WHEN** Changes and Files are open and the user hides the workbench and shows it again
- **THEN** Changes and Files are open again, with the same active tab

#### Scenario: A board with no thread

- **WHEN** the user opens the inbox, the kanban board or the factory with no thread open
- **THEN** no workbench, no toggle and no tool shortcut is active, and opening a thread from the kanban board or the factory shows them again

#### Scenario: Show an empty workbench

- **WHEN** no tool is open and the user shows the workbench
- **THEN** it opens with the launcher

### Requirement: Every entry point opens tools the same way

The Alt+key shortcuts, `?panel=<tool>`, the thread's ⋮ menu, notifications and any other place that opens a tool SHALL open it exactly as the launcher does: showing the workbench when hidden, and following the singleton rule. Each existing `?panel=` value MUST keep working: `review` opens Changes and `github` opens Pull Requests.

#### Scenario: URL opens a tool

- **WHEN** the user loads a thread URL with `?panel=files`
- **THEN** the workbench is shown with the Files tab focused

#### Scenario: Legacy URL value

- **WHEN** the user loads a URL with `?panel=review`
- **THEN** the Changes tab opens

#### Scenario: Menu opens a thread tool

- **WHEN** the user chooses Comments in the thread's ⋮ menu while the workbench is hidden
- **THEN** the workbench is shown with the Comments tab focused

### Requirement: Terminal in the bottom area and as a tab

The Terminal SHALL keep its bottom area, toggled with `Ctrl+\`` by default, and SHALL also be available in the launcher, where choosing it opens a new terminal as a workbench tab. A terminal tab MUST be movable between the bottom area and the workbench by dragging, without restarting its session.

#### Scenario: Terminal from the launcher

- **WHEN** the user chooses Terminal in the launcher
- **THEN** a new terminal tab opens in the workbench, and the bottom terminal area is unchanged

#### Scenario: Move without restart

- **WHEN** the user drags a terminal tab from the workbench to the bottom area
- **THEN** the same session continues there with its output intact

### Requirement: Each composed view remembers its tools

Each composed view SHALL remember which tool tabs were open, their order and layout, the active tab and whether the workbench was shown, and restore them when the view is entered again and after a reload. A view MUST only open the tools it accepts; a remembered tool the view does not accept MUST be dropped. A view's default tools, if it has any, MUST open the first time the view is entered, and closing one MUST be remembered. Saved layouts from before this change MUST be discarded once, giving the default layout.

#### Scenario: Restore after reload

- **WHEN** the user has Changes, Pull Requests and a Browser open in the threads view and reloads
- **THEN** the same tabs reopen in the same order with the same active tab

#### Scenario: Default tool closed stays closed

- **WHEN** the user closes a view's default tool and enters the view again
- **THEN** it does not reopen

#### Scenario: Tool not accepted by the view

- **WHEN** a remembered workspace lists Worktrees and the view (a board view) does not accept it
- **THEN** Worktrees is not opened and not offered in that view's launcher

### Requirement: Tools share one tab skeleton

Every list-style tool (Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues) SHALL show the same structure: a toolbar row of the same height at the top, then a search row that stays visible when the list is empty, then its content. A tool MUST load its data only while its tab is visible. Pull Requests, Actions and Issues MUST show the same notice when the project has no GitHub remote or the user has no GitHub access.

#### Scenario: Worktrees loads lazily

- **WHEN** the Worktrees tab is open but another tab is active
- **THEN** no worktree data is requested until the Worktrees tab becomes visible

#### Scenario: Empty stash keeps search

- **WHEN** the project has no stashes
- **THEN** the Stash tab still shows its toolbar and search row above the empty state

#### Scenario: Actions without GitHub

- **WHEN** the project has no GitHub remote and the user opens Actions
- **THEN** Actions shows the same GitHub notice as Pull Requests and Issues
