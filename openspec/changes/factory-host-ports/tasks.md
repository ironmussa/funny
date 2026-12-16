# Tasks

Every group ends green on its own: `bun run typecheck`, and the factory suites of the
modules it touched, with no assertion changed. A test that needs a changed assertion is a
finding to report, not an edit to make.

## 1. The `host` module

- [x] 1.1 Create `services/factory/host/` with `index.ts` and the host types of design D3 (`CiState`, `FailingCheck`, `PullRequestFile(s)`, `PullRequestComment`, `BranchRules`, `BaseChanges`, `MergeMethod`, `IssueBlocker`, `HostRepoRef`, the two status constants); add `host: { imports: [], db: false, services: [] }` to `MODULES`; verify `bun run fitness:factory-modules` passes and `host/` has no import
- [x] 1.2 Add `HostCallError` (design D5) and, in `github/`, one function that classifies a `GithubCallError` into it; verify with a new table test over every status code and message the current code branches on (rate limit with and without reset time, 404, 403, 409 / 422, 5xx, network error)
- [x] 1.3 Declare `IssueTracker` and `CodeHost` in `host/` (design D2), with `dependencies` and `landing.queue` nullable (D4); verify `bun check -p packages/server/tsconfig.json` passes
- [x] 1.4 Make the `github/` adapter implement both ports (mapping to host types, the existing interfaces kept as aliases for now) and export it from `github/index.ts`; verify the `github/` suites pass unchanged

## 2. Type-only consumers

- [x] 2.1 `test-guard`: import `PullRequestFile(s)` from `host`; verify its suites pass and `rg "@funny/core/github-app" services/factory/test-guard` finds nothing outside tests
- [x] 2.2 `admission`: import `IssueBlocker` from `host` and read blockers through the nullable `dependencies` member; add a test that an absent `dependencies` yields no host blockers; verify the admission suites pass
- [x] 2.3 `flow` and `flow-setup`: replace `GithubCallError` with `HostCallError`, deciding from `kind`; verify their suites pass
- [x] 2.4 `settings`: import `BranchRules` from `host` in `factory-readiness.ts`; verify the settings suites pass

## 3. Landing

- [x] 3.1 Replace `CiState`, `FailingCheck`, `MergeMethod`, `BaseChanges`, `PullRequestFiles` and the two status constants in `landing/` (including `store/factory-batches-store.ts`) with the `host` ones; verify the landing suites pass
- [x] 3.2 Replace `IntegrationProvider` in `factory-merge-queue.ts`, `factory-batch-leader.ts` and `factory-batch-leader-steps.ts` with `Pick<CodeHost, 'landing' | …>`, handling a `null` queue at compile time; verify the merge queue and batch suites pass and that a base requiring the queue still hands the pull request to it (existing test)
- [x] 3.3 Move the "waiting for the host's limit" helpers behind a host-named export (design D5) and use it from `landing`; verify the blocked-CI suites pass

## 4. Lanes and roles

- [x] 4.1 `lanes`: use host types in `factory-lane-sync.ts` and take branch and report reads as `Pick<CodeHost, …>`; verify the lanes suites pass
- [x] 4.2 `roles`: use host `CiState` in `factory-sentinel.ts` and `PullRequestComment` in `factory-pr-comments.ts`; verify the roles suites pass

## 5. Engine and resolution

- [x] 5.1 Add `resolveFactoryHost(factory)` in `engine` returning `{ issues, code }` (design D7) as the only caller of the `github/` constructors; verify with a test that a factory whose enabler lacks repository access gets the same refusal as before (the refusal is still made per call and is covered by the existing access tests of `factory-pull-requests.test.ts`; no new test)
- [x] 5.2 Build the step capabilities from `{ issues, code }` and retype `testProvider`'s flat host; verify the step capability and flow-run suites pass
- [x] 5.3 Replace `FailingCheck`, `IntegrationProvider` and `GithubCallError` in `factory-watcher-parked.ts`, `factory-queue-port.ts`, `factory-queue.ts` and `factory-queue-flows.ts`; verify the engine suites pass

## 6. Guardrail

- [x] 6.1 Remove the old GitHub-named exports and aliases from `github/index.ts`; in `MODULES`, replace `github` with `host` in every module's `imports` except `engine`; verify `bun run fitness:factory-modules` and `bun run typecheck` pass
- [x] 6.2 Add the two checks of design D8 to `check-factory-modules.ts` (a `@funny/core/github-app` import, and a `Github*` identifier, in a non-test factory file outside `github/`), with cases in `check-factory-modules.test.ts` for a violating file, an adapter file and a test file; verify the test passes and that adding such an import to a `landing` file makes `bun run lint` fail
- [x] 6.3 Run `fallow audit --base master` and remove what the change left unused; verify the verdict is not `fail`

## 7. Documentation

- [x] 7.1 Add `IssueTracker`, `CodeHost` and "host" to `GLOSSARY.md`; verify the terms match the names in `host/index.ts`
- [x] 7.2 Write `docs/adr/0003-factory-host-ports.md`: the two ports, and what was left out on purpose (no second adapter or fake, no provider column, "pull request" kept, `Closes #N` stays in the flow's prompts, ports not validated against another host); verify it links to this change
- [x] 7.3 Update the factory modules paragraph of `CLAUDE.md` and `openwiki/architecture/issue-factory.md` (the `host` module, who may import `github`, the new lint checks); verify every path they name exists

## 8. Integration check

- [x] 8.1 Run `bun run lint`, `bun run typecheck` and the whole server test suite; verify all pass and `git diff master --stat -- '*.test.ts'` shows no changed assertion in an existing factory test (imports and types only)
- [ ] 8.2 (not run: needs the test repository, a connected GitHub App and a runner; see the hand-off) On an isolated instance (`bun run dev:instance`), send one issue of the test repository through the factory to a merged pull request; verify the run's steps and gate outcomes match a run from before the change
