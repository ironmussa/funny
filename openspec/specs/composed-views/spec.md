# composed-views Specification

## Purpose

Defines the window's frame (a global sidebar with the project, the views and the user), which views are single pages and which are workspaces of docks, which tool docks each workspace accepts and where they go, how a thread opens from a board, and what the tool rail shows in each kind of view.

## Requirements

### Requirement: Every view is single or composed

Each view SHALL be exactly one of two kinds. A **single view** fills the window beside the global sidebar with its own content and shows no tool and no workbench. A **composed view** shows a navigator on the left, a main dock in the center and a workbench of the tools it accepts. The single views SHALL be: workflows, analytics, the all-threads list, an external Claude session, and the add-project, clone, login, invitation and setup screens. The composed views SHALL be: threads, grid, inbox, kanban and factory. Settings and Preferences SHALL NOT be views: they open in a dialog over the current view, which does not change.

#### Scenario: Analytics is a single view

- **WHEN** the user opens analytics while Changes and the terminal are open
- **THEN** analytics fills the window and no tool is shown

#### Scenario: Settings is a single view

- **WHEN** the user opens settings from a thread
- **THEN** settings fills the space next to the global sidebar, and no tool, no workbench and no workbench toggle is shown

### Requirement: The composed views and their layout

Each composed view SHALL have this navigator and main dock:

| View    | Navigator (left)              | Main dock (center)                      |
| ------- | ----------------------------- | --------------------------------------- |
| threads | thread list                   | the open thread                         |
| grid    | thread list                   | the thread columns                      |
| inbox   | inbox (once a thread is open) | the inbox, or the thread opened from it |
| kanban  | board (once a thread is open) | the board, or the thread opened from it |
| factory | queue (once a thread is open) | the queue, or the thread opened from it |

The inbox, kanban and factory are **board views**: while no thread is open from them, their own content fills the navigator and the center.

#### Scenario: Board view with no thread

- **WHEN** the user opens the factory view with no thread
- **THEN** the queue fills the navigator and the center, and the docks the view accepts stay around it

### Requirement: Board views open threads the same way

Opening an item of a board view (an inbox entry, a kanban card, a factory run) SHALL open its thread in the center and move the board view to the left column, through the URL, so back returns to the board view filling the window and a reload shows the same. The three board views SHALL accept the same tools, except Factory lanes, which only the factory accepts.

#### Scenario: Open a run

- **WHEN** the user clicks a run's thread in the factory queue
- **THEN** the thread opens in the center with the queue on its left, and the browser's back button shows the queue filling the window again

#### Scenario: Open an inbox entry

- **WHEN** the user opens a thread from the inbox and reloads
- **THEN** the inbox is on the left and the thread in the center

#### Scenario: Same tools on every board view

- **WHEN** the user opens a thread from the inbox, from the kanban board and from the factory queue and opens the launcher in each
- **THEN** the launcher lists the same tools in the three, plus Factory lanes in the factory

### Requirement: One catalog of tool docks

Every tool SHALL be declared once in a catalog with its id, icon, title, group, keywords, shortcut, whether it is a singleton, its default area and its availability for the open thread. The test runner SHALL stay a center view outside the workbench, listed in the launcher and opened by its shortcut and `?panel=tests`. Each composed view SHALL declare the tools it accepts; a tool not declared by the active view SHALL NOT open from the launcher, its shortcut or the URL.

| View          | Accepted tools                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| threads, grid | Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Terminal, Tests |
| inbox, kanban | Changes, History, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Terminal                          |
| factory       | the inbox and kanban tools, and Factory lanes (open the first time the view is entered)                                          |

#### Scenario: A dock the view does not accept

- **WHEN** the factory view is open and the user presses the Stash shortcut or loads `?panel=stash`
- **THEN** Stash does not open, and the launcher does not list it

#### Scenario: Adding a dock

- **WHEN** a developer adds a tool to the catalog and to a view's accepted list
- **THEN** the launcher, the shortcut and the URL offer it in that view with no other change

### Requirement: A global sidebar holds the project, the views and the user

The window SHALL have a global sidebar at its left edge, before the active view's navigator, in every view except the login, invitation and setup screens. It SHALL hold, from top to bottom:

