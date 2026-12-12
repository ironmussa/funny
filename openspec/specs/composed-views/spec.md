# composed-views Specification

## Purpose

Defines the window's frame (a global sidebar with the project, the views and the user), which views are single pages and which are workspaces of docks, which tool docks each workspace accepts and where they go, how a thread opens from a board, and what the tool rail shows in each kind of view.

## Requirements

### Requirement: Every view is single or composed

Each view SHALL be exactly one of two kinds. A **single view** fills the window beside the global sidebar with its own content and shows no tool dock. A **composed view** shows a navigator on the left, a main dock in the center and the tool docks it accepts around them. The single views SHALL be: settings, preferences, project settings, workflows, analytics, the all-threads list, an external Claude session, and the add-project, clone, login, invitation and setup screens. The composed views SHALL be: threads, grid, inbox, kanban and factory.

#### Scenario: Analytics is a single view

- **WHEN** the user opens analytics while the review dock and the terminal are open
- **THEN** analytics fills the window and no dock is shown

#### Scenario: Settings is a single view

- **WHEN** the user opens settings from a thread
- **THEN** settings fills the space next to the global sidebar, and no tool dock and no rail is shown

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

Opening an item of a board view (an inbox entry, a kanban card, a factory run) SHALL open its thread in the center and move the board view to the left column, through the URL, so back returns to the board view filling the window and a reload shows the same. The three board views SHALL accept the same tool docks and the same review sub-tabs.

#### Scenario: Open a run

- **WHEN** the user clicks a run's thread in the factory queue
- **THEN** the thread opens in the center with the queue on its left, and the browser's back button shows the queue filling the window again

#### Scenario: Open an inbox entry

- **WHEN** the user opens a thread from the inbox and reloads
- **THEN** the inbox is on the left and the thread in the center

#### Scenario: Same tools on every board view

- **WHEN** the user opens a thread from the inbox, from the kanban board and from the factory queue
- **THEN** the rail offers the same tool docks in the three

### Requirement: One catalog of tool docks

Every tool dock SHALL be declared once in a catalog with its id, icon, title, location (`right`, `bottom` or `center`), shortcut and availability for the open thread. The catalog SHALL contain review, files, comments, activity, terminal, browser and tests. Each composed view SHALL declare the docks it accepts; a dock not declared by the active view SHALL NOT open from the rail, its shortcut or the URL.

| View                   | Accepted docks                                              |
| ---------------------- | ----------------------------------------------------------- |
| threads                | review, files, comments, activity, terminal, browser, tests |
| grid                   | review, files, comments, activity, terminal, browser, tests |
| inbox, kanban, factory | review, files, comments, activity, terminal, browser        |

#### Scenario: A dock the view does not accept

- **WHEN** the factory view is open and the user presses the tests shortcut or loads `?panel=tests`
- **THEN** the tests dock does not open

#### Scenario: Adding a dock

- **WHEN** a developer adds a dock to the catalog and to a view's accepted list
- **THEN** the rail, the shortcut and the URL offer it in that view with no other change

### Requirement: Git is one dock with sub-tabs per view

All git tools SHALL stay in the review dock, as its sub-tabs: Changes, History, Stash, Worktrees, PRs, Actions and Issues. No view SHALL accept a git sub-tab as a dock of its own. Each view that accepts review SHALL declare which sub-tabs it shows:

| View                   | Review sub-tabs                                          |
| ---------------------- | -------------------------------------------------------- |
| threads, grid          | Changes, History, Stash, Worktrees, PRs, Actions, Issues |
| inbox, kanban, factory | Changes, History, PRs, Actions, Issues                   |

A sub-tab the active view does not show SHALL NOT open from the URL (`?tab=`); the review dock SHALL show the view's first sub-tab instead.

#### Scenario: No stash in the factory

- **WHEN** the user opens the review dock in the factory view
- **THEN** it shows Changes, History, PRs, Actions and Issues, and no Stash or Worktrees tab

#### Scenario: A link to a hidden sub-tab

- **WHEN** the factory view is open and the URL carries `?panel=review&tab=stash`
- **THEN** the review dock opens on Changes

### Requirement: A global sidebar holds the project, the views and the user

The window SHALL have a global sidebar at its left edge, before the active view's navigator, in every view except the login, invitation and setup screens. It SHALL hold, from top to bottom:

