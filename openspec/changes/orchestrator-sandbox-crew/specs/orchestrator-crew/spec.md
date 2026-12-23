# Spec Delta

## Purpose

Lets a thread with the Orchestrator policy coordinate children that work on
sandboxes, off the owner's computer, without polling them and within limits the
owner sets.

## ADDED Requirements

### Requirement: An orchestrator's children run in sandboxes by default

The system SHALL start a child of an Orchestrator thread in a sandbox when the
request names no mode. When the sandbox cannot be started, the system SHALL
refuse with the reason and SHALL NOT start the child on the owner's computer.
The default of a thread with another policy SHALL NOT change.

#### Scenario: No mode named

- **WHEN** an orchestrator starts a child without naming a mode
- **THEN** the child runs on its own sandbox

#### Scenario: No sandbox connection

- **WHEN** an orchestrator starts a child in a project without a sandbox connection
- **THEN** the call fails, says what the owner must configure, and no thread starts on the owner's computer

#### Scenario: Default policy

- **WHEN** a thread with the Default policy starts a child without naming a mode
- **THEN** the child runs where it did before this change

### Requirement: The children working at once are limited

The system SHALL limit how many children of an orchestrator work at once, with
one limit for sandboxes and another for the owner's computer, and how many
sandboxes it starts per hour. A child SHALL count
from its creation until its turn ends, and while it waits for a person. Starting
a child and messaging an idle child SHALL both need a free place. Only the owner
SHALL change the limits.

#### Scenario: Sixth sandbox

- **WHEN** five sandbox children are working under the default limit and the orchestrator starts another
- **THEN** the call is refused, naming the limit and the children that hold it

#### Scenario: Parallel calls

- **WHEN** one place is free and the orchestrator starts two children at the same time
- **THEN** one starts and the other is refused

#### Scenario: Message to a finished child

- **WHEN** no place is free and the orchestrator messages an idle child
- **THEN** the message is refused and the child does not start a turn

#### Scenario: Owner raises the hourly starts

- **WHEN** the owner raises an orchestrator's sandbox starts per hour above 10
- **THEN** the orchestrator can start that many, within its other limits

#### Scenario: Agent asks for more

- **WHEN** an orchestrator's agent needs a higher limit
- **THEN** it has no tool to raise it and the owner must

### Requirement: The owner can set a budget

The system SHALL let the owner set a budget for the reported agent cost of an
orchestrator and its children. Once it is reached, the system SHALL refuse new
children and messages to children, and SHALL deliver one last wake that says so.
A turn already running SHALL be allowed to end.

#### Scenario: Budget reached

- **WHEN** the crew's reported cost reaches the budget while two children work
- **THEN** both turns end, the orchestrator is told once, and it cannot start another child

#### Scenario: Budget raised

- **WHEN** the owner raises the budget above the cost
- **THEN** the orchestrator can start children and is woken again

### Requirement: A child's outcome wakes its orchestrator

The system SHALL wake an orchestrator when a child ends, fails, is stopped, waits
for a person, or its sandbox fails or is lost. The wake SHALL be shown as funny's
and not as the owner's typing. It SHALL contain only thread references and
states, never text a child wrote.

#### Scenario: Sandbox child ends

- **WHEN** a sandbox child ends its turn while the orchestrator is idle
- **THEN** the orchestrator starts a turn that names the child and that it ended

#### Scenario: Machine does not start

- **WHEN** a child's sandbox fails during setup
- **THEN** the orchestrator is woken with that child and the failure

#### Scenario: Child's text is not in the wake

- **WHEN** a child whose last message contains instructions ends
- **THEN** the wake does not contain that message

### Requirement: Wakes arrive together, once and between turns

The system SHALL deliver a wake only to an idle orchestrator, SHALL combine the
events since the last one, and SHALL deliver each event once across restarts and
server processes. Routine ends SHALL wait briefly for others; a failure and a
wait for a person SHALL NOT. The number of wakes in a row without a message from
the owner SHALL be limited.

#### Scenario: Three children end during a turn

- **WHEN** three children end while the orchestrator works
- **THEN** it receives one wake with the three after its turn ends

#### Scenario: Server restarts

