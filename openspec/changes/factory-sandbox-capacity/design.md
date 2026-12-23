# Design

## Context

- `maxConcurrent` is limited to 20 in `contracts/factory.ts` and
  `contracts/factory-definition.ts`; `withFreeSlot` checks it per factory.
- A run can use more than one machine: its implementer and each role thread has
  its own. A finished one stays up for the idle window (10 minutes).
- `transientErrorRules` turns a 429 that is not retryable into `quota`.
- "Max in flight" (`maxConcurrent`) counts the runs of one factory. Nothing bounds
  the machines of a connection, which other factories, crews and threads share.
- Pro, Builder and Team allow 30, 50 and 100 starts per minute, and each has an
  hourly and a daily number of new machines.
- An AI account limit already pauses a member's factories and resumes them.

## Goals / Non-Goals

**Goals:** use all the capacity the owner pays for; never fail work because it is
full; keep runs in progress moving.

**Non-Goals:** choosing a plan for the owner; buying extra starts; making the
merge queue or the AI account as large as the sandbox plan.

## Decisions

### D1. The gate is where a machine is created or woken

Every sandbox thread passes through provisioning or waking. The gate there covers
factories, crews and people alike, and counts what the provider counts. A gate in
the factory alone would not see the others.

A place is not a row of its own: it is a `thread_sandboxes` row in a state that
has a machine, or a failed one whose machine is not freed yet. A second record
could keep a place its sandbox no longer needs. The reconciler already keeps
those rows in step with the provider. Counting them and moving the next sandbox
into such a state is one step under a lock per connection, which `withFreeSlot`
now shares. The line is a table (`sandbox_queue`), and any server starts the next.

### D2. Two maximums the owner sets, and the provider's answer

| Maximum                | Counts                     | Where                                   |
| ---------------------- | -------------------------- | --------------------------------------- |
| Max in flight (exists) | runs of one factory        | factory settings, `.funny/factory.yaml` |
| Max machines (new)     | machines of one connection | Preferences > Sandboxes                 |

Both are needed because a run can use more than one machine. Work starts only
within both. A connection without a maximum is bounded by the provider alone.

The provider can still refuse below the maximum: the number may be above the plan,
or the account used elsewhere. The thread then waits as in D3 and tries again when
a machine stops, or after a minute. The screen says that the plan is full, so the
owner can correct the number. funny does not change it.

_Alternative:_ an `auto` mode and a ceiling learned from refusals. Rejected: the
owner knows the plan, the setting already exists, and a stored guess is a second
truth to repair.

### D3. `queued` is a sandbox state

`queued → provisioning` when a place is claimed, `queued → failed` only when the
thread is stopped or the connection no longer works. The thread stays `setting_up`
with its position. A wake waits the same way with its message kept.

The new error kind `full` separates "no place now" from `quota`, which keeps
meaning an account that needs its owner (billing, activation). Full waits; quota
stops and says what to do.

### D4. Order: finish before starting

1. A message from a person.
2. A step of a run in progress, the closest to merging first.
3. A crew's child.
4. A new run.

Within a level, the oldest first. A new run is admitted only when nothing of a
higher level waits and a tenth of the connection's maximum, at least one place, stays free.

Without this, hundreds of implementers could hold every machine while their
reviews wait for one, and nothing would finish.

### D5. Waiting work reclaims idle machines

While something waits, a machine whose thread is not working is stopped at once
after its work is copied, not after the idle window. Stopping keeps the disk, so
the thread wakes later. A machine is never taken from a working agent.

A factory step or a proof runs on a machine whose agent already finished. So each
request of one counts as use, a machine is idle only after 60 seconds without
any, and a step that finds its machine asleep wakes it, in line when it must.
Before this change such a step failed.

A message from the owner to a sleeping sandbox is saved at once and handed over
when it wakes. A steer sharee's message is refused while it has to wait: it
is authorized for the moment it is sent, not for a later one.

### D6. Starts are paced

Creates and wakes share one pace per connection. It begins at 30 per minute (the
lowest paid plan), falls when the provider answers `rate_limited`, honoring its
wait, and rises slowly while none is refused. An hourly or daily limit shows its
own reason and the time to retry.

### D7. The bound of 20 depends on where the factory runs

20 protects a computer. In sandboxes the bound becomes 1,000, only to refuse a
typing error. Turning **Factory in sandbox** off with a number above 20 runs 20
and says so; the stored number is kept for turning it on again. Every reader takes
the effective number from one function.

### D8. Scale is proven before it is promised

A load test runs the server with PostgreSQL, the fake provider and scripted
runners that connect, stream and finish. It records admission delay, watcher
tick, data channel latency, pool waits, memory and lost events at 100, 200 and
500 machines. The pool (10 today) becomes a setting whose value comes from this
test. The guide states the largest size that passed, not the largest plan.

## Risks / Trade-offs

- **More work than can merge** → admission does not wait for the merge queue. The
  board shows the queue, and research or audits need no merge.
- **The AI account ends first** → the existing pause holds; waiting machines are
  reclaimed by D5.
- **Cost rises fast** → nothing grows until the owner raises a maximum, and the
  guide points to InstaBox's spend cap.
- **A new plan needs a new number** → accepted; it is one setting.
- **A stopped machine must wake for its next step** → only while others wait.

## Migration Plan

1. Ship the `full` error, the queue and the pace. Factories keep their numbers.
2. Run the load test and fix what fails.
3. Allow more than 20 in sandboxes.

Queued threads survive a restart.
