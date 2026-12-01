# Design

## Decisions confirmed

The owner asked the implementer to take these decisions (2026-11-30). All eight stand as written
below; what implementing them changed is listed under "Changed while applying".

1. **The catalog lives in `@funny/shared`, mappers included** (D1, D3). Both directions of each
   operation's mapping (runner body → proto value, proto value → server request) sit in its entry,
   so the name is written once. The server's direction injects the caller's user id; it runs only
   in the server process, with the principal from the authenticated gRPC call, so the runner
   holding the same code changes nothing. The pure `google.protobuf.Struct` codec moves from
   `server/services/grpc/struct-codec.ts` to shared (re-exported where it is used today).
2. **The scope rule, the sandbox rule and the persistent-mutation flag are catalog fields; the
   database-backed policy stays on the server** (D4). `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES`
   and `NEVER_FROM_SANDBOX_TYPES` keep their names and are derived. The indirect thread references,
   `touchesGithubSecret`, the list filters (`data-scope.ts`) and the ownership checks
   (`data-ownership.ts`) stay where they are, keyed by the catalog's name type, so a misspelled
   name does not compile. The order of the guards does not change.
3. **A `list` operation must have a response filter** (D4). The filters become a
   `Record<ListOperationName, …>`, so a new `list` operation without a filter does not compile.
   Today an unmatched type falls to `default: return response` and is returned unfiltered; all
   seven `list` operations have a filter, so nothing changes now.
4. **Step 1 types handler outputs; runner callers get typed names, not typed outcomes** (D5).
   Each entry declares the output its handler returns, and the handler table is checked against
   it. On the runner, `sendRemoteData` takes a catalog name (a typo does not compile) and still
   resolves `any`: what a runner receives is the output after the wire mapping (dates as strings,
   absent fields dropped, the thread and message-page reshaping), and typing that is a separate
   change. Listed under Open Questions.
5. **The schema describes the request the handler reads, not the runner body** (D6). It is the
   server-side `data:x` message (`{ type, threadId, payload: {…} }`), with the fields proto3 omits
   at their default made optional or defaulted as today's mappers do. The runner body is a type
   declared next to it; the round-trip test ties the two.
6. **Step 2 validates before the idempotency store, the guards and the handler, and refuses**
   (D7). No log-only phase first: the protocol does not change, so a request of the same release
   matches unless the schema is wrong, and the step 1 round-trip tests already parse every entry's
   request with its schema. A refused request answers `INVALID_ARGUMENT` (not retryable) and, for a
   persistent mutation, the runner drops it from its outbox, as it does with any failed write.
7. **Schemas strip unknown fields, and guards and handler read the parsed request** (D7). Every
   field a guard or handler reads today is in its schema (checked per entry in 2.1). Stripping
   cannot widen access: a field a guard no longer sees is a field no handler reads.
8. **Which tests go** (D8). Deleted: the source scan in `data-scope.test.ts` ("every data:* type
   handled by data-handler has a scope rule") and the runner's "maps every declared application
   operation to exactly one protobuf field". The two per-operation mapping tables (runtime
   `grpc-operations-adapter.test.ts` "maps each application operation…", server
   `grpc-operations-legacy-mapping.test.ts` "maps every operation kind…") become one round-trip
   test over the catalog; their focused cases (proto3 defaults, the watcher due time, factory
   tools without a user, unknown and prototype-named operations, lookups) stay.

### Changed while applying

- **An entry writes its name once.** `input` describes the request's fields without `type`, and
  `fromWire` returns those fields; `toDataRequest` adds `type: entry.name`. The example in D1 shows
  the earlier form.
- **No per-operation runner body type** (decision 5 said one would sit next to the schema).
  `toWire` keeps today's signature, `(input, payload)` over the caller's body as protobuf JSON, so
  each mapper is today's mapper moved, and the samples pin it. Typing 76 bodies means typing every
  runner caller; it belongs with the typed runner outcomes (Open Questions).
- **`wireFields`, a third mapper on four entries.** `insertMessage` and the three permission-rule
  operations limit the value to the message's fields on EVERY send, a replayed outbox row
  included (a row written before the limit existed still carries `images` or `userId`). That is
  not `toWire`, which reads a caller's body, so the entry has an optional `wireFields`.
