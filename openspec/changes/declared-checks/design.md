# Design

## Context

- `planCheck` (`runtime/services/checks/toolchain.ts`) turns a request into a plan from the manifests of the thread's directory.
- `createOutputParser` (`shared/checks/test-output.ts`) already reads `##funny-test {json}` lines from any command of a `test` run. It was internal to funny's vitest and node reporters.
- `.funny.json` is otherwise read from the project's main checkout, because it prepares worktrees that do not exist yet.

## Goals / Non-Goals

**Goals:** any project gets the full widget from a declaration and, if it wants totals, a few printed lines; nothing in funny names a tool or language for it.

**Non-Goals:** a settings form for `checks`; events for the other kinds (their steps have their own format); recognising a declared command in the passive Bash card of other providers.

## Decisions

1. **Read from the checkout the check runs in.** The declared command names files of that branch (`sh run-tests.sh`), exactly like a package.json script, which is read there too. It gives the agent nothing new: it can edit package.json scripts today, and a call without `command` is approved as `funny_run_checks <kind>` in both cases.
2. **A declaration wins even when the request has a scope.** Falling back to detection for a scope would run another tool than the project chose. A string therefore runs whole, with a note.
3. **Templates with `{}` for scope and filter.** `scope` and `filter` are added after the command, filter first (so `-- {}` works for the scope), only when the request has them; a placeholder inside `command` would leave a dangling `--filter` when there is none. funny quotes the value, so a template with `{}` inside quotes is refused: it would undo the quoting.
4. **Lenient.** A malformed `checks` or entry reads as absent with a warning, like `worktree`: it must not discard `postCreate`. The summary of a run repeats the warnings about `checks`, and the reason when the whole file is ignored, because detection would otherwise run something else in silence.
5. **The note is decided after the run.** The plan says `unrecognised`; the summary adds the note only if the output had no event, count or issue.
6. **The redirect matches the declared command only.** Environment assignments, a time limit, a `cd` to the same directory and output readers are allowed around it; other arguments are not, since the tool would run something else. The gate reads the file at each Bash call, so a declaration the agent just added counts.
7. **Settings merge into the file as written**, not as parsed: parsing drops a malformed lenient key, and saving another field would then erase it.

## Risks / Trade-offs

- A repository that declares a slow `test` runs all of it for a scoped call → the note says to pass `command`, and the object form takes a scope.
- A script that prints events and a known format counts twice → `events-only`, documented as the first event.
