# Proposal

## Why

The issue factory's four read-only roles (triage, review, spec writer, sentinel) each run the
same thread lifecycle by hand: find a thread this run already started by its title prefix or
launch a new one, wait for it, read its final message, validate the fenced json result (asking
once more when it is invalid), free the role's checkout, and note the thread on the run. The
code is spread over `roles/factory-triage.ts` (1115 lines), `roles/factory-review.ts` (784),
`roles/factory-sentinel.ts` (596) and `roles/factory-spec.ts` (447) with
`roles/factory-spec-host.ts`, and each role carries the lifecycle in its own dependency bag
(`FactoryTriageDeps` 26 members, `FactoryReviewerDeps` 30, `SentinelDeps` 14, `FactorySpecHost`
11). A role thread's identity is its title (`[Factory triage] #N `, `[Factory review] #N <sha8> `,
`[Factory spec] #N `, `[Factory sentinel] <branch> <sha8>`), written in four role files and
matched as literal strings in the test fakes.

That lifecycle is also why `roles` and `engine` are the one declared exception of
`scripts/fitness/check-factory-modules.ts`. Measured on `origin/master` (`b5a46ed81`), `roles`
imports `engine` in **16** statements over 7 files, and `engine` imports `roles` files directly
in **18** statements over 11 files:

| roles → engine import                                                                        | Statements | Why                                   |
| -------------------------------------------------------------------------------------------- | ---------- | ------------------------------------- |
| `ThreadOutcome`, `WaitAfter` (`engine/factory-thread-waits`)                                 | 4          | waiting for a role thread             |
| `FactoryLaunchBody`, `FactoryThreadMode`, `IssueRunScope` (`engine/factory-action-provider`) | 4          | building a role thread's launch       |
| `factory-spec-host.ts`: waits, follow-up, cleanup, `findLaunchedThread`, `launchFor`         | 4          | the spec writer's runner plumbing     |
| `NotifyOutcome` (`engine/factory-flow-runs-support`)                                         | 2          | a push notification's result, unused  |
| `IntegrationScope` (`engine/factory-integrate`)                                              | 1          | what review judges after a base merge |
| `FactoryRunControlError` (`engine/factory-run-control`)                                      | 1          | the spec controls' error              |

Twelve of the sixteen are the role thread lifecycle. The other four are types that live in
`engine` by accident. With both moved, `roles` no longer imports `engine`, and the exception can
go.

## What Changes

- A new factory module, **role runner** (`services/factory/role-runner/`), runs one read-only
  role on a subject (an issue, a pull request's head commit, a red base commit) and answers its
  validated result. It owns the role thread lifecycle: adopt or launch, the read-only launch body
  (`readOnly`, `roleInputs`, the fixed tool list), waiting, reading and validating the result
  with one re-emit request, freeing the checkout, and the thread's identity (its title).
- It reaches threads through one port with two adapters: the runner adapter (threads on the
  enabler's runner, built in `engine`, which already owns waits, follow-ups and cleanups) and a
  fake for tests.
- Each role keeps its prompt, its inputs, its result schema and what it does with the answer.
- **Step 1:** the role runner, and the sentinel moved onto it. No behaviour change.
- **Step 2:** triage, review and the spec writer moved onto it; the role title prefixes written
  in one place; the four type-only imports moved out of `engine`; the `roles ↔ engine`
  exception removed from `MODULES` (`EXCEPTIONS` becomes empty, `roles` no longer lists
  `engine`, and `engine` imports `roles` through its `index.ts` only). No behaviour change.
- Role thread titles stay byte-identical, so a server upgraded mid-run still adopts the threads
  the old one started.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a refactor: what each role does, the threads it starts and their titles, and
when the factory reads their answers do not change (`skip_specs: true`).

## Impact

- Server, `packages/server/src/services/factory/`: new `role-runner/` module; `roles/` files
  shrink and drop their lifecycle dependencies; `roles/factory-role-results.ts` (the result
  parser) moves into `role-runner/`; `roles/factory-spec-host.ts` becomes part of the runner
  adapter in `engine/`; `engine/factory-action-provider/roles.ts` and `engine/factory-watcher.ts`
  build the roles on a role runner.
- `scripts/fitness/check-factory-modules.ts`: `role-runner` added to `MODULES`; in step 2 the
  `roles ↔ engine` exception is deleted.
- Tests: `factory-sentinel`, `factory-triage`, `factory-roles-provider`, `factory-spec` and
  `factory-role-results` move to the fake adapter; the watcher and queue tests match role
  threads through the role runner's title parser instead of literal prefixes.
- Docs: `openwiki/architecture/issue-factory.md` and the factory modules paragraph of
  `CLAUDE.md` (the exception sentence).
- No database, contract, client or runner change.
