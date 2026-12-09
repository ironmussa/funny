# Tasks

## 1. Check-ins

- [x] 1.1 `services/job-check-in.ts`: the policy, `observe`, `dueCheckIn` (interval, quiet, pattern, the minute between reports, the budget) and `renderCheckIn`; table tests in `job-check-in.test.ts`
- [x] 1.2 `agent-job-manager.ts`: the scan calls `checkIn` for a running job, keeps the report count and reported bytes in `check-in.json` beside the log, shows the output on a `Background` card and wakes the idle agent; tests with a real log file for a silent job, a pattern match, an open turn, an end-only job and a restart
- [x] 1.3 `checks/check-tool.ts`: a background check starts its job with check-ins off

## 2. Tools

- [x] 2.1 `funny_run_command`: `checkInMinutes`, `quietMinutes`, `wakeOnOutput` (refused when it does not compile) instead of `wakeInMinutes`; listed for every provider (`nativeBackgroundJobs` removed)
- [x] 2.2 `funny_stop_command` (`stopThreadJob`: only a job of the calling thread)
- [x] 2.3 Cancelling a job ends its process tree on Windows (`taskkill /T`); checked by hand on Windows 11 against a `bash -c 'sleep 300'` job
- [x] 2.4 The `funny` server instructions send every agent to `funny_run_command` for a command that may take minutes, under 1,500 characters
- [x] 2.5 The client names the `funny_stop_command` card (`KNOWN_ACTIONS`, `tools.mcp.stopJob` in en / es / pt)

## 3. The thread waits for the job

- [x] 3.1 No schedule by default (`firstMinutes: 0`): a job that keeps printing wakes nobody; `checkInMinutes` opts in; the report tells the agent to end its turn without writing when all is well
- [x] 3.2 `data/background/job-log.ts`: the last line of a job's log as a query polled every 5 s (`useJobLastLine`); `lastOutputLine` tested with repainted and colored lines
- [x] 3.3 `CommandWaiting` in `MessageStreamStatusTail`: one line per running job in place of the result card, with the elapsed time, the last line and "view output"; tests for a running job, a finished one and an open turn

## 4. Follow-up, not in this change

- [ ] 4.1 A command started with the provider's own background execution is still lost when a follow-up replaces the agent's process: tell the resumed session which native tasks were running