- **The samples have a fourth form, `received`,** and live in `__tests__/samples.ts` (the file is
  over the 1500-line source limit, which skips `__tests__`). `received` is the value after the real
  protobuf encoding and proto-loader decoding: fields at their proto3 default are gone, a `Struct`
  is in wire form, and a present `optional` field brings a `_field: 'field'` marker (proto-loader
  with `oneofs: true`). Those markers reach the handlers today, inside the payloads built from the
  whole value; the samples record it and step 2's schemas drop them.
- **How a proto3 string is read** (D6, enforced in step 2). `id`: a string the operation cannot
  work without (the row a write targets, the thread a command runs for), refused when absent or
  empty. `text`: any other non-`optional` string, read as `''` when proto3 dropped it. Lookups use
  `text`, so `get_project` for a scratch thread's empty project id still answers "none" instead
  of becoming an error.
- **Step 2 leaves `Struct` contents undescribed.** `struct` checks that the field is a record of
  JSON values. A handler that stores one (thread, watcher, job and queue rows, a pending
  permission request) passes it to the repository's type with a SAFETY note, as it stored it
  unchecked before. Describing those rows is a follow-up (Open Questions).
- **Step 2 keeps the handlers' own tolerant parsers** (`runnerThreadUpdatesSchema`,
  `liveActivityIdsSchema`, the `isString` / `isNumber` reads). Task 5.1 asked to fold them into
  the schemas where they are the same check; they are not the same: each one turns a wrong value
  into "nothing to do", and the schema refuses it. `handleDataMessageWithAck` is also called
  without the gRPC handler (its tests), so the handlers stay defensive. Folding them is cleanup
  with no behaviour to gain.
- **What the check changes for a request that worked before.** An empty non-`optional` string
  used to reach the handler as `undefined` (proto3 drops it); it now arrives as `''`. For
  `update_message`, `update_tool_call_output`, `update_queued_message`, `insert_tool_call`,
  `insert_comment` and `find_tool_call` that means an empty content, output or input is written or
  matched as empty instead of as a missing value. No other accepted request changes: the samples
  test in the server lists these cases literally (`EMPTY_STRINGS_RESTORED`).
- **Task 5.4's local run was not done.** An agent must not start the dev servers. In its place,
  `grpc-production-adapters.test.ts` sends every sample body of the 76 operations through the real
  runner transport, the real protobuf encoding and the server's check, and none is refused. A
  thread driven end to end on a real server and runner is still worth doing after the deploy.
- **The not-found rule stays keyed by response type** on the server (the sets are built from the
  entries' `notFound`), so the answer for a given result is exactly today's.

## Context

See proposal.md for the motivation and the measurement. How a data operation travels today:

```mermaid
sequenceDiagram
  participant C as runner caller
  participant A as runtime grpc-operations-adapter
  participant H as server grpc/operations-handler
  participant G as data-handler (ownership, scope)
  participant D as data-message-handlers
  C->>A: sendRemoteData('data:x', body)
  Note over A: OPERATION_MAPPINGS['data:x'] → [kind, toValue]<br/>persistentMutations.has(kind) → outbox
  A->>H: OperationsRequest { [kind]: value }
  Note over H: OPERATION_KINDS, LEGACY_MAPPERS[kind] → { type: 'data:x', … }<br/>PERSISTENT_MUTATIONS → idempotency store
  H->>G: handleDataMessageWithAck(data: any)
  Note over G: assertDataOwnership, assertRunnerDataScope (DATA_SCOPE_RULES)
  G->>D: DATA_MESSAGE_HANDLERS['data:x'](ctx: { data: any })
  D-->>H: any → success() sniffs the shape → OperationSuccess case
  H-->>A: OperationsResponse
  Note over A: mapRunnerOperationOutcome, missingOperationResult(kind)
```

Facts that shape the design:

- There are 76 operations, 76 proto oneof cases (`OperationsRequest.operation`, tags 10–16 and
  30–98), 76 handlers (57 in `data-message-handlers.ts`, 14 in `-watchers-jobs.ts`, 5 in
  `-automations.ts`) and 76 scope rules. The Buf-generated `OperationsRequest` in
  `@funny/shared/runner-v2/operations` types the oneof case names.
- The persistent-mutation set (30 kinds) is copied verbatim on both sides; the outbox stores
  `operationKind` and the proto value, and the server's idempotency store hashes `request[kind]`.
  Neither changes if the derived kind and value are the same.
- The runner and server maps are inverses except where the server adds what the runner may not
  choose: the caller's user id (`principalScoped`, `principalPayload`, `principalRulePayload`,
  `createThread`, `createProject`, `resolveProjectPath`, …) and proto3 defaults (`content ?? ''`,
  `active ?? []`).
