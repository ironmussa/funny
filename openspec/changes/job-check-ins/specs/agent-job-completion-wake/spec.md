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

While a job of a thread is running and no turn is open, the thread view SHALL show, in place of the finished run's result, a line per running job with the job's label (or command), the time since it started, the last non-blank line of its output (refreshed while shown, progress repaints collapsed, colors removed) and an action that opens its whole output. The line SHALL NOT wake the agent or start a turn.

#### Scenario: A turn ended with a job running

- **WHEN** the agent ends its turn after launching a job that is still running
- **THEN** the thread shows "waiting for" that job with its elapsed time and last output line
- **AND** the result card of the finished turn is not shown

#### Scenario: The job ends

- **WHEN** no job of the thread is running any more
- **THEN** the waiting line is gone and the thread shows its usual end of run

### Requirement: A job can report only its end

The system SHALL allow a job to be started with check-ins off. A background `funny_run_checks` job SHALL be started that way: it prints nothing until its summary.

#### Scenario: A background check is silent while it runs

- **WHEN** a background `funny_run_checks` runs for 20 minutes
- **THEN** its agent is woken once, with the summary, when it ends
