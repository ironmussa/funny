# funny

funny orchestrates coding agents that work in parallel on a user's projects, each in
its own thread.

## Issue factory

**Issue factory**:
The product that turns an issue ready for an agent into a merged or reviewable pull
request without a person in the loop. Each user runs their own.
_Avoid_: Orchestrator, software factory pipeline

**Factory run**:
One attempt by the issue factory to take one issue to a pull request.
_Avoid_: Run (alone), session, job

**Automation**:
A prompt that runs on a schedule as one read-only thread in a project, with its result kept
in an inbox for its owner. With a check, the thread starts only when there is something new. It needs no GitHub repository and no issue factory. For scheduled
work that changes code or has several steps, use a factory schedule instead.
_Avoid_: Scheduled flow, cron job, trigger, routine

**Check** (of an automation):
A command that looks for problems, without a model, before the automation's agent starts.
Each line it prints is a finding.
_Avoid_: CI check (that is a pull request's), detector, scan

**Finding** (of a check):
One problem a check reported, recognized again in later runs by its text or its `id`. It is
new until a run that received it completes, and new again if it goes away and comes back.
_Avoid_: Issue (that is GitHub's), result, alert

**Trigger**:
What starts a factory run and with which input values: an issue sent to the factory, a
labelled issue, a schedule, or a member starting a flow without an issue. A trigger never
says what the run does; the flow does.
_Avoid_: Automation (that is a scheduled read-only thread), cron job

**Triage**:
The first step of a factory run: a read-only agent decides whether the issue can be worked
unattended, and either writes the run's contract or asks on the issue.
_Avoid_: Refinement, grooming

**Contract**:
What a factory run must do, written by triage before any work: acceptance criteria, the
files it will probably touch and its risks. The implementer works to it and the reviewer
judges against it.
_Avoid_: Spec, plan, ticket

**Sentinel**:
The read-only agent that, when a base branch turns red after a factory merge, names the
merge that broke it or says it cannot.
_Avoid_: Watchdog, monitor

**Incident**:
A base branch that turned red after a factory merge. While it is open, no factory on that
repository admits issues.
_Avoid_: Outage, alert

**Re-check**:
Running a red base branch's failed checks once more, on the same commit, before anybody
looks for the merge that broke it. If they pass, the failure was **flaky** and each such
test gets an issue; if not, the incident opens.
_Avoid_: Retry, confirmation run

**Implementer**:
The agent of a factory run that writes the change: it implements the issue, opens the pull
request and fixes what the gates send back. The only writer of the run's branch.
_Avoid_: Coder, worker

**Reviewer**:
The agent of a factory run that judges one commit of its pull request and answers pass or
fail with findings. It runs on its own read-only thread and never sees the implementer's
conversation.
_Avoid_: Review bot (an external app such as CodeRabbit is not the reviewer), approver

**Review verdict**:
The reviewer's validated answer for one commit. It holds for that commit only, and the
factory merges a commit only with a verdict that allows it.
_Avoid_: Approval (the verdict never approves the pull request on GitHub)

**Merge lane**:
The rule that the issue factory merges one pull request at a time per repository and base
branch, on a commit that has the current base.
_Avoid_: Merge agent (no agent merges), merge queue (that is GitHub's own feature)

**Merge gate**:
The rule that decides whether the issue factory may merge one commit of a pull request,
from what the factory run recorded for that commit: merge, hold for a person, or not ready.
_Avoid_: Gate (alone: the node that gathers waiting runs into a batch is the batch gate),
approval check

**Factory settings**:
One user's configuration of their issue factory: the projects it watches and how it
works on them.
_Avoid_: Factory policy, project factory

**Host**:
The system an issue factory's issues and code live on. Today it is always GitHub. The
factory's rules reach it only through two ports, the **issue tracker** and the **code
host**, and one adapter per host implements them.
_Avoid_: Provider, backend, forge

**Issue tracker** (`IssueTracker`):
The port for the host's issues: the issues a factory admits, their labels, comments and
dependencies, and the issues the factory opens and closes.
_Avoid_: Issue provider

**Code host** (`CodeHost`):
The port for the host's code: the repository's contents and branches, pull requests with
their CI, reviews, comments and merge, and what a lane does there.
_Avoid_: Git provider, SCM

**Factory App**:
The GitHub App through which an issue factory reads and changes its repositories; it
is installed only on the repositories the factory watches.
_Avoid_: Bot token, PAT

## Threads on screen

**Focused thread**:
The one thread the tools, the terminal and the shortcuts act on: the grid's selected column,
or the thread open in the current view. There may be none; it is never the last one visited.
_Avoid_: Active thread, current thread, selected thread

**Visible thread**:
A thread whose conversation is on the user's screen, focused or not. The grid can show
several; a column scrolled out of view is not visible.
_Avoid_: Open thread, live thread

## Git state

**Checkout**:
A folder with a working tree: the project's own, a worktree, or a sandbox's clone. What is
uncommitted belongs to it, whichever threads work there.
_Avoid_: Working directory, repo folder

**Branch comparison**:
A branch against its base branch and its remote: commits to push and pull, lines changed
since the base, and the pull request. It does not depend on what is checked out.
_Avoid_: Branch status, git status (that joins a comparison with its checkout's changes)

## Agents

**Tool policy**:
What a thread's agent is offered and may call, stored on the thread when it is created and
applied at every start of its agent. It is about an agent's tools, never about what a person
may do in funny.
_Avoid_: Role, agent permissions, agent profile (that is the provider account a run uses)

**Default policy**:
The tool policy of a thread created without naming one: its owner's per-tool permissions of
Preferences, copied at creation.
_Avoid_: No policy, unrestricted

**Orchestrator**:
The tool policy of a thread that plans, starts threads and follows them, and edits no file
and runs no command itself.
_Avoid_: Issue factory (that is the product that takes issues to pull requests), coordinator, manager agent
