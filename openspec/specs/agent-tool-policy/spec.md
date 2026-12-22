# agent-tool-policy Specification

## Purpose

What a thread's agent is offered and may call: the tool policy stored on each thread, applied at every start of its agent whoever starts it, so a thread can be held to a way of working (an orchestrator that only starts and follows threads) and runs under the same restrictions on every turn.

## Requirements

### Requirement: A thread has a tool policy, copied when it is created

The system SHALL store on every thread a tool policy: the policy's name and the tools it allows without asking and the tools it denies. The copy SHALL be made when the thread is created and SHALL NOT change when the owner's Preferences or the policy's definition change afterwards. A thread created before this capability SHALL behave as a thread with the Default policy made of its owner's current Preferences.

#### Scenario: A thread keeps the policy it was created with

- **WHEN** a user who denies `WebSearch` in Preferences creates a thread, then allows `WebSearch` in Preferences
- **THEN** that thread's agent still cannot call `WebSearch`
- **AND** a thread the user creates afterwards can

#### Scenario: A thread from before the change

- **WHEN** the agent of a thread created before this capability starts
- **THEN** it runs with its owner's per-tool permissions as they are now, as it does today

### Requirement: The policy applies to every start of the thread's agent

The system SHALL apply a thread's tool policy at every start of its agent: a message its owner or a steer sharee sends, a queued follow-up, a watcher firing, the end or a report of one of its commands, a message from another thread, and a resume after a restart. The allowed and denied tools a browser sends with a message SHALL NOT widen or narrow the policy.

#### Scenario: A turn started by a watcher

- **WHEN** a watcher of a thread whose policy denies `Bash` fires and starts the agent
- **THEN** the agent cannot call `Bash` in that turn

#### Scenario: A browser sends other lists

- **WHEN** a follow-up to a thread whose policy denies `Edit` arrives with `Edit` in its allowed tools
- **THEN** the agent cannot call `Edit`

### Requirement: The Default policy is the owner's Preferences at creation

The system SHALL offer a Default policy whose allowed and denied tools are the thread owner's per-tool permissions of Preferences at the moment the thread is created, read by the system from the owner's stored profile. A tool set to "ask" SHALL be in neither list. The Default policy SHALL be used when a thread is created without naming a policy.

#### Scenario: No policy is named

- **WHEN** a thread is created without a policy
- **THEN** it has the Default policy built from its owner's stored per-tool permissions

#### Scenario: The owner has never changed the permissions

- **WHEN** a user who never opened the tool permissions creates a thread
- **THEN** its agent may use every standard tool, as today

### Requirement: The Orchestrator policy starts and follows threads, and executes nothing

The system SHALL offer an Orchestrator policy. Its agent SHALL be offered funny's tools to start a thread, read a thread and its changes, search threads, send a message to a thread, move a thread's stage, schedule a watcher and, where the project has a factory, the factory tools. It SHALL be able to read and search the files of its checkout, search and read the web, ask its owner a question, and keep a task list. It SHALL NOT be offered the desktop tools, the browser tools, or an MCP server of the project or the user. Its calls to edit or write a file, run a shell command, run a command or the project's checks through funny, or move itself to a worktree SHALL be refused, and the refusal SHALL tell the agent to start a thread for that work. A sub-agent it starts SHALL be held to the same policy. Its system prompt SHALL state that it plans, starts one thread per task with a complete brief, follows the threads, and hands any work outside that to a thread.

#### Scenario: The orchestrator tries to run a command

- **WHEN** the agent of an Orchestrator thread calls `Bash`
- **THEN** the call is refused with a message that says the thread only orchestrates and that the work goes to a thread started with `funny_spawn_thread`
- **AND** nothing runs

#### Scenario: The orchestrator starts and follows a thread

- **WHEN** the agent of an Orchestrator thread calls `funny_spawn_thread`, then `funny_read_thread` for the thread it started
- **THEN** both calls succeed

#### Scenario: A saved rule does not open what the policy refuses

- **WHEN** the owner has an "always allow" rule for `Bash` in the project and the agent of an Orchestrator thread calls `Bash`
- **THEN** the call is refused

#### Scenario: A sub-agent of the orchestrator

- **WHEN** a sub-agent started by an Orchestrator thread's agent calls `Edit`
- **THEN** the call is refused

#### Scenario: Tools of other servers

- **WHEN** an Orchestrator thread's agent starts in a project that configures its own MCP server
- **THEN** the agent has no tool of that server, of the browser or of the desktop

### Requirement: The policy is chosen when the thread is created

The system SHALL let the user choose the policy of a new thread among Default and Orchestrator, Default being preselected. A thread whose policy is not Default SHALL show its policy's name wherever the thread's header is shown. The policy of an existing thread SHALL NOT be changed by its agent.

#### Scenario: Creating an orchestrator

- **WHEN** the user creates a thread with the Orchestrator policy
- **THEN** the thread is stored with that policy and its header shows "Orchestrator"

#### Scenario: An unknown policy

- **WHEN** a thread creation names a policy that does not exist
- **THEN** the creation is refused and no thread is created

### Requirement: A thread started by an agent gets its owner's Default policy

A thread an agent starts with `funny_spawn_thread` SHALL get the Default policy built from its owner's Preferences at that moment, whatever the policy of the thread that started it. An agent held below that policy (an automation's thread, or a start in `ask` mode) SHALL NOT be offered `funny_spawn_thread`.

#### Scenario: An orchestrator starts an implementer

- **WHEN** the agent of an Orchestrator thread starts a thread to implement a task
- **THEN** the new thread's agent may edit files and run commands as its owner's Preferences allow

#### Scenario: An agent in ask mode

- **WHEN** a thread's agent starts in `ask` mode
- **THEN** it is not offered `funny_spawn_thread`

### Requirement: The policy is a ceiling for the permission mode

The permission mode of a thread SHALL stay a field of the thread that may change during its life, and changing it SHALL NOT change the thread's policy. No permission mode, saved rule or approval SHALL allow a call the policy refuses; among the calls the policy allows, the mode, the saved rules and approvals SHALL decide as they do today.

#### Scenario: A plan is approved in an orchestrator thread

- **WHEN** the owner approves a plan in an Orchestrator thread, which moves its permission mode to `autoEdit`
- **THEN** the thread's policy is unchanged and `Edit` is still refused

#### Scenario: A tool the policy allows

- **WHEN** a Default thread in mode `ask` calls a tool its policy neither allows nor denies
- **THEN** the owner is asked, as today

### Requirement: A restricting policy runs only where it can be enforced

The system SHALL start an agent under a policy that refuses tools only on a provider on which it can refuse those calls before they run. On any other provider the thread SHALL NOT start, the reason SHALL be shown in the thread, and the thread SHALL NOT be moved to another provider.

#### Scenario: An orchestrator on a provider that cannot be held

- **WHEN** an Orchestrator thread is started on a provider other than Claude
- **THEN** the agent does not start and the thread says the Orchestrator policy needs Claude

#### Scenario: A Default thread on any provider

- **WHEN** a Default thread is started on any provider
- **THEN** it starts as today
