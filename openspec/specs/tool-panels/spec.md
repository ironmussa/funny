# tool-panels Specification

## Purpose

Lets the user open the tools that act on a thread (review, files, comments, activity, tests, terminal, browser) in panels beside the thread, and lets developers add a new tool panel in one place.

## Requirements

### Requirement: The thread panel has its own header

The thread panel SHALL show a header with the breadcrumb, the thread title, the thread menu, the startup commands and the preview action. That header SHALL span only the thread panel and SHALL NOT contain the icons that open tool panels.

#### Scenario: Header width

- **WHEN** the right tool panel is open
- **THEN** the thread header ends where the thread panel ends, and the tool panel starts at the top of the window below the window chrome

### Requirement: Panels act on the grid's selected thread

While the grid view is open, the workbench's tools SHALL act on the thread selected in the grid, and the launcher SHALL list no thread or project tool when no grid thread is selected and no project is selected.

#### Scenario: Grid selection

- **WHEN** the grid view is open with a thread selected and the user opens Changes
- **THEN** the Changes tab shows that thread's changes

#### Scenario: Grid with nothing selected

- **WHEN** the grid view is open with no thread and no project selected and the user opens the launcher
- **THEN** no Git, GitHub or thread tool is listed
