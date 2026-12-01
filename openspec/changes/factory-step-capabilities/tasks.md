# Tasks

## 1. Measure the baseline (D9)

- [x] 1.1 Add `scripts/factory-step-width.ts`: members / optional / callbacks of the three bags, link interfaces, members each step module reaches and reads, lines of `factory-flow-runs-provider.ts` and its glue functions; verify it prints the "Before" table in design D9 on the change's base commit (`e45ed11c8`) and that `bun run lint` passes

## 2. Step 1: the capabilities, and triage and review on them (D1–D6)

- [x] 2.1 Add `engine/factory-step-capabilities/` with the six capability types, `StepCapabilities` and the `NoOptional` compile-time check of D4; verify `bun run typecheck` passes, and that a `?:` member added to any capability fails it (try it, then revert)
- [x] 2.2 Add `from-deps.ts`, building `StepCapabilities` from `FactoryActionProviderDeps` and the `ActionCore`, with each fallback copied from the call site it replaces and named in a comment; `threads.role(role)` builds the role runner over `engine/factory-role-threads.ts` as `roles.ts` does today; verify with a unit test that each `null` (queue, continuation, split, proof, steps, close, busy paths, path hold) appears exactly when the bag member is absent
- [x] 2.3 Make `createRunRoles` take `Pick<StepCapabilities, 'record' | 'threads' | 'issue' | 'pullRequest' | 'coordination'>` instead of `core.deps` / `core.reader`, building `FactoryTriageDeps` and `FactoryReviewerDeps` with the same values; `RoleLinks.enterStage` becomes `record.enterStage`; verify `roles.ts` no longer reads `core.deps` (grep), and `factory-roles-provider`, `factory-triage`, `factory-action-provider`, `factory-journal-resume`, `factory-step-options-provider`, `factory-commands`, `factory-integrate`, the flow-runs and watcher suites pass with no test file edited
- [x] 2.4 Add `engine/factory-step-capabilities/*.ts` to `SPLIT_OUT` in `module-size-limits.test.ts`; verify that test and `fitness:factory-modules` pass with `MODULES` unchanged
- [x] 2.5 Run the script, write the step-1 numbers under "As built" in design.md, update `openwiki/architecture/issue-factory.md` (a step reaches the run through capabilities; roles first) and commit step 1; verify `bun run lint` and `bun run typecheck`

## 3. Step 2a: the other step modules on capabilities (D3, D5)

- [ ] 3.1 `threads.ts` and `pr.ts` take their capabilities; `PullRequestTarget.retarget` becomes `pullRequest.retarget`; verify neither reads `core.deps` and the provider suites pass with no test file edited
- [ ] 3.2 `head.ts`, `approvals.ts` and `proof.ts` take their capabilities (approval reads through `record.current()`, labels through `issue.labels`); verify as in 3.1
- [ ] 3.3 `holds.ts`, `merge.ts` and `factory-action-provider.ts` take their capabilities; `MergeStepLinks.enterStage` becomes `record.enterStage`; `ActionCore` loses `deps` and `reader`; verify `rg "core\.deps|\.reader\b" engine/factory-action-provider` finds nothing and the provider suites pass with no test file edited
- [ ] 3.4 Move `prUrl` from `ActionCore.state` into `pullRequest` (`found(url)`, `ref()`); verify with the `create_pr` and resumed-run tests in `factory-action-provider.test.ts` and `factory-journal-resume.test.ts`, unedited

## 4. Step 2b: the builder, the fake, the deletions (D7)

- [ ] 4.1 Add `buildStepCapabilities(ctx, attempt)` from `FlowRunsContext` and `RunAttempt`, with `splitDepsFor` becoming the issue builder's split (and `factory-flow-runs-split.ts` calling it); verify with a builder test that every runner call (`launch`, `followUp`, `proof`, `steps`, `stopThreads`, the cleanups) is made for `scope.userId`, that `queue` is `null` without `integrationFor` and `split` is `null` unless the factory's `tooBig` is `split`
- [ ] 4.2 `createFactoryActionProvider` takes `StepCapabilities` + `flow` + `signal`; `createRunProvider` passes the builder's result; verify the flow-runs and watcher suites pass
- [ ] 4.3 Add `testing.ts` with `fakeStepCapabilities(over)` (per-capability overrides, today's `providerWith` defaults, `enterStage` writing `reviewing` / `merging` as the old fallback) and switch the seven provider test files to it; verify every test that existed before still exists (count per file before and after, in the commit message) and passes
- [ ] 4.4 Delete `FactoryActionProviderDeps`, `from-deps.ts` and its test, and the glue functions of `factory-flow-runs-provider.ts` (`issueDepsOf`, `splitDepsOf`, `approvalDepsOf`, `triageDepsOf`, `reviewDepsOf`, `integrationDepsFor`, `continuationFor`, `proofFor`); verify `rg FactoryActionProviderDeps packages/` finds nothing, `bunx fallow dead-code` reports nothing new, and `bun run lint` passes
- [ ] 4.5 Run the script, write the step-2 numbers under "As built" in design.md (against the D9 targets), update `openwiki/architecture/issue-factory.md` and the factory paragraph of `CLAUDE.md`, and commit step 2; verify `bun run lint`, `bun run typecheck` and the server factory test suites