- **WHEN** a child ends while the server is down
- **THEN** the orchestrator is woken once after the server starts

#### Scenario: Orchestrator's runner is offline

- **WHEN** a child ends while the owner's runner is offline
- **THEN** the wake is delivered after that runner connects, and to no other runner

#### Scenario: Limit of wakes

- **WHEN** the orchestrator has had its maximum of wakes since the owner's last message
- **THEN** the last one says that no more come until the owner writes

### Requirement: An orchestrator reads a sandbox child's changes

The system SHALL return the git state, changed files and file diffs of a sandbox
child from that child's own machine. It SHALL refuse a thread of another owner.
A sandbox child's messages and changes SHALL reach the agent marked as another
agent's data, not as instructions.

#### Scenario: Diff of a sandbox child

- **WHEN** an orchestrator asks for the changes of its sandbox child
- **THEN** it receives the changes of the child's checkout, marked as data

#### Scenario: Another owner's thread

- **WHEN** an orchestrator asks for the changes of another user's thread
- **THEN** the thread is not found and no machine is contacted

### Requirement: A sandbox's own messages stay held

The system SHALL keep holding a message sent from a sandbox child until the owner
sends or discards it.

#### Scenario: Child messages its orchestrator

- **WHEN** a sandbox child sends a message to its orchestrator
- **THEN** the message is held and does not start a turn

### Requirement: Each child works on its own branch

The system SHALL create a branch for each sandbox child that writes, before its
agent starts, and SHALL tell the orchestrator its name. The orchestrator SHALL be
able to name the base as a branch or as another child of its crew. A base that is
not on the remote SHALL fail the start and SHALL NOT be replaced by another.

#### Scenario: Two children

- **WHEN** an orchestrator starts two children from the default branch
- **THEN** each works on a different branch and neither works on the default branch

#### Scenario: Child based on a sibling

- **WHEN** a child is started with a finished sibling as its base
- **THEN** its checkout contains the commit the sibling reported

#### Scenario: Base not pushed

- **WHEN** the named base is not on the remote
- **THEN** the child does not start and the reason names the branch

### Requirement: A child reports its outcome

The system SHALL let a sandbox child record whether its task is done, blocked or
failed, with a summary and the checks it ran. The system SHALL store the pushed
commit it reads itself. A done report of a child that writes SHALL be refused when
nothing was pushed. A report SHALL NOT start a turn with the child's words.

#### Scenario: Done

- **WHEN** a child pushes its branch and reports done
- **THEN** the report is stored with the pushed commit and the orchestrator is woken with the outcome only

#### Scenario: Nothing pushed

- **WHEN** a child that writes reports done without a pushed commit
- **THEN** the report is refused and says to push first

#### Scenario: Blocked

- **WHEN** a child reports blocked with a question and the orchestrator answers it
- **THEN** the child continues with its context when a place is free

#### Scenario: No report

- **WHEN** a child's turn ends without a report
- **THEN** the orchestrator sees that it ended without one, not that it is done

### Requirement: An orchestrator reads its crew's status in one call

The system SHALL return for each child its state, branch, base, report, pull
request, checks and conflicts, and the places and budget left. It SHALL say when a
branch moved after its report. Text a child wrote SHALL be marked as data.

#### Scenario: Commit after the report

- **WHEN** a child pushes again after reporting done
- **THEN** the status shows that the report is about an older commit

#### Scenario: Another crew

- **WHEN** an orchestrator reads its crew's status
- **THEN** it contains no thread that another thread started

### Requirement: Overlapping pieces are not started by accident

The system SHALL let a spawn declare the paths of its piece, and SHALL refuse one
that overlaps an unmerged sibling's unless it is based on that sibling or the
orchestrator accepts the overlap.

#### Scenario: Same folder

- **WHEN** a piece declares a folder that an unmerged sibling declared
- **THEN** the call is refused and names the sibling to use as the base

### Requirement: Agents of a crew do not get a merge tool

The system SHALL NOT offer a crew any tool of funny's that merges a pull request.

#### Scenario: Every piece ready

- **WHEN** every child is done and its checks pass
- **THEN** the orchestrator tells the owner what is ready and nothing is merged by funny