- Several lists are per operation but not by name: the not-found lookups (runtime
  `missingOperationResult`, server `THREAD_LOOKUP_RESPONSES` / `TOOL_CALL_LOOKUP_RESPONSES`) and
  `success()`, which picks the `OperationSuccess` case by sniffing the result (`messageId`,
  `toolCallId`, `commentId`, `deletedCount`, the `type` prefix).

## Goals / Non-Goals

**Goals:**

- One entry per operation; the runner map, the server map, the persistent-mutation sets, the
  not-found lookups, the handler table's type and the scope rules derived from it.
- An operation without a scope rule, a handler, or a proto field does not compile; a proto field
  without an entry does not compile; a `list` operation without a filter does not compile.
- Step 1 changes neither the wire nor who may ask what. Step 2 adds only the input check.

**Non-Goals:**

- Changing `operations.proto`, the `data:x` message shapes the handlers read, or retiring the
  "legacy" `data:x` form in favour of handlers on proto messages.
- Moving the ownership checks or the indirect thread references into the catalog: they query the
  database and stay server code.
- Replacing `success()`'s sniffing with a declared result case (D5 explains why it stays).
- Typed outcomes on the runner side (decision 4).
- Events (`EventsRequest`), the tunnel, terminal and control streams.

## Decisions

### D1. Where the catalog lives and what an entry holds

`packages/shared/src/runner-data-operations/`, exported as `@funny/shared/runner-data-operations`:

```
runner-data-operations/
  define.ts          defineDataOperation, the entry type, derived types
  struct-codec.ts    google.protobuf.Struct encode/decode (moved from server)
  wire.ts            proto3 JSON normalization helpers shared by the mappers
  threads.ts messages.ts projects.ts queue.ts profile.ts permissions.ts
  watchers-jobs.ts activities.ts factory.ts automations.ts   entries by group
  index.ts           DATA_OPERATIONS, by-name and by-kind lookups
```

An entry:

```ts
export const getStartupCommand = defineDataOperation({
  name: 'data:get_startup_command',
  kind: 'getStartupCommand', // OperationsRequest oneof case, checked against Buf types
  scope: 'refs', // 'refs' | 'projectless' | 'user' | 'list', required
  sandbox: 'allowed', // 'allowed' (scope rule applies) | 'only' | 'never'
  persistent: false, // needs an idempotency key and the outbox
  notFound: undefined, // 'thread' | 'toolCall' when an empty lookup is NOT_FOUND
  input: z.object({
    type: z.literal('data:get_startup_command'),
    cmdId: z.string(),
    projectId: z.string(),
  }),
  output: type<{ type: 'data:get_startup_command_response'; command: StartupCommand | null }>(),
  toWire: (body: { cmdId: string; projectId: string }) => ({
    commandId: body.cmdId,
    projectId: body.projectId,
  }),
  fromWire: (value) => ({
    type: 'data:get_startup_command',
    cmdId: value.commandId,
    projectId: value.projectId,
  }),
});
```

`fromWire` receives `(value, principalUserId)`; only entries whose server request carries the
caller's user id read the second argument. `index.ts` builds `DATA_OPERATIONS` from the group
files and two lookups. Three compile-time checks sit in `index.ts`:

- every entry's `kind` is a case of `OperationsRequest['operation']['case']`;
- every case has an entry (`Exclude<ProtoCase, CatalogKind>` must be `never`);
- names and kinds are unique (the by-name and by-kind records are built from a union keyed by
  each, and a duplicate makes the key type collide; a load-time assertion backs it up).

Alternative: keep the mappers on each side and only share names and attributes. Rejected: each
side would still list all 76 names as keys of its mapper table; compiled, but still written three
times, and the two halves of one mapping would stay in two packages.

Alternative: generate the catalog from `operations.proto` annotations. Rejected: the scope rule
and the legacy request shape are not proto concepts, and a generator adds a build step for a list
that changes a few times a month.

