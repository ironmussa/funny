# Proposal

## Why

The runner's git watcher sees any change to a repository, whoever makes it, but it knows by name each part of funny it tells: the thread whose agent runs, the thread open on screen and the readers of the commit graph. A new part that needs to know about changes has to edit the watcher. The next one is already here: the change `repo-automations` needs to know when a project's default branch moves.

## What Changes

- The watcher offers subscriptions. A subscriber names a repository and what it wants to follow in it: one ref, every ref, the git state of one checkout, or the files of one checkout. It gets a notice when that changed.
- A subscription keeps its watch alive, and the last one to end closes it. This replaces the watcher's own bookkeeping of agents, viewers and graph readers.
- Those three become subscribers, in modules of their own. The watcher no longer knows about threads, users, the thread event bus or browser events.
- A fitness check keeps it so.

Nothing a user sees changes: the same events, to the same users, with the same delays and limits.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- None. This is a refactor (`skip_specs`). The behavior it must keep is the `git-change-visibility` spec of the change `follow-open-checkout`.

## Impact

- `packages/runtime/src/services`: `git-watcher-service.ts` is split; `open-checkout-leases.ts`, `checkout-file-watches.ts`, `routes/git/log.ts`, `init-runtime.ts` and the watcher's lifecycle handler call the new modules.
- `scripts/fitness`: one new check in `bun run lint`.
- No change to `packages/native-git`, the client, the server, the database or the protocol.

## Non-goals

- One event system for all of funny. The factory's change notices (`factory-change-events`) stay apart: they run on the server and come from database writes.
- Subscriptions from the server or the browser. A subscriber is code in the runner.
- New consumers. `repo-automations` adds the first one.
