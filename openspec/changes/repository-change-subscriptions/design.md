# Design

## Context

`git-watcher-service.ts` (594 lines) does three jobs: it holds the native monitors, it decides who still needs them (`agent`, `open`, `historyReaders`), and it tells each of them in its own way (`git:changed` on the thread event bus, `git:refs-updated` to users). See proposal.md for why that has to end.

Behavior that is easy to lose in the move, and must stay:

- Changes are compared with fingerprints, so a commit in one worktree does not recompute the status of every thread.
- One refresh pass at a time per project; a change during a pass causes one more.
- The project's cached git status is dropped before graph readers are told.
- Threads are told in batches of 10, 100 ms apart.
- A graph that was read once keeps the project followed until the runner stops.

## Goals / Non-Goals

**Goals:** a new consumer needs no edit in the watcher; the existing scenario tests pass with their assertions unchanged.

**Non-Goals:** keeping subscriptions across a runner restart; queuing or replaying notices.

## Decisions

### D1. One function, four interests

```ts
type RepositoryInterest =
  | { kind: 'ref'; ref: string }
  | { kind: 'refs' }
  | { kind: 'checkout'; path: string; refs: () => Promise<string[]> }
  | { kind: 'files'; path: string };

interface Subscription {
  /** False when the repository cannot be followed: the subscriber has to ask by itself. */
  followed: boolean;
  close(): void;
}

subscribe(repositoryPath: string, interest: RepositoryInterest, onChange: () => void): Subscription
```

The module is `repository-changes.ts`. It is keyed by repository path, not project: a project id belongs to a subscriber.

`refs` in the `checkout` interest is a function because a thread's base branch is looked up on the first refresh, through a service the watcher must not know.

Rejected: an `EventEmitter` with event names. A listener there does not say what it needs, so the watcher could not know what to compare, or when to stop watching.

### D2. A notice says that something changed, never what

`onChange` has no arguments. The subscriber reads the current state. A repeated or late notice then does no harm, and nothing depends on receiving every one.

### D3. The subscription is what keeps the watch alive

The monitors of a repository are open while it has subscriptions. A checkout's own monitor and its file watch are open while an interest names that checkout. `close()` may be called twice.

A subscription to a repository that cannot be followed is not kept (`followed: false`), as today: the caller tries again when it has a reason to. The lease of an open thread already does so every 30 s.

### D4. Comparison stays in the watcher

Each interest except `files` has a fingerprint, read when the subscription starts and again on each pass; `onChange` is called when it moved. Two interests with the same question share one read per pass. A read that fails counts as a change for a `checkout` interest and as no change for `ref` and `refs`, as today for threads and for the graph.

Within a pass, `ref` and `refs` are told before `checkout`, so the project's cached status is dropped before any thread's status is computed. The pass waits for no subscriber. One that throws is logged and does not stop the others.

### D5. Three subscribers

| Module                    | Interest                                            | What it does on a notice                                                                   |
| ------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `thread-git-follow.ts`    | `checkout` per thread, and `files` while it is open | `git:changed`, in batches                                                                  |
| `commit-graph-follow.ts`  | `refs` per project                                  | drops the cached status, `git:refs-updated` to its readers and to users with a thread open |
| `open-checkout-leases.ts` | none of its own                                     | as today, through `thread-git-follow.ts`                                                   |

The two reasons of a thread (its agent, a viewer) are the thread subscriber's business. It holds one subscription while either is true.

Batching moves with the thread subscriber: it collects the notices of one pass (same tick) and sends them in batches.

### D6. A check, not a promise

`fitness:repository-changes` fails when `repository-changes.ts` or `checkout-file-watches.ts` imports the thread event bus, the browser event broker, the service registry or a subscriber, and when `watchRepository` or `watchCheckoutFiles` is called anywhere else in the runtime.

## Risks / Trade-offs

- [A subtle change of order or timing] → The scenario tests (`git-change-scenarios`, `git-watcher-history`, `git-watcher-unavailable`) are not rewritten in the same commit as the code they cover. Only imports may change.
- [A subscription that nobody closes keeps a monitor open] → The `git-watcher` debug log says how many subscriptions a repository has; a test opens and closes every kind and expects no monitor left.

## Migration Plan

Runner only, no stored state. Rolling back is reverting the commit.
