# Proposal

## Why

The regression proof refuses a test that imports a module the pull request creates: on the base
commit the module does not exist, the test file cannot load, and the proof answers
"Inconclusive". In braindog_v3 on 2026-12-15, 10 of 15 merged runs had their first proof
refused, 8 of them for this reason. Each refusal cost an agent round of 4 to 10 minutes, and the
agents got past it by loading the module dynamically and asserting that the file exists
(issue #112), which is a worse test than the one they wrote first.

The implementer is not told how the proof runs. Its prompt says only "a regression test that
fails without the fix and passes with it".

## What Changes

- A base run that fails because a test imports a missing module counts as a failure of the test
  when that module is a file the pull request adds. Every other load failure stays inconclusive:
  a syntax error, a module the pull request does not add, a timeout, a stop.
- An inconclusive finding for a missing module names the module, so the implementer knows what
  to fix without the test output.
- The implement prompt (`packages/workflows/defaults/prompts/implement.md`) says how the proof
  runs (the changed test files, copied onto the base commit) and what it accepts.
- The triage prompt asks that the contract's likely paths name no test file that does not exist
  yet. A guessed glob such as `src/workspace/*.browser.test.ts` appeared in 10 of 25 contracts
  and made unrelated runs wait for each other.

Not in this change: the head still has to pass twice, the reviewer still judges the test, and a
test that passes on the base is still refused.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: the requirement "A regression proof shows a run's tests catch the bug" changes
  what a base run that cannot load means when the missing module is one the pull request adds.

The two prompt changes are wording for agents, not system behaviour, and add no requirement.

## Impact

- `packages/runtime/src/services/regression-proof.ts`: the classification of a base failure.
  The proof runs on the runner, so the change needs a runner deploy (and a restart of the local
  runner).
- `packages/workflows/defaults/prompts/implement.md` and the triage prompt in
  `packages/server/src/services/factory/roles/factory-triage.ts`.
- Repositories with their own copy of the flow's prompts keep the old text until they update it.
  braindog_v3 has one (`.funny/workflows/prompts/implement.md`, identical to the default today).
- `openwiki/architecture/issue-factory.md`: the description of the proof.
- No database, contract or client change.