### D2. The runner side

`grpc-operations-adapter.ts` keeps `GrpcOperationsAdapter` (pending operations, deadlines,
outbox, replay, `receive`, `shutdown`) and the protobuf JSON normalization it applies to every
value (`normalizeProtobufJson`, lone surrogates). It loses `RUNNER_OPERATION_EVENT_TYPES`,
`persistentMutations`, `OPERATION_MAPPINGS`, the per-kind cases of
`normalizeRunnerOperationValue` (they become the entries' `toWire`) and `missingOperationResult`'s
kind list (from `notFound`). `RunnerOperationEventType` becomes the catalog's
`DataOperationName`. `RemoteDataTransport.request` and `sendRemoteData` take a
`DataOperationName`. Expected size: about 300 lines, the transport measured in the proposal.

The `insertMessage` and permission-rule normalizations (field projection after normalizing)
become those entries' `toWire`; `operationPayload` ("most bodies carry their fields under
`payload`") becomes a helper the entries call, so the value each entry produces is byte-for-byte
today's.

### D3. The server side

`grpc/operations-handler.ts` keeps the stream handling (correlation id, session epoch, deadline,
pending limit, idempotency, cancellation, failure codes, observability) and `success()`. It loses
`OPERATION_KINDS`, `PERSISTENT_MUTATIONS`, `LEGACY_MAPPERS` and its helpers, and the lookup sets
(from `notFound`). `requestKind` reads the by-kind lookup with `Object.hasOwn`, so a
prototype-named operation is still refused.

The handler table is typed `DataOperationHandlers = { [N in DataOperationName]:
DataOperationHandler<N> }`. The three handler files export `satisfies Partial<DataOperationHandlers>`
literals (an unknown key fails at the literal), and `data-message-handlers.ts` assembles them with
`satisfies DataOperationHandlers` (a missing handler fails). `DataMessageContext.data` stays
`any` in step 1 and becomes the entry's parsed input in step 2; the return type is the entry's
`output` from step 1.

### D4. Scope rules derived; database policy keyed by name

In `data-scope.ts`:

- `DATA_SCOPE_RULES` is built from the entries' `scope`; `SANDBOX_ONLY_TYPES` from
  `sandbox: 'only'` (`data:get_github_app_token`); `NEVER_FROM_SANDBOX_TYPES` from
  `sandbox: 'never'` (the four factory and five automation operations). `assertRunnerDataScope`
  keeps its fail-closed lookup (`Object.hasOwn`), its order and its reasons.
- `INDIRECT_THREAD_REFS` becomes a `ReadonlyMap<DataOperationName, IndirectThreadRef>` and
  `isProjectlessWork` / `touchesGithubSecret` compare against typed names.
- `filterDataResponse` takes its filters from a `Record<ListOperationName, Filter>`, where
  `ListOperationName` is the names whose entry has `scope: 'list'`.

`data-ownership.ts` keys `ROW_INSERT_TYPES`, `THREAD_REQUIRED_TYPES`, `PRE_PROJECT_TYPE_CHECKS`
and `POST_PROJECT_TYPE_CHECKS` by `DataOperationName`. Nothing else in it changes.

A characterization test, written first, pins today's decision for every operation: rule, sandbox
answer for own thread and other thread, and (for `list`) the filter applied. It passes before and
after the derivation. Its table is generated from today's `DATA_SCOPE_RULES` and the two sandbox
sets, written out literally, so the derivation cannot rewrite its own expectation.

### D5. Outputs and the response encoding

Each entry declares its handler's output type (`type<…>()`, a type-only marker). Many handlers
return a `data:x_response` record today; the types are written from what they return, without
changing a value. `success()` keeps choosing the `OperationSuccess` case from the result's shape:
replacing it with a declared case is a wire decision for each of 76 operations with no defect to
fix, so it stays out (Non-Goals). The not-found lookups move to `notFound` because they are a
per-name list.

### D6. Input schemas

The schema describes the `data:x` request the handler reads, as `fromWire` builds it, so it is the
contract between the guards, the handler and the wire:

- Fields that proto3 omits at their default are optional, or defaulted where `fromWire` defaults
  them today (`content: ''`, `active: []`).
- Struct fields (`updates`, `patch`, `row`, `permission`, `thread`, `message`, `activity`, `data`)
  are `z.record(z.string(), z.json())`, or the narrower schema a handler already applies
  (`runnerThreadUpdatesSchema`, `liveActivityIdsSchema`).
- The user id the server injects is `z.string().nullable()`: it comes from the principal, never
  from the runner.

The handlers that parse today keep their own refinements (`.catch(...)` fallbacks such as
`runnerThreadUpdatesSchema`) until step 2 moves them into the entry schema where they are the same
check.

### D7. Step 2: check, then guard, then run

In `grpc/operations-handler.ts`, right after `fromWire` and before the idempotency check:

```
fromWire → entry.input.safeParse
  fail → INVALID_ARGUMENT "operation request does not match <name>", not retryable
  ok   → idempotency (unchanged key and hash: the wire value) → handleDataMessageWithAck(parsed)
```

The idempotency store still hashes the wire value, so a retry of a request accepted before the
upgrade matches its stored outcome. `handleDataMessageWithAck`, `assertDataOwnership`,
`assertRunnerDataScope` and the handler receive the same parsed object. Handlers read
`ctx.input` (typed `z.output` of the schema); `ctx.data` goes away.

An invalid request is logged with the operation name and the zod issue paths (never values: a
request can carry message content or secrets) and counted by `observeRunnerGrpc` like any other
failure.

Alternative: validate inside `handleDataMessageWithAck`. Rejected: the idempotency record would
already exist, and a malformed persistent mutation would store a failure outcome under its key.

### D8. Tests

- Step 1 starts with a literal sample file in shared: per operation, a runner body, the proto
  value and the `data:x` request today's two maps produce. A runtime test and a server test check
  the current maps against it; once the catalog exists, `runner-data-operations.test.ts` in
  shared checks every entry's `toWire` and `fromWire` against the same samples and parses each
  request with the entry's schema. The samples are written before the maps move, so the move
  cannot rewrite its own expectation.
- Step 1 keeps every focused case of the runtime and server mapping tests; their per-operation
  tables are deleted once the round trip covers them (decision 8).
- Step 2 adds, per operation group, a malformed-request case through the operations handler
  (missing required field → `INVALID_ARGUMENT`, no execute, no idempotency record) and one test
  that the guards see the parsed object.

## Risks / Trade-offs

- **A schema stricter than what a runner sends breaks that path in production** → the round trip
  of step 1 parses every entry's request with its schema before step 2 enforces it, the samples
  include the proto3-omitted variants, and step 2 deploys server and runner from the same commit.
  A schema that is wrong fails one operation with `INVALID_ARGUMENT` and a log naming it, not the
  stream.
- **A derived scope table that differs from today's silently changes access** → the
  characterization table of D4 is literal, written from the current tables before the
  derivation, and is the gate for 1.x.
- **Shared now holds the server's request mapping, including where the user id goes** → the
  runner cannot reach the server's copy; the principal is an argument supplied by the server from
  the authenticated call, never read from the value. A test asserts that every `fromWire` that
  sets a user id sets it from the argument, with a value carrying a different `userId`.
- **The catalog is a long file set (≈ 76 entries)** → split by group (D1); the per-operation
  lines removed from the two adapters, the scope table and the two mapping tests are about the
  same count, so the repository does not grow, and an operation is read in one place.
- **Outbox rows written by an older runner** → same kind and value, replayed unchanged.

## Migration Plan

Step 1 ships server and runner together (one commit, no wire change, so either order is safe).
Step 2 needs the server first only in theory: the runner sends the same requests, so the order
does not matter; deploy both from the same commit anyway. Rollback is a revert; no data is written
in a new shape.

## Open Questions

- The fields of the `Struct` payloads (thread row, watcher and job rows, queue entry, pending
  permission request, profile updates, activity) are checked as records only. A schema per row,
  shared with the repository's type, would remove the casts the handlers carry.
- Typed runner outcomes (`sendRemoteData` resolving the output after the wire mapping), and with
  them, a declared `OperationSuccess` case instead of `success()`'s sniffing. A follow-up change,
  once step 2 is on master.
- Whether the ownership checks (`data-ownership.ts`) should become a per-entry reference
  declaration ("this operation references a thread through `payload.messageId`"), shared with
  `INDIRECT_THREAD_REFS`. Both lists describe the same references twice today.
