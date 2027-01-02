# Tasks

Groups 1 and 2 are usable without the others. The owner tries them before 3 and 4.

## 1. Crew wake

- [x] 1.1 Add `thread_crews` (states seen, wakes left, version) to the SQLite and PostgreSQL schemas and `migrate.ts`. Verify the migration tests.
- [x] 1.2 Extract the claim, delivery and put-back of `factory_run_wakes`, and add the crew store as the table's one writer. Verify two concurrent claims let one win and the factory's wake tests still pass.
- [x] 1.3 Derive events from stored thread states. Verify each event, a child that ends twice, an interrupted child and an archived one.
- [x] 1.4 Deliver on a status write and on a periodic pass: grouped, idle only, not after a stop, urgent without delay. Verify restart, offline runner and two processes.
- [x] 1.5 Bound consecutive wakes, and write the wake from a template. Verify the last notice, that only the owner's follow-up restores them, and that a child's title never appears.
- [x] 1.6 Show the wake in the conversation and in the queue as funny's. Verify with a component test.

## 2. A worktree per child

- [x] 2.1 Default to `worktree` for an orchestrator on the runner and on the server, sending the mode only when named. Verify each path, `local` by name, a scratch thread and a Default thread.
- [x] 2.2 Rewrite the tool's `mode` description and the `[ORCHESTRATOR]` block: worktrees by default, end the turn and wait for the wake instead of polling. Verify the prompt tests.
- [x] 2.3 On an isolated instance, run an orchestrator with several tasks: each child in its own worktree, one wake for nearby endings, no `funny_watch`.

## 3. Notes folder

- [ ] 3.1 Create the folder at the orchestrator's start and remove it with the thread. Verify two threads do not share one.
- [ ] 3.2 Allow `Write` and `Edit` only inside it in the pre-tool hook, with symlinks resolved. Verify the repository, a link, `..`, another thread's folder and a saved "always allow" rule.
- [ ] 3.3 Name the folder in the `[ORCHESTRATOR]` block: keep the plan there and read it after a wake. Verify the prompt tests.
- [ ] 3.4 Let the owner read and edit the notes from the thread. Verify with a component test and that a sharee cannot.

## 4. Rules for the orchestrator's threads

- [ ] 4.1 Add `projects.crew_rules` and its field in the project's settings beside the System Prompt. Verify who may edit it and the size limit.
- [ ] 4.2 Send it in a `[CREW RULES]` block at each start of an orchestrator's child. Verify Claude, Codex and one other provider, a changed rule, the orchestrator itself and an unrelated thread.

## 5. One coordinator

- [ ] 5.1 Tell a Default thread, in the descriptions of `funny_spawn_thread` and `funny_send_to_thread`, to use them only when its owner asks; leave the limit out for an orchestrator. Verify the descriptions of both policies and of an orchestrator's child.
- [ ] 5.2 Show a held message's receiver's orchestrator as a link. Verify with a component test: another sender, the orchestrator itself, a child of a Default thread, and a receiver set to take messages directly.

## 6. Close

- [ ] 6.1 Update the `CLAUDE.md` files, `docs/architecture/state-machines.md` and `openwiki/architecture/agent-execution.md` with each group.
- [x] 6.2 Run `bun run lint`, `bun run typecheck` and the affected tests.
- [ ] 6.3 The owner uses it on real work and records what is missing, before the relation with the factory is designed.
