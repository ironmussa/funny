# Spec Delta

## MODIFIED Requirements

### Requirement: Panels act on the grid's selected thread

While the grid view is open, the workbench's tools SHALL act on the thread selected in the grid, and the launcher SHALL list no thread or project tool when no grid thread is selected and no project is selected.

#### Scenario: Grid selection

- **WHEN** the grid view is open with a thread selected and the user opens Changes
- **THEN** the Changes tab shows that thread's changes

#### Scenario: Grid with nothing selected

- **WHEN** the grid view is open with no thread and no project selected and the user opens the launcher
- **THEN** no Git, GitHub or thread tool is listed

## REMOVED Requirements

### Requirement: Tool panels are declared in one registry

**Reason**: Replaced by the tool catalog of `tool-workbench` ("Every tool is an ordinary workbench tab"), where every tool, including terminal and browser, is a workbench tab instead of a panel with its own visibility.
**Migration**: Declare a tool once in the tool catalog; the launcher, shortcuts and `?panel=` read it.

### Requirement: A tool rail opens and closes panels

**Reason**: The tool rail is removed (`tool-workbench`: "No tool rail; one workbench toggle"). Tools open from the launcher, shortcuts, the URL and menus; one toggle shows and hides the workbench.
**Migration**: Use the `+` launcher or the Alt+key shortcut; `tool-rail-<id>` test ids are replaced by the launcher's and the `workbench-toggle` test ids.

### Requirement: Unavailable panels are disabled

**Reason**: Without a rail there are no fixed icons to keep disabled; the launcher lists only the tools available in the current context (`tool-workbench`: "A launcher opens tools").
**Migration**: None for users; tests asserting disabled rail icons assert the launcher's filtered list instead.

### Requirement: One open panel per location, shared by every entry point

**Reason**: Several tools are open at once as tabs; opening one never closes another (`tool-workbench`: "Every tool is an ordinary workbench tab", "Every entry point opens tools the same way").
**Migration**: Entry points call the single open-tool action; nothing reads a single open right panel.

### Requirement: Open panels survive a reload

**Reason**: Replaced by per-view persistence of the open tool tabs (`tool-workbench`: "Each composed view remembers its tools").
**Migration**: Saved layouts are discarded once; afterwards the open tabs, order and active tab are restored per view.
