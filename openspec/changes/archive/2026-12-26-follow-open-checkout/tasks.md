# Tasks

## 1. Native and core

- [x] 1.1 `monitorCheckoutFiles` in `packages/native-git`: ignore-aware coverage, ignored files filtered, folder limit; bindings declared.
- [x] 1.2 `watchCheckoutFiles` in `@funny/core/git`; verified by a test on a temporary repository (edit, new file, ignored file and folder, limit, close).

## 2. Runner

- [x] 2.1 `checkout-file-watches.ts`: shared per checkout, 8 at most, throttled; verified by unit tests.
- [x] 2.2 `git-watcher-service.ts`: agent and viewers as independent reasons; history told to viewers; project status cache dropped; verified by the scenario tests.
- [x] 2.3 `open-checkout-leases.ts` and `POST /api/git/:threadId/follow`; verified by unit and route tests.
- [x] 2.4 The graph log answers `followed`.

## 3. Client

- [x] 3.1 `useFollowOpenCheckout` in the thread conversation, with a predicate in `thread-variant.ts`; verified by a hook test.
- [x] 3.2 Focus refresh and the poll in Changes and History; verified by hook tests.
- [x] 3.3 `git:refs-updated` with `history` refreshes the list's status, throttled; verified by the dispatch tests.

## 4. Scenarios, one test per row

- [x] 4.1 External commit, branch, tag, stash; burst; reconnect; agent edits; external `git add` on an active and an idle thread; unstaged edit on an active and an idle thread; status of idle threads in the list; no native module.

## 5. Integration

- [x] 5.1 Docs: openwiki agent-execution, standalone-binaries, railway-deploy.
- [x] 5.2 `bun run lint` and `bun run typecheck` pass.
- [x] 5.3 Checked in an isolated instance: edit, stage and commit from a terminal with an idle thread open.