- **Header:** the project selector (with the organization, and an "all projects" choice). Its menu SHALL also give the selected project's settings and adding a project.
- **Content:** the composed views (threads, grid, kanban, factory, inbox, with the inbox's unread count) and the single views opened from it (analytics, workflows).
- **Footer:** the preferences, and the user's avatar with its menu (profile, keyboard shortcuts, logout).

The project chosen there SHALL be one for the whole window: every view shows that project (or all projects), and scratch threads stay listed in the threads view whatever the project. The thread list, the workbench and no other place SHALL carry the project selector, the user menu or the preferences button.

#### Scenario: Switch view from the global sidebar

- **WHEN** the threads view is open and the user clicks factory in the global sidebar
- **THEN** the factory view opens with its saved state, and the global sidebar marks factory as active

#### Scenario: Project from the global sidebar

- **WHEN** the user picks a project in the global sidebar and then switches to the kanban view
- **THEN** the kanban board shows that project's threads

#### Scenario: Project settings

- **WHEN** the user opens the project selector's menu and chooses the project's settings
- **THEN** the project settings single view opens for the selected project

#### Scenario: User menu

- **WHEN** the user clicks their avatar in the global sidebar's footer
- **THEN** a menu offers profile, keyboard shortcuts and logout, and the thread list shows no user menu

### Requirement: The global sidebar collapses to icons

The global sidebar SHALL never hide completely: it SHALL collapse to a column of icons (the project's avatar, the views, preferences and the user) and expand back, from its own button and with Ctrl+B (Cmd+B on macOS). A collapsed item SHALL show its name in a tooltip. The collapsed or expanded state SHALL survive a reload.

#### Scenario: Ctrl+B

- **WHEN** the global sidebar is expanded and the user presses Ctrl+B
- **THEN** it collapses to icons, the views stay clickable, and Ctrl+B expands it again

#### Scenario: Reload keeps it collapsed

- **WHEN** the user collapses the global sidebar and reloads
- **THEN** it is still collapsed

### Requirement: A view's navigator belongs to the view

The column between the global sidebar and the main dock SHALL be the active view's navigator, and only the views that declare one SHALL show it (threads and grid: the thread list; the inbox: the board, once a thread is open from it). A thread opened from the kanban board or the factory queue SHALL show in a popup over the board, which keeps its size and filters; the popup SHALL cover the board only, leaving the workbench and the terminal usable, and SHALL close with its close button, a click on the board behind it, or Escape outside a text field. The navigator SHALL NOT be opened or closed from the workbench or from the view switcher, and switching views SHALL NOT toggle it; its width SHALL be kept per view.

#### Scenario: Board view with no thread

- **WHEN** the factory view is open with no thread
- **THEN** there is no navigator column: the queue fills the space next to the global sidebar

#### Scenario: Opening a card

- **WHEN** the user clicks a card of the kanban board
- **THEN** the thread opens in a popup over the board, the board does not narrow, and closing the popup leaves the board with the filters it had

#### Scenario: Switching to threads does not toggle the list

- **WHEN** the user switches from the factory to the threads view
- **THEN** the thread list shows at the width it had in the threads view, without any open or close step

### Requirement: Each composed view remembers its own state

Each composed view SHALL keep its own state: where it was (the open thread and its URL, for a board view the item opened from it) and its workbench (the open tools, their layout, the active tool and whether the workbench is shown, as described in `tool-workbench`). Leaving a view SHALL save that state. Entering a view from the view switcher SHALL restore the state it was left in. A link or URL that names a location or a tool (`?panel=`, a thread path) SHALL win over the saved state. The saved state SHALL survive a reload. A single view has no workbench and saves nothing; leaving it (its close button, or a view in the global sidebar) enters that composed view with its saved state.

#### Scenario: Leave the factory and come back

- **WHEN** the user has a run's thread open over the queue with Actions and a terminal open, switches to the threads view, and then back to the factory
- **THEN** the factory shows the same run's thread over the queue, with Actions and the terminal open

#### Scenario: Each view keeps its own docks

- **WHEN** Changes is open in the factory view and the user switches to the threads view, where Changes was closed when they left it
- **THEN** the threads view shows no Changes tab, and the factory shows it again on return

#### Scenario: A dock the next view does not accept

- **WHEN** Stash is open in the threads view and the user switches to the factory view
- **THEN** the factory view shows no Stash tab, and Stash is open again when the user returns to the threads view

#### Scenario: First visit to a view

- **WHEN** the user enters the factory view for the first time
- **THEN** its workbench opens with its default tool (Factory lanes) and no tool the view does not accept

#### Scenario: A link wins over the saved state

- **WHEN** the factory was left with Changes open and the user follows a link to a factory thread with `?panel=files`
- **THEN** that thread opens over the queue with the Files tab focused

#### Scenario: Analytics and back

- **WHEN** Changes and the terminal are open in the threads view and the user opens analytics and then closes it
- **THEN** analytics shows no tool, and the threads view returns with Changes and the terminal open

#### Scenario: Reload

- **WHEN** the user left the factory with a thread and Changes open, reloads the app in the threads view and switches to the factory
- **THEN** the factory shows that thread and Changes
