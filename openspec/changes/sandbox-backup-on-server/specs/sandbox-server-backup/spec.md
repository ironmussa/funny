## ADDED Requirements

### Requirement: Work on a public repository is copied to the server

The system SHALL copy a sandbox thread's work to the funny server when its repository is public and the project does not allow public copies, or when its visibility cannot be read. It SHALL NOT send that work to GitHub.

#### Scenario: Public repository

- **WHEN** a turn ends in a sandbox thread of a public repository
- **THEN** the server holds a copy of the work, uncommitted files included
- **AND** no backup ref is written to GitHub and no failure card is shown

#### Scenario: Private repository

- **WHEN** a turn ends in a sandbox thread of a private repository
- **THEN** the work is copied to its hidden ref on GitHub

#### Scenario: The server refuses a copy

- **WHEN** the server refuses a copy of a public repository's work
- **THEN** the thread shows a card with the reason
- **AND** the work is not sent to GitHub

### Requirement: Only the thread's current sandbox reaches its copy

The server SHALL accept and serve a copy only for the runner of the thread's current sandbox.

#### Scenario: Another runner

- **WHEN** another runner, including another one of the same user, asks for the thread's copy
- **THEN** the server refuses

#### Scenario: A replaced sandbox comes back

- **WHEN** a sandbox that was replaced commits a copy it was sending
- **THEN** the server refuses it and keeps the current copy

### Requirement: A copy replaces the previous one only when complete

The server SHALL keep the previous copy until every chunk of the new one has arrived and its size and digest match.

#### Scenario: The connection is lost

- **WHEN** a sandbox is lost while it sends a copy
- **THEN** the previous copy can still be restored

### Requirement: Copies are encrypted at rest

The server SHALL store copies encrypted, and SHALL refuse to serve one that was changed on disk.

#### Scenario: Changed chunk

- **WHEN** a stored chunk is changed or swapped with another
- **THEN** the restore fails and no agent starts

### Requirement: Copies are limited

The server SHALL refuse a copy that would pass the limit per copy, per user or in total, or leave less free disk than the minimum. It SHALL NOT delete the copy of a thread that is not archived to make room.

#### Scenario: No room

- **WHEN** a copy would pass a limit
- **THEN** it is refused before its content is sent
- **AND** the thread's previous copy and every other thread's copy remain

### Requirement: An admin sets the limits

An admin SHALL be able to read and change the limits, turn server copies off, and see the space in use, in Preferences. A change SHALL apply to the next copy without a restart and SHALL NOT delete existing copies.

#### Scenario: Admin raises a limit

- **WHEN** an admin raises the limit per copy
- **THEN** a copy that was refused for its size is accepted the next time

#### Scenario: Limit lowered below the space in use

- **WHEN** an admin lowers the total below what copies already use
- **THEN** the existing copies remain and can be restored, and new ones are refused

#### Scenario: Inconsistent limits

- **WHEN** an admin saves a limit per copy above the limit per user, or a limit per user above the total
- **THEN** the server refuses it and keeps the previous limits

#### Scenario: Not an admin

- **WHEN** a user who is not an admin reads or changes the limits
- **THEN** the server refuses

### Requirement: A new sandbox gets the newest copy

When a lost sandbox is replaced, the system SHALL restore the newest copy among the server and GitHub before the agent starts. If either cannot say whether it has a copy, or the copy cannot be restored, the setup SHALL fail.

#### Scenario: Recovery

- **WHEN** the owner sends a message to a thread whose sandbox was lost
- **THEN** the new sandbox has its commits, branches, index and uncommitted files
- **AND** the thread shows when the copy was made

#### Scenario: The repository changed visibility

- **WHEN** both the server and GitHub hold a copy
- **THEN** the newest is restored

#### Scenario: The base commit is gone

- **WHEN** GitHub no longer has the commit the copy is based on
- **THEN** the setup fails with that reason and the copy is kept

### Requirement: The owner can continue without a copy

When a server copy cannot be restored, the system SHALL let the thread's owner discard it after a confirmation, and SHALL audit it.

#### Scenario: Owner continues

- **WHEN** the owner confirms to continue without the copy
- **THEN** the copy is discarded and the next setup starts from the repository

#### Scenario: Someone else

- **WHEN** a sharee or an agent tries to discard the copy
- **THEN** the server refuses

### Requirement: Archiving a thread deletes its copy

The server SHALL delete a thread's server copy, and its key, when the thread is archived or deleted, and SHALL NOT keep a new copy while the thread is archived.

#### Scenario: Thread archived

- **WHEN** a thread with a server copy is archived
- **THEN** its copy is deleted and its space is free for others

#### Scenario: Thread deleted

- **WHEN** a thread with a server copy is deleted
- **THEN** its copy is deleted

#### Scenario: Archived while a copy is being sent

- **WHEN** a thread is archived before its sandbox finishes sending a copy
- **THEN** the copy is discarded and no failure card is shown

#### Scenario: Unarchived with its sandbox

- **WHEN** a thread is unarchived, its sandbox still exists and a turn ends
- **THEN** the work is copied again, even if it did not change

#### Scenario: The deletion fails

- **WHEN** the files of an archived thread's copy cannot be deleted
- **THEN** the daily pass deletes them
