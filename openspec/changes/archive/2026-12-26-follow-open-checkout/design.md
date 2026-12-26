# Design

## D1. The request to follow is a lease

`POST /api/git/:threadId/follow` with `{ viewerId, open }`. The runner keeps, per thread, the viewers and when each one's lease ends (90 s; renewed every 30 s, so two renewals can be lost). `viewerId` is one per mounted conversation: a thread open in two tabs is followed until both are gone. A lease that only expired would hold a watch for 90 s per thread the user clicks through, so closing sends `open: false`.

The timer runs only while the document is visible. A hidden tab's leases end; becoming visible renews at once and the focus refresh reads what was missed. When the connection or the runner comes back, the hook renews and reads the status again, since the runner's leases are in memory.

A thread in the watcher now has two independent reasons to be there, its agent and its viewers. It is dropped when it has neither, so `agent:completed` no longer ends the watch of a thread on screen. Deleting the thread drops both.

The route is owner-only (the server's rule for every `/api/git/:id/*` that is not a listed read). The steer allow-list does not change.

## D2. Unstaged edits: gitoxide's ignore-aware coverage

gix 0.91 can watch a checkout's folders and skip the fully ignored ones (`WorktreeCoverage::IgnoreAware`). It reports single ignored files, so the native module checks each path: a tracked path counts, an ignored one does not. Without that, a log file rewritten in the root would compute the status forever.

It is a second monitor (`metadata: false`), not an option of the first: gitoxide fixes options for a monitor's life, and this one comes and goes with the lease. Each has its own thread. The shared monitor thread holds a lock during a pass, `close()` takes that lock on the JS thread, and the first pass here walks the whole checkout.

Bounds, since Linux needs one inotify watch per folder:

- 8192 folders per checkout. Folders of tracked files are counted from the index before registering anything; the real registrations are counted after, for untracked folders. funny's own repository has about 1000.
- 8 checkouts per runner.

Over a limit, or on a failure to register, the file watch of that checkout stops and is logged once; the rest goes on.

Changes are reported at most once every 3 s per checkout, the first one after 300 ms. It is a throttle, not a debounce: a process that never stops writing must not hide its changes.

Rejected: `fs.watch` recursive (watches `node_modules`), and polling `git status` on the runner for every open checkout (a full scan each time).

## D3. Safety net

- **Focus.** `useRefreshOnFocus` also listens to the window's `focus`. A tab that becomes visible fires both, so a refresh within 1 s of another is skipped.
- **Poll.** Every 45 s, only while the document and Changes or History are visible. It reads the status. Changes loads its diff again only when the counts moved: reloading it blindly would throw away the diff being read every 45 s.
- **History without a monitor.** The graph log answers `followed: false` when the runner cannot follow the repository. Only then does the poll reload the graph, and only while no more than its first page is loaded, because a reload goes back to the first page.

Known gap: on a runner without the native module, an edit that leaves every count equal shows at the next focus, not at the next poll.

## D4. Status of idle threads in the list

`git:refs-updated` with `history` already says that any ref of the project moved. The client now also reads the project's status for the threads on screen, at once and then at most every 10 s, since agents commit in bursts. The runner drops the project's cached status before sending the event, and also sends it to the users with a thread of the project open, whether or not they read the graph.

An event about one thread's graph (`threadId` set) is a pull request badge, not a moved ref, and does not refresh the list.

## D5. The first notice of a monitor counts

gitoxide publishes everything once when a monitor starts. That call used to be dropped, so a commit made in the first quarter of a second was not told until the next change. It is now passed on: the watcher compares the refs with the ones it read before, so nothing is told when nothing moved. A thread registered on a new monitor costs one extra status read.
