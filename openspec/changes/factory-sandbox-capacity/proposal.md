# Proposal

## Why

The factory in sandboxes is meant to run as many agents as the sandbox provider
allows. InstaBox runs 100 machines at once on Pro, 200 on Builder, 500 on Team
and more on Enterprise (its limits page, read 2026-12-23). funny stops at 20 runs
per factory, a number chosen when agents ran on the user's computer.

Raising that number alone would make runs fail. When the plan is full, InstaBox
answers a `concurrency_limit` that is not retryable; funny maps it to `quota` and
fails the thread's setup. A `rate_limited` start is retried three times, waiting
at most 30 seconds each, and then fails too. InstaBox counts wakes as starts per
minute, so follow-ups hit the same limit.

## What Changes

- **The owner's maximum, up to what the provider allows.** "Max in flight" stays
  the setting of each factory. For a factory in sandboxes it accepts more than 20;
  on a computer 20 stays the most.
- **A maximum of machines per connection**, set by the owner to match the plan. It
  bounds everything that uses the connection.
- **A full plan is a wait, not a failure.** A thread that needs a machine waits
  for a place and starts when one frees.
- **One capacity per connection**, shared by every factory, crew and sandbox
  thread that uses it, and counted in machines, not runs.
- **Runs in progress go first.** A review or a fix gets a place before a new
  issue, and an idle machine gives up its place when others wait.
- **Paced starts.** Creates and wakes stay within the provider's starts per minute.
- **The owner sees it**: machines in use, the maximum, what waits and why.
- **A load test** with a simulated provider at 100, 200 and 500 machines.

Out of scope: several AI accounts per factory, changes to the merge queue, and
a spending limit in funny (InstaBox has its own spend cap). Each can become the
next limit after this change.

## Capabilities

### New Capabilities

- `sandbox-capacity`: how funny bounds and shares a sandbox connection's
  capacity, queues for it, and lets factories grow to it.

### Modified Capabilities

None.

## Impact

- **`packages/sandbox`**: a distinct "full" error in the provider contract; InstaBox first, the fake provider for tests.
- **`packages/shared`**: a `queued` sandbox state, capacity tables,
  a higher bound for `max_concurrent`, a wait reason.
- **`packages/server`**: the capacity gate in thread sandbox provisioning and
  waking, factory admission, the PostgreSQL pool size as a setting.
- **`packages/client`**: the higher maximum in the factory settings, the connection's
  maximum and use in Preferences > Sandboxes, the wait on cards and threads.
- **Cost**: more machines and more agent usage at once. Both
  maximums are the owner's; no factory grows without a change of them.
