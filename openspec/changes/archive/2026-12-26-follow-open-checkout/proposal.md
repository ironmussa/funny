# Proposal

## Why

funny shows git changes made outside it only in some cases. The runner follows a thread's checkout while its agent runs, and a repository's refs once its graph was read. So these stay invisible until the user hides and shows the tab or reloads:

- `git add`, a checkout or a commit made in a terminal on a thread whose agent is stopped;
- a file edited in the user's editor and not staged, even while the agent runs;
- the status in the thread list of idle threads after an outside commit;
- everything, on a runner without the native git module.

"Shows the tab again" does not cover the common layout either: funny and the editor side by side never hide the tab.

## What Changes

- **A thread open on screen is followed.** Its conversation asks the runner to follow its checkout and renews the request every 30 s. A request nobody renews ends after 90 s; closing the thread ends it at once. While it holds, git changes in that checkout are reported whether or not the agent runs.
- **Edits that are not staged are seen**, only for open checkouts: the runner watches the checkout's folders, leaving out the ones git ignores, up to 8 checkouts and 8192 folders each. Above a limit, that checkout keeps the git watch and relies on the safety net.
- **Safety net.** Git status is read again when the window gets the focus, not only when the tab becomes visible, and every 45 s while Changes or History is visible. This works without the native module.
- **Idle threads in the thread list** read their status again after any ref of their project moves.

## Capabilities

### New Capabilities

- `git-change-visibility`: when and how a change made to a checkout, by anyone, reaches the views that show it.

### Modified Capabilities

- None.

## Impact

- `packages/native-git`: `monitorCheckoutFiles`. A binary built before it still works, without unstaged edits.
- `packages/core/git`: `watchCheckoutFiles`.
- `packages/runtime`: `git-watcher-service.ts`, new `checkout-file-watches.ts` and `open-checkout-leases.ts`, route `POST /api/git/:threadId/follow`; the graph log answers `followed`.
- `packages/client`: a hook in the thread conversation, the focus refresh, the poll in Changes and History, the `git:refs-updated` handler.
- `packages/server`: none. The route falls under the owner-only rule for `/api/git/:id/*`.

## Non-goals

- Publishing the `@funny/native-git-*` npm packages.
- Watching the files of checkouts that are not on screen.
- Following a sandbox thread's checkout or a thread shared by someone else: they get the safety net.
- Watching the files of a project shown without a thread: it gets the safety net, and its refs are followed as today.
