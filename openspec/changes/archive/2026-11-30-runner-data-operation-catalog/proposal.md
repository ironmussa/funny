# Proposal

## Why

A runner reaches the server's database through 76 data operations (`data:get_thread`,
`data:insert_message`, …), and each one is written out by hand in up to seven places that only
tests keep in step:

| Where                                                 | What it holds per operation                                                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime/services/grpc-operations-adapter.ts`         | the `data:x` name, the proto field it becomes, how the value is built, whether it is a persistent mutation, whether "not found" is an answer |
| `server/services/grpc/operations-handler.ts`          | the proto field again, the `data:x` message it becomes again, the persistent-mutation set again, the lookups that answer "not found" again   |
| `server/services/data-message-handlers*.ts` (3 files) | the handler, keyed by the `data:x` string, taking `data: any` and returning `any`                                                            |
| `server/services/data-scope.ts`                       | `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES`, `NEVER_FROM_SANDBOX_TYPES`, the indirect thread references, the list filters                       |
| `server/services/data-ownership.ts`                   | the per-type ownership checks                                                                                                                |
| `protocol/runner/v2/operations.proto`                 | the message and its oneof field                                                                                                              |

The name crosses the wire as a string, becomes a proto field, and becomes the same string again on
the server. The handlers read untyped data (a handful parse their input with zod). Three tests
exist only to keep those lists in step: `data-scope.test.ts` reads the handler files with a regular
expression to check every `data:x` has a scope rule, and the runner and server mapping tests each
walk their own list.

Measured on `origin/master` (49f4cb8fa), the per-operation tables are most of both adapters:

| File                                 | Lines | Per-operation tables                                                                                                           | Transport and generic codec                                               |
| ------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| runtime `grpc-operations-adapter.ts` | 691   | ≈ 390 (57%): name list 80, value mappers 201, persistent set 32, per-kind normalization 41, outcome and not-found by kind ≈ 37 | ≈ 300: adapter class 166, protobuf JSON codec 54, wire types 39           |
| server `grpc/operations-handler.ts`  | 801   | ≈ 405 (51%): kind list 78, request mappers 276, persistent set 32, lookup sets 20                                              | ≈ 395: stream handler 204, wire types 85, result encoding and deadline 63 |

Adding an operation is the change most likely to get one of those places wrong, and the place that
matters most, the scope rule, is checked only by a test that parses source text.

## What Changes

- **Step 1, no change in behaviour or protocol.** One **data operation catalog** in
  `@funny/shared` declares each operation once: its `data:x` name, its proto field, its input
  schema, its output type, its scope rule, whether a sandbox runner may send it, whether it is a
  persistent mutation, and how its value is mapped to and from the wire. From it come:
  - the runner's map (`data:x` → proto field and value) and its persistent-mutation set;
  - the server's map (proto field → `data:x` message) and its persistent-mutation set and
    not-found lookups;
  - the handler table's type: a handler for every operation, no handler for anything else;
  - `DATA_SCOPE_RULES`, `SANDBOX_ONLY_TYPES` and `NEVER_FROM_SANDBOX_TYPES`, with the same values
    as today.
    An entry without a scope rule, a proto field the proto does not have, or a proto field with no
    entry does not compile. Every operation keeps today's rule: who may ask what does not change.
- **Step 2.** The server parses each operation's input with its schema before the ownership and
  scope guards and the handler, and refuses a malformed one with `INVALID_ARGUMENT`. Guards and
  handler read the parsed input. The tests that only keep the lists aligned are deleted, the
  mapping tests become one round trip per catalog entry.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `project-runner-binding`: every data operation declares its scope rule where it is declared, and
  an operation without one is never served (today this is a source-scanning test).
- `runner-grpc-transport`: a data operation whose input does not match its declared shape is
  refused with a typed invalid-argument outcome and never reaches the guards or the handler
  (step 2).

## Impact

- `@funny/shared`: a new `runner-data-operations` entry (catalog, input schemas, output types, the
  wire mappers and the `google.protobuf.Struct` codec they need). Browser-safe, no DB.
- Runtime: `grpc-operations-adapter.ts` keeps its transport (pending operations, outbox,
  deadlines) and takes the mapping from the catalog. `sendRemoteData` and the
  `RemoteDataTransport` take a catalog name and return its typed outcome.
- Server: `grpc/operations-handler.ts` keeps its transport and takes the mapping from the catalog;
  `data-message-handlers*.ts` are typed per operation; `data-scope.ts` derives its rule tables and
  keys its indirect references and list filters by catalog name; `data-ownership.ts` keys its
  checks by catalog name. Rules, guards and their order stay as they are.
- Protocol: none. `operations.proto`, the golden fixtures and the outbox rows a runner already
  holds stay valid.
- Tests: `data-scope.test.ts`'s source scan and the runner's "every operation maps" test go away;
  a round-trip test per entry replaces the two mapping tests' per-operation tables.
- Docs: `CLAUDE.md` ("Project ↔ runner binding", GitHub App section naming `SANDBOX_ONLY_TYPES`)
  and `openwiki` say where an operation is declared.
