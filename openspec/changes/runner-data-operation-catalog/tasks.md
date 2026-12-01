# Tasks

Work in the worktree `../.funny-worktrees/runner-data-operation-catalog` (branched from
`origin/master`), never in the main checkout: editing `packages/runtime` there restarts the local
runner.

## 1. Pin today's behaviour (step 1, before any move)

- [x] 1.1 Add a characterization test of the data scope (D4): a literal table, written from today's `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES` and `NEVER_FROM_SANDBOX_TYPES`, of each of the 76 operations' rule and its answer for a general runner, a dedicated runner out of scope and a sandbox runner on its own and on another thread; verify it passes on unchanged code (`bun test packages/server/src/__tests__/services/data-scope*.test.ts`)
- [x] 1.2 Write a literal sample file in shared (`runner-data-operations/__tests__/samples.ts`, under `__tests__` because it is over the 1500-line source limit): per operation, a runner body, the proto value today's runner map produces and the `data:x` request today's server map produces from it, with and without the proto3-omitted fields; verify with a runtime test (`mapRunnerOperation(body)` equals the value) and a server test (the operations handler hands `execute` the request) that both pass on unchanged code

## 2. The catalog (step 1, D1, D5, D6)

- [ ] 2.1 Move the `google.protobuf.Struct` codec from `server/services/grpc/struct-codec.ts` to `@funny/shared/runner-data-operations/struct-codec.ts`, re-exported from its old path; verify `bun run typecheck` and the server gRPC tests pass with no call site changed
- [ ] 2.2 Add `define.ts` (entry type with required `scope`, `sandbox`, `persistent`, optional `notFound`, `input`, `output`, `toWire`, `fromWire`) and `index.ts` with the compile-time checks of D1 (kind is a proto case, every proto case has an entry, unique names and kinds); verify with a `type-tests` file whose `@ts-expect-error` lines cover an entry without `scope`, an unknown kind and a missing proto case
- [ ] 2.3 Write the 76 entries in their group files, moving each operation's mapping from both adapters into its `toWire` / `fromWire` and its attributes from today's tables; verify with `runner-data-operations.test.ts` in shared that, for every 1.2 sample, `toWire` gives the value, `fromWire` gives the request, and the request parses with its entry's schema
- [ ] 2.4 Add the test that every `fromWire` setting a user id takes it from the principal argument, with a value that carries a different `userId`; verify it fails if one entry reads `value.userId`

## 3. Both adapters read the catalog (step 1, D2, D3)

- [ ] 3.1 Runtime: replace `RUNNER_OPERATION_EVENT_TYPES`, `persistentMutations`, `OPERATION_MAPPINGS`, the per-kind cases of `normalizeRunnerOperationValue` and `missingOperationResult`'s kind list with the catalog; type `RemoteDataTransport.request` and `sendRemoteData` by `DataOperationName`; verify the runtime gRPC tests (`grpc-operations-*.test.ts`, `grpc-team-transport`) pass and `bun check -p packages/runtime/tsconfig.json` is clean
- [ ] 3.2 Server: replace `OPERATION_KINDS`, `PERSISTENT_MUTATIONS`, `LEGACY_MAPPERS` and the lookup sets in `grpc/operations-handler.ts` with the catalog; verify `grpc-operations-legacy-mapping.test.ts` (unknown and prototype-named operations, lookups, proto3 defaults) and the production fixture tests pass
- [ ] 3.3 Type the handler table (`DataOperationHandlers`, sub-tables `satisfies Partial<…>`, assembly `satisfies DataOperationHandlers`) and each handler's return by its entry's `output`; verify `bun run typecheck` and that removing one handler or adding an unknown key fails it
- [ ] 3.4 Delete the per-operation tables of the two mapping tests and the runner's "maps every declared application operation to exactly one protobuf field" (decision 8), keeping their focused cases; verify the round trip of 1.2 still covers every operation (its test counts 76)

## 4. Scope rules derived (step 1, D4)

- [ ] 4.1 Derive `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES` and `NEVER_FROM_SANDBOX_TYPES` from the catalog; key `INDIRECT_THREAD_REFS`, `isProjectlessWork`, `touchesGithubSecret` and the `data-ownership.ts` maps by `DataOperationName`; verify the 1.1 characterization, `data-scope.test.ts`, `data-scope-characterization.test.ts`, `data-ownership.test.ts` and `data-handler.test.ts` pass unchanged
- [ ] 4.2 Make the list filters a `Record<ListOperationName, Filter>`; verify typecheck fails when an entry with `scope: 'list'` has no filter, and the list tests pass
- [ ] 4.3 Delete the source scan in `data-scope.test.ts` ("every data:* type handled by data-handler has a scope rule"); verify `bun run lint` and `bun run typecheck`
- [ ] 4.4 Update `CLAUDE.md` ("Project ↔ runner binding": every `data:*` operation is declared in `@funny/shared/runner-data-operations` with its scope rule; the GitHub App section's `SANDBOX_ONLY_TYPES`) and `openwiki` (runner data channel: where an operation is declared, how to add one); commit step 1 with the measured line counts before and after in the message; verify `bun run lint`, `bun run typecheck` and the affected runtime and server suites

## 5. Inputs checked before they run (step 2, D7)

- [ ] 5.1 For each entry, check that every field its guards (`data-ownership.ts`, `data-scope.ts`) and its handler read is in its schema; fold the handlers' own `.catch` refinements into the schema where they are the same check; verify the 1.2 samples still parse
- [ ] 5.2 Parse with the entry's schema in `grpc/operations-handler.ts` after `fromWire` and before the idempotency check, answering `INVALID_ARGUMENT` (not retryable) and logging the operation and the issue paths without values; verify with a test per operation group that a malformed request gets `INVALID_ARGUMENT`, never reaches `execute`, and leaves no idempotency record, and that the next request on the stream is served
- [ ] 5.3 Pass the parsed request to `handleDataMessageWithAck`, the guards and the handlers; replace `ctx.data: any` with the typed `ctx.input`; verify `bun run typecheck`, the data-handler, ownership, scope and handler tests, and a test that the guards and the handler receive the same object
- [ ] 5.4 Verify a runner of the same commit drives a thread end to end against the server (agent start, messages, tool calls, queue, a permission request, a watcher, an activity) with no `INVALID_ARGUMENT` in the logs, using the gRPC production fixture tests (`runner-grpc-production-fixture`) and one local run
- [ ] 5.5 Update `openwiki` (inputs are checked before guards; how a malformed request is answered) and commit step 2; verify `bun run lint`, `bun run typecheck` and the affected runtime and server suites
