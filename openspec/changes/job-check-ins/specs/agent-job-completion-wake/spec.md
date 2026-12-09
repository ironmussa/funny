# Spec Delta

## MODIFIED Requirements

### Requirement: Wake the agent when a job reaches a terminal status

The system SHALL wake the agent when a job transitions from `running` to a terminal status (`exited`, `failed`, or `killed`) by enqueuing a follow-up into the job's thread that resumes the existing agent session and conveys the job label, the verdict (status + exit code), and a tail of the job's log. The wake MUST reuse the existing thread messaging and session-resume mechanisms.

#### Scenario: Completion wakes the agent once with the verdict

- **WHEN** a job transitions from `running` to a terminal status
- **THEN** the system wakes the agent exactly once for that transition
- **AND** the follow-up states the job label, the status and exit code, and a tail of the log

#### Scenario: A still-running job wakes the agent only with a report

- **WHEN** consecutive polls of a job all yield `running`
- **THEN** the system updates live status in the UI
- **AND** wakes the agent only when a check-in is due (see "A running job reports to its agent")

## REMOVED Requirements

### Requirement: Optional mid-run watch

**Reason:** the watcher woke the agent with no output, only for `funny_run_command` calls that asked for it, and only once. Check-ins replace it.

## ADDED Requirements

### Requirement: A running job reports to its agent

The system SHALL wake the agent of a running job with a follow-up (a "check-in") that states how long the job has run, why it reports, the output since the previous report (at most its last 40 lines), the path of the full log, and how to stop the job. The same output SHALL be shown in the thread on a `Background` card of the running job. A check-in SHALL be sent for every provider: it is a follow-up funny sends, not a feature of the agent's own background execution.

A check-in is due for one of three reasons:

- `quiet`: the job has printed nothing for `quietMinutes` (default 5; 0 never reports a silence), once per silence;
- `pattern`: output the agent has not been shown matches the case-insensitive regular expression given as `wakeOnOutput`;
- `interval`: only when the agent gave `checkInMinutes`: that long after the agent last heard of the job, then twice that each time, up to 30 minutes.

A job that keeps printing and matches nothing SHALL NOT wake its agent before it ends. A check-in SHALL tell the agent to end its turn without writing anything when the job is going well.

#### Scenario: A silent job reports once for its silence

- **WHEN** a job has printed nothing for `quietMinutes` and its thread is idle
- **THEN** the agent is woken once with the reason "printed nothing"
- **AND** it is not woken again for that silence until the job prints something

#### Scenario: Matching output reports at once

- **WHEN** a job started with `wakeOnOutput: "backoff|error"` prints a line containing `BackOff`
- **THEN** the agent is woken at the next scan with that line, whatever the schedule
- **AND** output already reported is not matched again

#### Scenario: A job that keeps printing wakes nobody

- **WHEN** a job with the default settings prints a line every few minutes for an hour
- **THEN** its agent is woken once, when it ends

#### Scenario: A schedule the agent asked for

- **WHEN** a job started with `checkInMinutes: 5` keeps printing for an hour and its agent ends each turn at once
- **THEN** the agent is woken about 5, 15 and 35 minutes after the launch

### Requirement: Check-ins never interrupt and are bounded

The system SHALL NOT send a check-in while a turn is open in the job's thread, and SHALL count that turn as the agent hearing of the job, so the next check-in is measured from the turn's end. Two check-ins of a job SHALL be at least one minute apart. A job SHALL send at most 12 check-ins; its end is reported regardless. The number of check-ins sent and the output already reported SHALL survive a runner restart.

#### Scenario: An agent at work is not woken

- **WHEN** a check-in falls due while the agent is in a turn
- **THEN** nothing is sent
- **AND** the schedule restarts when that turn ends

#### Scenario: A restart repeats nothing

- **WHEN** the runner restarts while a job that sent 3 check-ins is running
- **THEN** the job's next check-in is its fourth, with only the output after the third

### Requirement: The thread shows that it waits for a job

While a job of a thread is running and no turn is open, the thread SHALL count as working: unless the agent waits on the user, the thread view SHALL show that the agent is working and, in place of the finished run's result, a line per running job with the job's label (or command), the time since it started, the last non-blank line of its output (refreshed while shown, progress repaints collapsed, colors removed) and an action that opens its whole output. The line SHALL NOT wake the agent or start a turn.

#### Scenario: A turn ended with a job running

- **WHEN** the agent ends its turn after launching a job that is still running
- **THEN** the thread shows "waiting for" that job with its elapsed time and last output line
- **AND** the result card of the finished turn is not shown

#### Scenario: The job ends

- **WHEN** no job of the thread is running any more
- **THEN** the waiting line is gone and the thread shows its usual end of run

### Requirement: A follow-up waits for the thread's job

While a job of a thread is running, a follow-up the user sends SHALL be queued, whatever the project's follow-up mode, and SHALL NOT start a turn. The queue SHALL NOT be sent while a job of the thread runs; once the job has ended and the turn that reports its end is over, the queued follow-ups SHALL be sent as after any turn. A job that ends without waking its agent (cancelled, or the wake failed) SHALL send them. An answer to a question the agent waits on, and a wake funny sends for the agent (a watcher, the resume after a move to a worktree), SHALL be delivered. Stopping the thread SHALL cancel its running jobs.

A job started as a `service` (a process that runs until stopped: an emulator, a dev server) SHALL NOT hold its thread: a follow-up is delivered as if it were not running, the thread is not shown as working because of it, Stop leaves it running, and an issue factory step does not wait for it. Its silence SHALL NOT wake the agent unless the agent set `quietMinutes`; its end SHALL wake the agent like any job's.

#### Scenario: An emulator started as a service

- **WHEN** the agent starts an Android emulator with `funny_run_command` and `service: true`, and ends its turn
- **THEN** the thread shows its usual end of run, not "agent is working"
- **AND** a follow-up the user sends starts a turn at once

#### Scenario: A follow-up while the job runs

- **WHEN** the user sends a follow-up while the agent is asleep and a job of the thread runs
- **THEN** the follow-up is queued and no turn starts
- **AND** when the job ends, the agent reads its result, and the follow-up is then sent

#### Scenario: The user stops the thread

- **WHEN** the user stops a thread whose job is running
- **THEN** the job is cancelled and the queued follow-ups are sent

### Requirement: A job can report only its end

The system SHALL allow a job to be started with check-ins off. A background `funny_run_checks` job SHALL be started that way: it prints nothing until its summary.

#### Scenario: A background check is silent while it runs

- **WHEN** a background `funny_run_checks` runs for 20 minutes
- **THEN** its agent is woken once, with the summary, when it ends
