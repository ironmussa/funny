# Design

## Context

See proposal.md for the motivation and the numbers.

The proof (`packages/runtime/src/services/regression-proof.ts`) runs the changed test files on
the head twice, then on a checkout of the merge-base into which only the test files and the
changed support files are copied. `runOnBase` classifies each command's outcome with
`inconclusiveBaseFailure`: an exit other than 0 counts as "caught" unless the output matches
`LOAD_ERROR` (`Cannot find module`, `SyntaxError`, …), which makes the whole proof inconclusive.

The plan already holds what the classification needs: `plan.changed` (every file changed between
base and head) and the base checkout's path. Each command's output is cut to its last 4000
characters before it is classified.

A base run of braindog_v3 issue #50, reproduced outside the factory, prints:

```
Error: Cannot find module './historyMonitor' imported from /tmp/…/src/workspace/player/historyMonitor.test.ts
```

So the missing module and its importer are both in the output.

`inconclusiveBaseFailure` has a second caller, `factory-flow-setup-verify.ts`, which checks a
canary test and has no pull request.

## Goals / Non-Goals

**Goals:**

- A test of a module the pull request adds passes the proof on its first attempt.
- No other base failure changes meaning.
- The decision is a pure function of the command output, the changed files and which of them
  exist on the base, tested as a table.

**Non-Goals:**

- A test that imports a new export of an existing module. Under vitest that is a `TypeError` at
  the call, which already counts as a failure; where a runner reports it as a `SyntaxError` it
  stays inconclusive.
- Reading the test's imports statically.
- Changing the head phase, the retry count, or what the reviewer checks.

## Decisions

### D1. What counts: a missing module that the pull request adds and the base lacks

A command's base failure is "a missing new module" when all of these hold:

1. Its output reports at least one missing module in a form D2 can read.
2. Every missing module it reports resolves to a file in `plan.changed` that does not exist in
   the base checkout.
3. With those reports removed, the output no longer matches `LOAD_ERROR`.

Then the command counts as caught, like an assertion failure. Anything else keeps today's
answer.

"In `plan.changed` and absent from the base checkout" is how "added" is decided. It needs no
second git call, and a file a support glob copied onto the base exists there, so it is never
mistaken for a missing module.

Alternative considered: accept any load failure when the pull request adds source files. It
would accept a syntax error or a missing dependency as proof, so it was rejected.

Alternative considered: only change the prompt. The agents would keep writing tests that load a
module dynamically to satisfy the proof, which is the worse test this change is about.

### D2. Reading the missing module from the output

Runners print the specifier and, usually, the importer:

| Runner         | Form                                           |
| -------------- | ---------------------------------------------- |
| vitest, Node   | `Cannot find module 'X' imported from Y`       |
| bun test, jest | `Cannot find module 'X' from 'Y'`              |
| vite transform | `Failed to resolve import "X" from "Y"`        |
| Node (ESM)     | `Cannot find module '/abs/path'` (no importer) |

One pure function returns `{ specifier, importer? }` for each report. Resolution to a
repository path:

- **Relative** (`./x`, `../x`): against the importer's directory, the importer made relative to
  the checkout (or to the rule's `cwd` when the runner prints it relative). Without an importer
  it does not resolve.
- **Absolute**: made relative to the checkout.
- **Alias** (`@/x`, `~/x`): the part after the prefix must end a changed file's path at a `/`
  boundary. funny's own client tests import through `@/`.
- **Anything else** (a package name): does not resolve.

A resolved path matches a changed file when it equals it, equals it without its extension
(`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.json`), or names its directory
(`x` for `x/index.ts`).

A report that does not resolve fails condition 2, so the proof stays inconclusive. The error is
always toward today's behaviour.

Alternative considered: parse the test file's imports and compare them with the added files. It
would say what the test imports, not why the run failed, and needs a parser per language.

### D3. The classification takes its context as an argument

`inconclusiveBaseFailure(outcome, context?)` gains an optional context: the changed files, the
rule's `cwd`, the checkout path and a function that says whether a path exists on the base.
`runOnBase` passes it. `factory-flow-setup-verify.ts` passes none and behaves as today.

### D4. The finding names the module

When the base is inconclusive for a missing module D2 could read, the finding ends with the
module instead of the generic text, for example:
`… (the test imports './helpers', which the base commit does not have and the pull request does not add)`.

The retry follow-up carries only the finding (`{{LAST_ERROR}}`), not the output tail, so this is
what the implementer sees.

### D5. Prompts

- `implement.md`: after "Add or update a regression test…", say that the factory checks it by
  running the changed test files on the base commit with only those files copied in; that the
  test must fail there by an assertion or because it imports a module the change adds; and that
  a test must not load a module dynamically or assert that a file exists to get past the check.
- Triage: the likely paths name files that exist, or new source files the change will add; a
  test file that does not exist yet is left out.

A repository with its own copy of `implement.md` updates it in its own pull request.

## Risks / Trade-offs

- [A test imports the new module and asserts almost nothing] → It still has to pass twice on the
  head, and the reviewer judges it against the contract. Today the same test passes the proof
  after one more round, with an "exists" assertion added (issue #112), so the gate was not
  stronger in practice.
- [The 4000-character tail cuts the line that names the module] → No report is read, so the
  proof is inconclusive, as today.
- [A runner prints a form D2 does not know] → Inconclusive, as today. The table in the tests is
  where a new form is added.
- [An alias suffix matches a changed file by coincidence] → It is only accepted for `@/` and
  `~/` prefixes, at a `/` boundary, and the file must be absent from the base.

## Migration Plan

Deploy the runner (the proof runs there) and the server (the triage prompt). Rollback is
reverting the commit: no stored data changes. A proof already recorded keeps its verdict.

After the next batch of a factory, compare the share of runs whose first proof was refused
(10 of 15 on 2026-12-15 in braindog_v3) from `factory_gate_outcomes`.
