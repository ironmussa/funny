# Spec Delta

## MODIFIED Requirements

### Requirement: An app toolbar holds the views and the user

The window SHALL have an app toolbar, one row across its top, over the active view, in every view except the login, invitation and setup screens. Nothing SHALL hide it. Each button SHALL show its name in a tooltip. It SHALL hold:

- **Left:** the organization (when the user has any), new thread and add project; the views: threads, kanban, factory, the automation inbox, with a dot while it has pending items, and workflows, with a dot while a workflow run waits for the user; then the project filter, the activity panel with a dot while something runs or failed (a failure wins), and a **More** menu with the other views (analytics, artifacts, code tours). The counts behind a dot SHALL be in its button's tooltip. New thread starts a thread the way the shown view does (a new grid column, the board's backlog) and from any other view opens the grid to start it.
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

#### Scenario: Workflows without a single project picked

- **WHEN** no project or several projects are picked and the user clicks workflows
- **THEN** the workflows view opens and asks which project to show, offering the picked ones first, and choosing one does not change the project filter
