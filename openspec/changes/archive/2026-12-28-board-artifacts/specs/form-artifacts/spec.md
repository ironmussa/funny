# Spec Delta

## MODIFIED Requirements

### Requirement: Artifacts are typed and belong to their creator

The server SHALL store artifacts with a type, a title and type-specific content validated against that type's schema. The types SHALL be `form` and `board`. An artifact SHALL be visible and changeable only by the user who created it, except where the `board-artifacts` capability grants a board's readers; any other user SHALL get "not found". An artifact MAY name a project the creator can view, and SHALL survive that project's deletion without it. An artifact made by a thread's agent SHALL name that thread, and SHALL survive that thread's deletion.

#### Scenario: Another user asks for an artifact

- **WHEN** a user requests a form created by someone else, by its id
- **THEN** the server answers 404 and reveals nothing about it

#### Scenario: Project the creator cannot view

- **WHEN** a user creates an artifact naming a project they have no role in
- **THEN** the server answers 404 and creates nothing

#### Scenario: Thread deleted

- **WHEN** the thread whose agent made a form is deleted
- **THEN** the form, its links and its answers remain for its owner
