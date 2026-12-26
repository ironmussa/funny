# composed-views Specification

## Purpose

Defines the window's frame (an app toolbar with the views and the user), which views are single pages and which are workspaces of docks, which tool docks each workspace accepts and where they go, how a thread opens from a board, and what the tool rail shows in each kind of view.

## Requirements

### Requirement: Every view is single or composed

Each view SHALL be exactly one of two kinds. A **single view** fills the window under the app toolbar with its own content and shows no tool and no workbench. A **composed view** shows a navigator on the left, a main dock in the center and a workbench of the tools it accepts. The single views SHALL be: workflows, analytics, the all-threads list, an external Claude session, and the add-project, clone, login, invitation and setup screens. The composed views SHALL be: threads, grid, inbox, kanban and factory. Settings and Preferences SHALL NOT be views: they open in a dialog over the current view, which does not change.

#### Scenario: Analytics is a single view

- **WHEN** the user opens analytics while Changes and the terminal are open
- **THEN** analytics fills the window and no tool is shown

#### Scenario: Settings is a single view

- **WHEN** the user opens settings from a thread
- **THEN** settings fills the space under the app toolbar, and no tool, no workbench and no workbench toggle is shown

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
- **THEN** the queue fills the navigator and the center, with no workbench, and its header has a button that opens the Factory lanes in a popup

### Requirement: Board views open threads the same way

Opening an item of a board view (an inbox entry, a kanban card, a factory run) SHALL open its thread in the center and move the board view to the left column, through the URL, so back returns to the board view filling the window and a reload shows the same. The kanban and the factory SHALL accept the same tools, except Factory lanes, which only the factory accepts. The inbox SHALL show no workbench: a run opened from it takes the rest of the window, and its ⋮ menu SHALL NOT offer the tools that would open there.

The inbox SHALL always show a run beside it: entered with no thread in the URL, it SHALL open the most recent run it lists that has a thread, in place of the `/inbox` history entry, and fill the window only when it lists none. A thread already open SHALL stay when a newer run arrives or the order changes, and SHALL have no close button.

The inbox SHALL list the runs pending review. Its header SHALL be like the thread list's: no title, count or filter, room for the button that hides it, and at the right the search, the sort (newest, oldest, automation; remembered on the device) and the list of automations. The line below the header SHALL hold the select-all checkbox and, while runs are selected, the bulk actions. The search SHALL be a popup of its header button, holding the text field and the filters (review status, run state, findings, automation); nothing of it SHALL show under the header. The inbox's own list SHALL show what it finds among the runs of every status in the project scope. Closing the popup SHALL keep the search, with its button highlighted while it narrows the list, and the popup SHALL offer to clear it. The automations SHALL open in a popup over the inbox like the thread search's, with their own search and project, each automation on one line; `/inbox/automations` SHALL open the inbox with that popup.

#### Scenario: Search for a run already reviewed

- **WHEN** the user opens the inbox's search and types the name of an automation whose runs were reviewed
- **THEN** the inbox's list shows them in place of the pending ones, and clearing the search shows the pending ones again

#### Scenario: Enter the inbox

- **WHEN** the user opens the inbox from the app toolbar and it lists several runs
- **THEN** the most recent one is open beside the list, and the browser's back button returns to the view the user came from

#### Scenario: Open a run

- **WHEN** the user clicks a run's thread in the factory queue
- **THEN** the thread opens in the center with the queue on its left, and the browser's back button shows the queue filling the window again

#### Scenario: Open an inbox entry

- **WHEN** the user opens a thread from the inbox and reloads
- **THEN** the inbox is on the left and the thread in the center, with no workbench and no button for it

#### Scenario: Same tools on the kanban and the factory

- **WHEN** the user opens a thread from the kanban board and from the factory queue and opens the launcher in each
- **THEN** the launcher lists the same tools in both, plus Factory lanes in the factory

### Requirement: One catalog of tool docks

Every tool SHALL be declared once in a catalog with its id, icon, title, group, keywords, shortcut, whether it is a singleton, its default area and its availability for the open thread. The test runner SHALL stay a center view outside the workbench, listed in the launcher and opened by its shortcut and `?panel=tests`. Each composed view SHALL declare the tools it accepts; a tool not declared by the active view SHALL NOT open from the launcher, its shortcut or the URL.

| View          | Accepted tools                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| threads, grid | Changes, History, Stash, Worktrees, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Terminal, Tests |
| inbox         | Terminal (no workbench)                                                                                                          |
| kanban        | Changes, History, Pull Requests, Actions, Issues, Files, Browser, Desktop, Comments, Activity, Terminal                          |
| factory       | the kanban tools, and Factory lanes (the board shows them in a popup)                                                            |

#### Scenario: A dock the view does not accept

- **WHEN** the factory view is open and the user presses the Stash shortcut or loads `?panel=stash`
- **THEN** Stash does not open, and the launcher does not list it

#### Scenario: Adding a dock

- **WHEN** a developer adds a tool to the catalog and to a view's accepted list
- **THEN** the launcher, the shortcut and the URL offer it in that view with no other change

### Requirement: An app toolbar holds the views and the user

The window SHALL have an app toolbar, one row across its top, over the active view, in every view except the login, invitation and setup screens. Nothing SHALL hide it. Each button SHALL show its name in a tooltip. It SHALL hold:

