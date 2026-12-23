# Tasks

## 1. Provider

- [x] 1.1 Add the `full` error to the provider contract, and map InstaBox's `concurrency_limit`. Verify with the contract suite: full, billing and rate limit are three errors.
- [x] 1.2 Give the fake provider a ceiling and a start pace. Verify it refuses like InstaBox.

## 2. Gate

- [x] 2.1 Add the capacity tables (SQLite and PostgreSQL) and their one writer. Verify two processes claiming the last place.
- [x] 2.2 Add the `queued` state to the sandbox machine. Verify its transitions and a restart while queued.
- [x] 2.3 Put creates and wakes behind the gate, keeping the message of a wake. Verify 30 threads on a ceiling of 10 all finish.
- [x] 2.4 Add the maximum of machines to the connection and wait on a refusal below it. Verify a maximum above the plan fails no thread.
- [x] 2.5 Add the order and the reserve. Verify a review goes before a new run, and that a full connection of implementers still merges.
- [x] 2.6 Stop idle machines while work waits. Verify a working agent is never stopped and a copy is made first.
- [x] 2.7 Add the pace. Verify 200 starts at 50 per minute with no failure.

## 3. Scale

- [ ] 3.1 Make the PostgreSQL pool size a setting. Verify the default is unchanged.
- [ ] 3.2 Write the load test of D8. Verify it at 20 first.
- [ ] 3.3 Run it at 100, 200 and 500, fix what fails and record the results in the guide.

## 4. Factory

- [ ] 4.1 Accept more than 20 for a factory in sandboxes, in the settings, the API and `.funny/factory.yaml`, with one function for the effective number. Verify a factory on a computer runs at most 20.
- [ ] 4.2 Admit from the connection's room, with a wait reason of its own. Verify with the admission tests.

## 5. Interface and close

- [ ] 5.1 Show the connection's maximum, use and waiting threads in Preferences > Sandboxes, the higher maximum in the factory settings, and the wait on cards. Verify with component tests.
- [ ] 5.2 Update `CLAUDE.md`, openwiki and the factory guide, with the provider's spend cap.
- [ ] 5.3 Run `bun run lint`, `bun run typecheck` and the affected tests.
- [ ] 5.4 With the owner's approval of the cost, run a real factory at 20, then 50, then the plan's limit, and record failures, waits and price.
