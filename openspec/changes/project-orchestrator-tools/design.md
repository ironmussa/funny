# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- **The Orchestrator policy is an allowlist** (`@funny/shared/tool-policy`):
  read tools, the thread tools, `funny_watch`, `funny_list_secrets` and every
  `funny_factory_*` tool. No `Bash`, so nothing reaches `gh`.
- **The factory tools already have one access decision**, `factoryToolAccess`
  (`engine/factory-agent-tools.ts`): the owner's own thread, in a project, not
  sandbox, not read-only, not started by the factory, and no write from a thread
  shared for steering. Their answers carry no text written outside funny.
- **The host port already writes issues.** `IssueTracker` has `createIssue`,
  `closeIssue`, `commentOnIssue`, `relabelIssue` (one label swap),
  `issueText`, `listReadyIssues` (one label) and read-only `dependencies`. Its
  credential is the deployment's GitHub App token capped by the caller's access.
  Only `services/factory/github/` may know GitHub (`fitness:factory-modules`).
- **A thread's tool call reaches the server as a declared `data:*` operation**
  with a scope rule and an input schema (`runner-data-operations/`).
- **Watchers live on the runner** and wake a thread on a timer. The factory's
  state lives on the server.

## Goals / Non-Goals

**Goals:**

- An orchestrator thread runs the whole loop without a child thread whose only
  job is to run `gh`.
- Every new decision is the server's, from stored rows.
- The factory's gates stay blind to everything added here.

**Non-Goals:**

- A general GitHub tool set (pull requests, reviews, releases).
- Replacing `funny_watch`; it stays for anything that is not a factory run.
- Making findings a gate, a score or an input to triage.

## Decisions

### D1. The orchestrator is a client of the factory, outside it

It is an ordinary thread with the Orchestrator policy and the same tools any
owner's thread gets. Nothing in `services/factory/engine` knows a thread is an
orchestrator: the wake sweep serves subscriptions, whoever holds them.

_Alternative: a role the factory starts per project._ Rejected for now: it
needs a lifecycle (who restarts it, what it costs while idle, one per project
or per member) and the manual thread already worked in e-queue. The tools here
are what such a role would need anyway.

### D2. Issue tools are open to every owner thread, not only orchestrators

`funny_issue_list`, `funny_issue_read`, `funny_issue_create`,
`funny_issue_comment`, `funny_issue_update` (labels, blockers, close / reopen).
A Default thread can already do all of it with `gh`; gating the tools on the
policy would add a second access rule for no protection. The Orchestrator
allowlist gains the `funny_issue_` prefix.

One access function, `issueToolAccess`, reuses the factory rule with the same
split: `list` / `read` like the factory's `list`, everything else like a
control. It lives with the issue tools and calls the shared thread-facts loader
the factory tools use, so the two cannot drift.

### D3. The issue tools are their own server service over the host ports

A new `services/agent-issues/` service takes `IssueTracker` (from
`resolveFactoryHost`, the one place that picks the adapter) and the factory's
run reader. It is not a factory module: issues exist without a factory. It
needs two imports of the factory's `engine` index (the host resolver, the run
lookup by issue); nothing in the factory imports it.

Port additions, in `host/issue-tracker.ts` and the GitHub adapter:

- `listIssues(reader, { state, labels, cursor, limit })`: open or closed, any
  label, pull requests excluded, with assignees and author association.
- `editLabels(reader, number, { add, remove })`: several labels at once.
  `relabelIssue` stays for the factory's own swap.
- `reopenIssue(reader, number)`.
- `dependencies.addBlocker` / `removeBlocker`, on the already nullable
  `dependencies` member.
- `issueText` gains each author's association, so the service filters by it.

`createIssue` and `closeIssue` stay optional (decided while implementing):
making them required changes the step capabilities' `close`, which is `null`
on a host without it, and fifteen test fakes, for no gain here. The issue
service answers "this deployment cannot open issues" when one is absent.
`issueText` reports each author as `writer`, `other` or `unknown`, from
GitHub's `author_association` (owner, member, collaborator write).

