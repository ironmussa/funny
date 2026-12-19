# Proposal

## Why

A thread with the Orchestrator tool policy can start threads, follow them and
drive the issue factory, but it cannot do the three things that made the
e-queue orchestrator thread useful: turn what turns up mid-work into a new
issue, see the tickets that are not yet in the factory, and react when a run
ends instead of polling every ten minutes. It has no `Bash`, so `gh issue
create` is out of reach, and `funny_factory_send_issues` only sends issues that
already exist.

The e-queue thread also showed what an orchestrator must not own: it merged
without an independent review and everything stopped when its account limit
ran out. Using the factory as the executor fixes both, provided the
orchestrator stays a client of it.

## What Changes

- **Issue tools on the `funny` MCP server**: list the repository's issues, read
  one, open one, comment on one, change its labels and blockers, close or reopen
  it. The server acts as the thread's owner, with a credential capped by the
  owner's own access.
- **Factory run wake**: a thread subscribes to its owner's factory runs in the
  project and is woken with a follow-up when a run ends, starts waiting for a
  person or opens a gate. Events that happen while the thread is busy arrive
  together in one wake.
- **Run findings**: the thread implementing a run reports what it found outside
  its ticket (a bug elsewhere, a flaky test, debt, a missing follow-up). The run
  stores the findings, `funny_factory_run` and the board's run detail show
  them, and opening an issue from a finding marks it as handled.
- **Orchestrator policy**: the new tools are added to the Orchestrator
  allowlist, and the `[ORCHESTRATOR]` instruction block describes the loop
  (list, send, subscribe, read findings, open issues).

Unchanged on purpose:

- **How an orchestrator is created.** A person picks the Orchestrator policy in
  the compose form. There is no fixed orchestrator per project and no button on
  the factory board.
- **What only a member does.** No tool approves a merge or answers a gate.
- **The factory's own decisions.** Admission, review, the merge gate and the
  merge lane do not read anything this change adds.

Out of scope: a foreman per run (its own proposal), a global read-only
observer, and an orchestrator the factory starts by itself.

## Capabilities

### New Capabilities

- `agent-issue-tools`: an agent thread lists, reads, opens, comments on,
  relabels, links and closes the issues of its project's repository as its
  owner.
- `factory-run-wake`: a thread is woken by its owner's factory run events in
  its project instead of polling.
- `factory-run-findings`: a run's implementing thread reports findings outside
  its ticket; the run keeps them until each becomes an issue or is dismissed.

### Modified Capabilities

None. `factory-agent-tools` and `agent-tool-policy` are still changes, not
archived specs; this change's tasks update their documents where they overlap
(the run view's findings, the Orchestrator allowlist).

## Impact

- **`@funny/shared`**: `tool-policy.ts` (allowlist), `runner-data-operations/`
  (new `data:issue_*`, `data:factory_subscribe`, `data:factory_report_finding`
  operations with their scope rules), the factory run view contract (findings).
- **`packages/runtime`**: tool definitions next to `agent-factory-tools.ts`
  and `agent-thread-tools.ts`; the system prefix's `[ORCHESTRATOR]` block; the
  implementer's tool offer in a factory thread.
- **`packages/server`**: `services/factory/host/` (`IssueTracker` gains a
  general listing, label edits and blocker writes), `services/factory/github/`
  (the adapter), a new service for the issue tools, a wake sweep in the
  watcher's tick, `factory_run_findings` and `factory_run_wakes` tables
  (migrations for SQLite and PostgreSQL), activities for each GitHub write.
- **`packages/client`**: findings in the factory run detail, with dismiss.
- **GitHub**: issues, comments, labels and dependencies written by the
  deployment's GitHub App on the owner's behalf. A repository without the App
  installed gets a refusal that says what to do.
- **Docs**: `openwiki/architecture/issue-factory.md`,
  `openwiki/architecture/agent-execution.md`, `CLAUDE.md`.