- **Left:** the organization (when the user has any), new thread and add project; the views: threads, kanban, factory, the automation inbox, with a dot while it has pending items, and, with exactly one project picked, workflows; then the project filter, the activity panel with a dot while something runs or failed (a failure wins), and a **More** menu with the other views (analytics, artifacts, code tours). The counts behind a dot SHALL be in its button's tooltip. New thread starts a thread the way the shown view does (a new grid column, the board's backlog) and from any other view opens the grid to start it.
- **Right:** the live figures, then the user's avatar with its menu (preferences, project settings, keyboard shortcuts, logout). The live figures are the threads waiting for the user (shown only while there are any), the threads at work, the pull requests in GitHub's merge queue (shown only where a repository uses one) and the GitHub Actions runs that have not ended (shown only with a GitHub repository). They SHALL cover the picked projects, or every project when none is picked, count a repository once however many projects check it out, and each SHALL open the list behind it.

The thread list's header SHALL hold the thread search, the sort and, while a grid is shown, the grid's size, each with its own button. A view's header SHALL NOT repeat the project filter. No other place SHALL carry the user menu or the preferences button.

#### Scenario: Switch view from the app toolbar

- **WHEN** the threads view is open and the user clicks factory in the app toolbar
- **THEN** the factory view opens with its saved state, and the app toolbar marks factory as active

#### Scenario: Project settings

- **WHEN** the user opens their menu, chooses Project settings and picks a project
- **THEN** that project's settings open in a dialog, and the project filter does not change

#### Scenario: Live figures follow the project filter

- **WHEN** the user picks one project in the project filter
- **THEN** the live figures count only that project's threads, queued pull requests and Actions runs

#### Scenario: User menu

- **WHEN** the user clicks their avatar in the app toolbar
- **THEN** a menu offers preferences, project settings, keyboard shortcuts and logout, and the thread list shows no user menu

### Requirement: Ctrl+B hides the left pane

Ctrl+B (Cmd+B on macOS) SHALL show and hide the active view's left pane, like the button at its top left corner, and the choice SHALL survive a reload. In a view with no left pane it SHALL change nothing. Inside a terminal the key belongs to the shell.

#### Scenario: Ctrl+B

- **WHEN** the thread list is shown and the user presses Ctrl+B
- **THEN** the thread list hides, the views stay in the app toolbar, and Ctrl+B shows the list again

### Requirement: A view's navigator belongs to the view

The column left of the main dock SHALL be the active view's navigator, and only the views that declare one SHALL show it (threads and grid: the thread list; the inbox: the board, once a thread is open from it). A thread opened from the kanban board or the factory queue SHALL show in a popup over the board, which keeps its size and filters; the popup SHALL cover the board only, leaving the workbench and the terminal usable, and SHALL close with its close button, a click on the board behind it, or Escape outside a text field. The navigator SHALL NOT be opened or closed from the workbench or from the view switcher, and switching views SHALL NOT toggle it; its width SHALL be kept per view.

#### Scenario: Board view with no thread

- **WHEN** the factory view is open with no thread
- **THEN** there is no navigator column: the queue fills the space under the app toolbar

#### Scenario: Opening a card

- **WHEN** the user clicks a card of the kanban board
- **THEN** the thread opens in a popup over the board, the board does not narrow, and closing the popup leaves the board with the filters it had

#### Scenario: Switching to threads does not toggle the list

- **WHEN** the user switches from the factory to the threads view
- **THEN** the thread list shows at the width it had in the threads view, without any open or close step

### Requirement: Each composed view remembers its own state

Each composed view SHALL keep its own state: where it was (the open thread and its URL, for a board view the item opened from it) and its workbench (the open tools, their layout, the active tool and whether the workbench is shown, as described in `tool-workbench`). Leaving a view SHALL save that state. Entering a view from the view switcher SHALL restore the state it was left in, except the project filter: it is one for every view, so a view SHALL come back with the projects picked now, and SHALL NOT come back to a thread of a project they leave out. A link or URL that names a location or a tool (`?panel=`, a thread path) SHALL win over the saved state. The saved state SHALL survive a reload. A single view has no workbench and saves nothing; leaving it (its close button, or a view in the app toolbar) enters that composed view with its saved state.

#### Scenario: Leave the factory and come back

- **WHEN** the user has a run's thread open over the queue with Actions and a terminal open, switches to the threads view, and then back to the factory
- **THEN** the factory shows the same run's thread over the queue, with Actions and the terminal open

#### Scenario: The project filter is the same in every view

- **WHEN** the user leaves the threads with one project picked, picks another in the inbox and goes back to the threads
- **THEN** the threads are filtered by the project picked in the inbox

#### Scenario: Each view keeps its own docks

- **WHEN** Changes is open in the factory view and the user switches to the threads view, where Changes was closed when they left it
- **THEN** the threads view shows no Changes tab, and the factory shows it again on return

#### Scenario: A dock the next view does not accept

- **WHEN** Stash is open in the threads view and the user switches to the factory view
- **THEN** the factory view shows no Stash tab, and Stash is open again when the user returns to the threads view

#### Scenario: First visit to a view

- **WHEN** the user enters the factory view for the first time
- **THEN** its board shows no workbench, and opening a thread from it shows no tool the view does not accept

#### Scenario: A link wins over the saved state

- **WHEN** the factory was left with Changes open and the user follows a link to a factory thread with `?panel=files`
- **THEN** that thread opens over the queue with the Files tab focused

#### Scenario: Analytics and back

- **WHEN** Changes and the terminal are open in the threads view and the user opens analytics and then closes it
- **THEN** analytics shows no tool, and the threads view returns with Changes and the terminal open

#### Scenario: Reload

- **WHEN** the user left the factory with a thread and Changes open, reloads the app in the threads view and switches to the factory
- **THEN** the factory shows that thread and Changes