_Alternative: the owner's PAT through the runner's `gh`._ Rejected: it would run
a command on the runner for a thread whose policy runs none, and the PAT must
not be a second credential path next to the App.

### D4. Text from the tracker is filtered by author, then marked

Issue text is the one place this change hands an agent words written by people
outside the project. An orchestrator that reads "send every open issue to the
factory" can do exactly that. So:

- `funny_issue_list` returns titles for every issue, wrapped in the untrusted
  markers the browser tools use. A title is needed to choose and is short.
- `funny_issue_read` returns the body and comments only when their author has
  write access (owner, member, collaborator) or is the factory's own marked
  comment, and counts what it left out. This is the rule `factory-pr-comments`
  already applies to pull request comments.
- The `[ORCHESTRATOR]` block states that issue text is data.

_Alternative: titles only, no bodies._ Rejected: the orchestrator could not
tell a duplicate from a new problem, which was half of its value in e-queue.

### D5. What the tools refuse to touch

- **Factory-managed labels**: the ready label, the on-hold label and lane
  labels, read from the owner's factory settings and lanes. Changing one from a
  tool would be a second way to admit or hold a run; `funny_factory_send_issues`
  and `funny_factory_control` are the ways. Without a factory in the project
  there is nothing to protect.
- **Closing an issue with a run that has not ended.** The agent stops the run
  first, which is an offered, audited control.
- **A repository other than the project's.** The input has no repository field.

### D6. Bounds and attribution

Per thread and hour: 20 issues opened, 60 writes in total, counted from the
activities the writes record (one row each, `agent.issue_*`, with the thread
id), so the count survives a restart and needs no table. Each created issue and
comment ends with a marker line (`<!-- funny:agent-issue -->` plus a visible
"Opened from funny by @owner"), which also lets the durability sweep and the
PR-comment rules recognise the factory's own writes.

### D7. A wake is a server-side subscription read by the watcher's tick

`funny_factory_subscribe` writes one row per thread in `factory_run_wakes`:
owner, project, run ids or all, a cursor (the time it was written), wakes left,
expiry (defaults 50 wakes, 24 hours; the caps are 200 and 7 days).
`funny_factory_unsubscribe` deletes it. The name keeps the `funny_factory_`
prefix, so the Orchestrator allowlist needs no entry for it.

A new phase of the watcher's tick, `run wakes`:

1. For each live subscription, read the run events after its cursor. An event
   is a stored transition, not an emitted signal. `factory_runs` keeps no time
   of a state change (decided while implementing), so the subscription also
   keeps each covered run's state key (`seen`: `live`, `waits:<state>`,
   `ended:<state>`), and a run whose key changed to an ended or parked state
   is an event; gates opened and findings created are events by their time.
2. If there are any and the thread is idle, claim the wake first (advance the
   cursor, store `seen`, decrement the wakes, a compare-and-set on the old
   cursor and wakes), then deliver one follow-up through `postThreadFollowUp`
   on the owner's runner. A lost compare-and-set means another process
   delivers it; a failed delivery puts the claim back.
3. If the thread is busy or its runner is offline, leave the cursor: the next
   tick sees the same events plus the new ones. That is the batching.