- **Header:** the project selector (with the organization, and an "all projects" choice). Its menu SHALL also give the selected project's settings and adding a project.
- **Content:** the composed views (threads, grid, kanban, factory, inbox, with the inbox's unread count) and the single views opened from it (analytics, workflows).
- **Footer:** the preferences, and the user's avatar with its menu (profile, keyboard shortcuts, logout).

The project chosen there SHALL be one for the whole window: every view shows that project (or all projects), and scratch threads stay listed in the threads view whatever the project. The thread list, the right rail and no other place SHALL carry the project selector, the user menu or the preferences button.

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

The column between the global sidebar and the main dock SHALL be the active view's navigator, and only the views that declare one SHALL show it (threads and grid: the thread list; a board view: the board, once a thread is open from it). The navigator SHALL NOT be opened or closed from the right rail or from the view switcher, and switching views SHALL NOT toggle it; its width SHALL be kept per view.

#### Scenario: Board view with no thread

- **WHEN** the factory view is open with no thread
- **THEN** there is no navigator column: the queue fills the space next to the global sidebar

#### Scenario: Switching to threads does not toggle the list

- **WHEN** the user switches from the factory to the threads view
- **THEN** the thread list shows at the width it had in the threads view, without any open or close step

### Requirement: The rail follows the active view

The rail at the right edge SHALL hold only tool docks: the docks the active view accepts and the catalog places on the rail (comments and activity open from the thread's ⋮ menu). The view switcher SHALL NOT be on the rail. A dock the view accepts but the open thread or project cannot use (for example review on a scratch thread) SHALL keep its icon, disabled. A single view SHALL show no rail; the global sidebar is its way back.

#### Scenario: Rail in the factory view

- **WHEN** the factory view is open
- **THEN** the rail shows the icons of the factory's accepted docks that the catalog places on the rail (review, files, terminal, browser), no tests icon and no view icons

#### Scenario: Scratch thread keeps disabled icons

- **WHEN** a scratch thread is open in the threads view
- **THEN** the review and files icons are shown disabled, not hidden

#### Scenario: Back from a single view

- **WHEN** the user opens analytics from the threads view and then clicks threads in the global sidebar
- **THEN** the threads view returns with the same thread and the docks it had open

### Requirement: Each composed view remembers its own state

Each composed view SHALL keep its own state: where it was (the open thread and its URL, for a board view the item opened beside it), its open docks and its review sub-tab. Leaving a view SHALL save that state and close every open dock that the next view does not accept. Entering a view from the view switcher SHALL restore the state it was left in: the same location and the same open docks, the docks it does not have open closed. The first time a view is entered it SHALL keep the open docks it accepts and close the rest. A link or URL that names a location or a dock (`?panel=`, `?tab=`, a thread path) SHALL win over the saved state. The saved state SHALL survive a reload. A single view has no dock and saves nothing; leaving it (its close button, or a view in the global sidebar) enters that composed view with its saved state.

#### Scenario: Leave the factory and come back

- **WHEN** the user has a run's thread open beside the queue with the review dock on Actions and the terminal open, switches to the threads view, and then back to the factory
- **THEN** the factory shows the same run's thread beside the queue, the review dock on Actions and the terminal open

#### Scenario: A dock the next view does not accept

- **WHEN** the tests dock is open in the threads view and the user switches to the factory view
- **THEN** the tests dock is closed in the factory view, and open again when the user returns to the threads view

#### Scenario: Each view keeps its own docks

- **WHEN** the review dock is open in the factory view, the user switches to the threads view, where review was closed when they left it
- **THEN** the threads view shows review closed, and the factory shows it open again on return

#### Scenario: First visit to a view

- **WHEN** the user enters the kanban view for the first time with the review dock and the tests dock open
- **THEN** review stays open and tests closes

#### Scenario: A link wins over the saved state

- **WHEN** the factory was left with the review dock open and the user follows a link to a factory thread with `?panel=files`
- **THEN** that thread opens beside the queue with the files dock

#### Scenario: Analytics and back

- **WHEN** the review dock and the terminal are open in the threads view and the user opens analytics and then closes it
- **THEN** analytics shows no dock, and the threads view returns with review and the terminal open

#### Scenario: Reload

- **WHEN** the user left the factory with a thread and the review dock open, reloads the app in the threads view and switches to the factory
- **THEN** the factory shows that thread and the review dock
