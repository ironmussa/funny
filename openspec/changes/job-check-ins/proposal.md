## Why

A background command tells its agent one thing: that it ended. On 2026-12-08 an
agent launched a cluster activation in the background and ended its turn. The
command sat in a 30-minute `kubectl wait` while the database restore under it
failed and retried 7 times. The agent learned nothing for 22 minutes, until the
user asked why it was taking so long. That follow-up replaced the agent's
process, and the command, which the provider's own background execution had
started, lost the only channel its completion would have used.

Two rules made this worse:

- `funny_run_command`, the durable job that survives a follow-up and a restart, was
  hidden from Claude, which was told to use its native background execution.
- The `funny` server's instructions forbade using `funny_watch` to wait for a
  command, so the agent had no sanctioned way to look in on it.

The fix must not depend on the provider: Codex, Gemini and the other agents
have the same blind wait.

## What Changes

- **The thread waits for the job, visibly.** A turn that ended with a job
  running is not shown as finished: where the "agent is working" line goes, the
  thread shows what it waits for, for how long, the last line the command
  printed (refreshed every 5 seconds) and a way to its whole output. The agent
  stays asleep; this costs no turn.
- A running job **wakes its agent only when there is something to decide** (a
  "check-in"), as a follow-up with the output since the last report:
  - once per silence, when the job prints nothing for `quietMinutes`
    (default 5; 0 turns it off);
  - at once, when new output matches the agent's `wakeOnOutput` expression;
  - on a schedule only when the agent asks for one (`checkInMinutes`, then
    twice as long each time, up to 30 minutes).
  - At most 12 reports per job, at least a minute apart, never during a turn
    (the agent's own turn counts as hearing of the job).
  - A report tells the agent to end its turn without writing when all is well.
- Each report shows the same output on a `Background` card of the running job.
- New tool `funny_stop_command`: the agent stops a job its thread started.
- `funny_run_command` is listed for every provider, and the instructions tell every
  agent to use it for a command that may take minutes. `wakeInMinutes` (a
  watcher with no output) is replaced by the report settings above.
- A background `funny_run_checks` reports only its end, as before: its job
  prints nothing until the summary.
- **One word, "command".** The tools are `funny_run_command` (was
  `funny_spawn`) and `funny_stop_command`, the thread's card is `Command` (was
  `Background`), and the agent is told about "the command". The client still
  shows the old tool and card names stored in existing threads. The stored
  entity keeps its name (`Job`, the `jobs` table, `/api/jobs`).
- **Windows:** cancelling a job now ends its processes (`taskkill /T`).
  `process.kill(-pid)` is refused there, so a cancelled job kept running.

## Capabilities

### Modified Capabilities

- `agent-job-completion-wake`: a running job also wakes its agent; the optional
  mid-run watcher is replaced by check-ins.
- `agent-jobs`: `funny_run_command` is offered to every provider; `funny_stop_command`.

## Impact

- Client: `components/thread/CommandWaiting.tsx` (the waiting line, in
  `MessageStreamStatusTail`), `data/background/job-log.ts` (the last line of a
  job's log as a polled query).
- `packages/runtime/src/services/job-check-in.ts` (new, pure: when and what),
  `agent-job-manager.ts` (the scan, the record in the job's directory, the
  stop), `agent-watch-tool.ts` (tools and instructions), `agent-mcp-http.ts`,
  `agent-startup/agent-profile.ts`, `agent-startup/agent-tooling.ts`,
  `checks/check-tool.ts`.
- No schema change: a job's report policy and progress are a `check-in.json`
  beside its log and exit files, read back after a runner restart.
- Not covered: a command an agent still starts with its provider's own
  background execution. It is not a funny job, so funny cannot report on it.
