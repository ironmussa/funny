# Spec Delta

## Purpose

Lets a thread's agent draw boards — sequence diagrams, flows and notes in Whiteboard's document format — that live inside the thread, are drawn in funny with Whiteboard's renderer, and are seen by whoever can see the thread.

## ADDED Requirements

### Requirement: A board is an artifact whose content is a valid Whiteboard document

The server SHALL store a board as an artifact of type `board` whose content is a Whiteboard document. Every write SHALL validate the resulting document against the document schema and its reference rules, and SHALL refuse it, storing nothing, when it is invalid, with the validator's message. A board's document SHALL NOT exceed 512 KB as JSON, and a board SHALL NOT exceed 2,000 versions; a write past either limit SHALL be refused with a message that says which. A board SHALL have no public link.

#### Scenario: Invalid block

- **WHEN** a write inserts a sequence step whose `from` names an actor the sequence does not have
- **THEN** the write is refused with a message naming the unknown actor, and the board keeps its previous version

#### Scenario: Link requested for a board

- **WHEN** the owner asks to create a link for a board artifact
- **THEN** the request is refused and no link exists

### Requirement: Boards hold only blocks funny can draw without the code

A board SHALL accept only the block kinds `markdown`, `code`, `divider`, `section`, `callout`, `sequence` and `flow_diagram`. A write SHALL be refused, with a message that names the kind or the field, when it adds another block kind, a source anchor (a sequence step's `source`, a flow node's `attachments`, a `whiteboard:source/` link) or a link to another board. The instructions given to the agent SHALL list only the accepted kinds and fields.

#### Scenario: Code peek

- **WHEN** an edit inserts a `code_peek` block
- **THEN** the edit is refused with a message that `code_peek` blocks are not available on funny boards, and the board is unchanged

#### Scenario: Step with a source anchor

- **WHEN** an edit inserts a sequence step with a `source` instead of an `explanation`
- **THEN** the edit is refused with a message naming the `source` field

### Requirement: Every edit of a board is a new version

A board SHALL start at version 1 with the document it was created with. Each accepted edit SHALL produce the next version number together with a summary of the edit (its kind, the element it targeted and the block that element belongs to). Edits to one board SHALL be applied one at a time: an edit computed against a version that is no longer current SHALL be applied to the current version or refused, never written over a newer version.

#### Scenario: Two edits at once

- **WHEN** two edits to a board at version 4 arrive together
- **THEN** the board ends at version 6 with both edits applied, or at version 5 with one applied and the other refused; never at version 5 with one edit lost

### Requirement: A thread's agent writes boards with the artifact command

The runner SHALL give the agent of an eligible thread board subcommands of the `funny-artifact` command: create a board with a title (and optionally an initial document) from a file in the thread's working directory, apply one edit (insert, replace, update, move or remove of a block, or of a unit inside a diagram such as a flow node, flow edge or sequence step) from a file or standard input, and read a board's current document into a file. The board SHALL be created as the thread's owner and SHALL name that thread. An edit SHALL be refused unless the board names the agent's own thread. Read-only and sandbox threads SHALL NOT get the command. A refused write SHALL print the reason and exit with a failure status.

#### Scenario: Agent creates and extends a board

- **WHEN** an agent runs the create subcommand with the title "Checkout flow" and then applies an insert of a `flow_diagram` block
- **THEN** a board owned by the thread's owner and naming the thread exists at version 2, and the command printed the board's id after each step

#### Scenario: Edit to another thread's board

- **WHEN** an agent applies an edit to a board that names a different thread, even one of the same owner
- **THEN** the edit is refused and the board is unchanged

#### Scenario: Read-only thread

- **WHEN** a read-only thread's agent starts
- **THEN** its environment has no artifact command

### Requirement: The agent is taught the board format

An eligible thread's agent SHALL be able to load instructions that describe every block kind it may write, their fields and the edit operations, generated from the same document package the server validates with, so the instructions cannot name a field the server refuses.

#### Scenario: Reference matches the validator

- **WHEN** the board instructions are generated
- **THEN** every block kind they list is accepted by the server's validator, and every block kind the validator accepts is listed

### Requirement: Whoever can view the thread can read its boards

A user SHALL be able to read a board while its thread exists if and only if they can view that thread, including a user the thread is shared with at any level. When the board's thread no longer exists, only the board's owner SHALL be able to read it. Only the owner SHALL be able to delete a board. Anyone else SHALL get "not found". Reading a board SHALL return its title, its current version, its document and its last edit summary.

#### Scenario: Sharee opens a board

- **WHEN** a user the thread is shared with at `view` level opens a board that names the thread
- **THEN** the board is returned

#### Scenario: Share revoked

- **WHEN** the thread's share with a user is revoked and that user asks for the board again
- **THEN** the server answers "not found"

#### Scenario: Thread deleted

- **WHEN** the board's thread is deleted
- **THEN** the board still exists, its owner sees it in the Artifacts view and can delete it, and a former sharee gets "not found"

### Requirement: The conversation shows a board where it was created and draws its edits live

When a board is created, the thread's timeline SHALL get an entry at that moment that shows the board, drawn read-only, to everyone viewing the thread. Each new version SHALL reach the open viewers of the thread without a reload, and the drawing SHALL animate the version's edit. The entry SHALL offer opening the board in a workbench tab that shows the same board and follows the same versions. A board whose read is refused SHALL show as unavailable, not as an error of the conversation.

#### Scenario: Live drawing

- **WHEN** the agent inserts a flow node into a board while the owner and a sharee have the thread open
- **THEN** both see the node appear, animated, in the board's entry without reloading

#### Scenario: Several boards in one thread

- **WHEN** an agent creates two boards in one thread
- **THEN** the timeline shows two entries, each at the moment its board was created

### Requirement: A board follows the active theme without changing the rest of the interface

A drawn board SHALL use the light or dark variant matching the user's active theme, and SHALL switch when the theme changes. Drawing a board SHALL NOT change the colors, fonts or theme variables of any element outside the board, before, during or after it is shown.

#### Scenario: Board opened, then closed

- **WHEN** the user opens a thread with a board, then leaves it for a view without boards
- **THEN** every element outside the board has the same colors and fonts it had before the board was first drawn

#### Scenario: Theme switch

- **WHEN** the user switches from a dark to a light theme while a board is shown
- **THEN** the board is redrawn in its light variant
