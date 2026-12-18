## Purpose

Tells a factory owner's browser, as it happens, that something it shows about the factory
changed (a run, a gate, a finding, an approval request), so factory screens refresh on change
instead of polling every few seconds.

## ADDED Requirements

### Requirement: A shown factory write emits one change notice

Every write that changes a factory row the browser shows SHALL emit a factory change notice after
the write succeeded: a run's state, current step, wait, steps, cost or pull request; a gate opening
or its answer; a finding recorded or linked to its issue; an approval request created or decided.
A notice SHALL name the factory's owner, the project, the run when the write is about one run, and
its kind (`run`, `gate`, `finding` or `approval`). A write that changed nothing (a compare-and-set
that matched no row, a resolution already recorded) SHALL emit no notice.

#### Scenario: A run that moves to CI emits a run notice

- **WHEN** the factory advances run R of project P from `implementing` to `waiting_ci`
- **THEN** one notice `{ project: P, run: R, kind: run }` is emitted for the factory's owner

#### Scenario: A lost compare-and-set emits nothing

- **WHEN** two server processes try to move run R out of `queued` and only one write matches
- **THEN** exactly one notice is emitted for that move

#### Scenario: A gate answered by a member emits a gate notice

- **WHEN** a member answers the open gate of run R
- **THEN** one notice `{ run: R, kind: gate }` is emitted for the factory's owner

### Requirement: Notices reach only the factory's owner, with ids only

A notice SHALL be delivered only to the browser sessions of the factory's owner. The event SHALL
carry the project id, the run ids and the kinds, and SHALL NOT carry a run's content: no issue
text, title, pull request body, finding text, gate answer or step output. The client SHALL read any
content through the existing, authorized procedures.

#### Scenario: Another member of the project gets nothing

- **WHEN** user A's factory for project P changes and user B is a member of P with the board open
- **THEN** B's browser receives no `factory:changed` event

#### Scenario: The event names what changed, not what it says

- **WHEN** a finding is recorded on run R
- **THEN** the event carries P, R and `finding`, and no text of the finding

### Requirement: Notices are coalesced per project

The server SHALL coalesce notices for the same owner and project emitted within a short window
(at most 500 ms) into one event that lists every run and kind of the window. The last notice of a
burst SHALL be delivered: coalescing SHALL delay an event, never drop one.

#### Scenario: A burst of cost updates becomes one event

- **WHEN** run R's cost is written ten times within 200 ms
- **THEN** the owner's browser receives one event naming R and `run`

#### Scenario: A burst across runs lists them all

- **WHEN** runs R1 and R2 of project P change within the same window
- **THEN** one event names P with R1 and R2

### Requirement: The client refreshes what an event names

On a `factory:changed` event, the client SHALL mark stale the factory data of that project that
the event's kinds affect (`run`: the run list, the queue and the active runs; `gate`: the named
runs' gates and the run list; `finding`: the named runs' findings and the run list; `approval`:
the approval requests and the run list), and SHALL read again only the data a mounted screen
shows. Data of another project SHALL be untouched.

#### Scenario: An open board sees a run move without waiting for a poll

- **WHEN** the owner has project P's board open and run R moves to `waiting_ci`
- **THEN** the board shows R's new state within a few seconds, before the fallback poll

#### Scenario: A closed screen is not read

- **WHEN** an event names gates of run R and no screen shows R's gates
- **THEN** R's gates are not requested until a screen shows them

### Requirement: Polling remains as a slow fallback

While a screen shows factory data, the client SHALL still read it again at an interval of
60 to 120 seconds, so a missed event (a reconnect gap, a write made on another server process)
is corrected within that interval. On a realtime reconnect, the client SHALL read again the
factory data mounted screens show.

#### Scenario: A write on another server process shows within the fallback interval

- **WHEN** a run changes on a server process that does not hold the owner's socket
- **THEN** the board shows the change within 120 seconds

### Requirement: A subscribed thread is woken without waiting for the next watcher tick

When a notice names a run that a thread's run subscription covers (openspec
`project-orchestrator-tools`), the server SHALL check that subscription's events within a few
seconds instead of at the next watcher tick, with the same rules for delivery (an idle thread,
one follow-up listing every event, claimed before it is sent).

#### Scenario: An orchestrator is woken when its run ends

- **WHEN** a thread subscribed to run R is idle and R merges
- **THEN** the thread receives its wake within a few seconds, not up to 60 seconds later