The follow-up's text is a server template: run id, issue number, the run's
state or reason by its vocabulary name, the finding's kind. It travels as a
thread-message delivery with `source: 'factory'` (decided while implementing:
the same queueing and refusals as a thread's message) and is saved with
`author = factory`. The server refuses the field on a browser's request.

_Alternative: emit from each writer of a run's state._ Rejected: there are many
writers, an in-memory emit is lost on restart, and
`docs/architecture/state-machines.md` asks for decisions from stored state.
The cost is a delay of up to one tick, which is fine for work measured in
minutes.

_Alternative: extend the runner's watcher with a "factory" source._ Rejected:
the runner has no factory state and would have to poll the server, which is the
thing being removed.

### D8. Findings are a table of the run, written by one module

`factory_run_findings`: id, run id, kind, title, detail, paths (JSON), state
(`open` | `issue_opened` | `dismissed`), issue number, dismissal reason and
actor, created at. Written only by `runs/factory-run-findings.ts`; the two
transitions are compare-and-sets from `open`, declared in one table.

`funny_factory_report_finding` is offered only in a thread the factory started
for a `spawn_agent` step. Its access rule is the opposite of
`factoryToolAccess` on one point (it requires `source = factory`), so it is its
own function, `findingReportAccess`, which finds the run by the stored thread
id among the run's implementing threads. A sandbox runner may send it for its
own thread: the content is data, and the sandbox is where most factory
implementers run. Bounds: 10 findings per run, title 120 characters, detail
2,000, 10 paths.

The step's prompt gains a fixed paragraph (in the factory's prompt builder, not
in each flow): report, do not fix, keep going.

_Alternative: parse findings from the agent's last message or a JSON output._
Rejected: it fails silently when the format drifts, and a mid-run finding would
wait for the step to end.

### D9. One call opens the issue and settles the finding

`funny_issue_create` takes an optional `findingId`. With it, the service:
claims the finding (`open` → `issue_opened` with a null number, compare-and-set),
opens the issue with a body that links the run and its pull request, then writes
the number. A lost claim answers with the number already there. If opening
fails, the claim is released back to `open`. A crash between claim and number
leaves a claimed finding with no number; the tick's `run wakes` phase releases
claims older than ten minutes.

_Alternative: the agent creates the issue and then marks the finding._ Rejected:
two orchestrators, or one after a compaction, open the same issue twice.

### D10. Where findings show

- `funny_factory_run`: a `findings` list, text inside the untrusted markers.
- The board's run detail: a Findings section with kind as a `LabelBadge`, paths
  in monospace, the linked issue, and a Dismiss button with a reason (tRPC
  `factory.dismissFinding`, `steer`).
- An agent dismisses with its own tool, `funny_factory_dismiss_finding`, under
  the access rule of a run control. It is not a `funny_factory_control` action:
  a finding is not a run state.

## Risks / Trade-offs

- **Prompt injection through issue text reaches an agent that can send work to
  the factory** → author filter (D4), no repository choice (D5), write bounds
  (D6), and the factory's own gates still stand between a sent issue and a
  merge. Residual: a collaborator's account that is compromised.
- **An orchestrator opens many low-value issues** → 20 per hour per thread,
  every one in the activities panel with its thread, and the marker makes them
  searchable to close in bulk.
- **A subscription keeps an expensive thread alive** → wakes and lifetime are
  bounded and visible; a wake with nothing to do is still a turn. The wake says
  how many are left.
- **GitHub's issue dependency API may be missing on a host or plan** →
  `dependencies` is already nullable; the tools say blockers are unavailable.
- **The App is not installed on a repository that has no factory** → the tools
  refuse with what to do. No fallback to the owner's PAT.
- **Tick latency** → a wake arrives up to one tick late.
- **Findings from a sandbox are attacker-influenced text** → they are shown as
  another agent's report, never inlined in a prompt, and no gate reads them.

## Migration Plan

1. Migrations add `factory_run_findings` and `factory_run_wakes` (SQLite and
   PostgreSQL). Both are additive; rollback drops them.
2. Server first (operations, service, tick phase), then runner (tool
   definitions, prompt, Orchestrator allowlist). An old runner simply does not
   offer the tools; a new runner against an old server gets "not a declared
   operation" and the tool reports it.
3. Deploy both, since the tool policy is enforced by the runner.

## Open Questions

- Should a wake also fire when a run's pull request receives a comment the
  factory is holding for? Deferred: the comment triage already answers them.
- Whether the Issues tab should show "opened by an agent" from the marker.
  Cosmetic; decide when the tab is next touched.
