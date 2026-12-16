# Proposal

## Why

The issue factory has a `github/` module, but GitHub is not contained in it. 26 files in
eight other modules (`landing`, `admission`, `test-guard`, `roles`, `lanes`, `flow`,
`flow-setup`, `settings`, `engine`) import types and constants straight from
`@funny/core/github-app` (`GithubCallError`, `FailingCheck`, `CiState`, `BranchRules`,
`IssueBlocker`, `PullRequestFiles`, `IntegrationProvider`, …). `fitness:factory-modules`
only checks imports between factory modules, so nothing stops the leak from growing.

The factory's rules (admission, landing, review, risk) therefore depend on the shape of
GitHub's API. Connecting another code host or another issue tracker would mean editing
those rules, not writing an adapter. This change is architecture hygiene: it makes the
seam real, with GitHub as the only adapter. No second provider is built.

## What Changes

No behavior changes. Every existing test passes with its assertions untouched; only
types and imports move.

- A new factory module, `host/`, declares two ports and their types, and imports nothing:
  - `IssueTracker`: read and list issues, issue labels, issue dependencies, comments on
    an issue, creating an issue (a lane's follow-up).
  - `CodeHost`: branches, repository reads (including the flow on the default branch),
    pull requests, their comments, reviews and labels, CI, merge, merge queue, revert.
- The `github/` module becomes the adapter that implements both ports. Only `engine`,
  where the provider is built, imports it.
- The GitHub-shaped types used by the domain become the factory's own types in `host/`,
  without "Github" in their names and without raw API fields. "Pull request" stays the
  domain's word (columns, UI, glossary).
- Capabilities a host may lack are `null` members, checked at compile time: the merge
  queue and issue dependencies. Bringing a branch up to date with its base, reviews and
  revert stay required operations under neutral names.
- `GithubCallError` gives way to a host error with a closed set of kinds (`rate-limited`
  with its reset time, `not-found`, `forbidden`, `conflict`, `transient`, `invalid`).
  Retries and the per-route call count stay inside the adapter.
- The domain holds an opaque repository reference. Reading the remote's URL, the GitHub
  App token and the cap by the enabler's own access stay inside the adapter, with their
  tests.
- One resolution point returns `{ issues, code }` for a factory, built once per attempt
  like the step capabilities. Today it always returns the GitHub adapter.
- A fitness rule, with no exception list, fails when a file of `services/factory/**`
  outside `github/` imports `@funny/core/github-app` or names a `Github*` type.
- Documentation: `GLOSSARY.md` (`IssueTracker`, `CodeHost`, host), the factory section of
  `CLAUDE.md`, `openwiki/architecture/issue-factory.md`, and an ADR recording what was
  left out on purpose.

Left out on purpose:

- No second adapter: no GitLab, no in-memory fake, no provider contract suite.
- No provider column in `factory_settings` or the runs, and no migration.
- No rename of "pull request".
- Nothing outside `packages/server/src/services/factory/**`: threads' pull requests with
  `gh` on the runner, the workbench's Pull Requests / Issues / Actions tools and sandbox
  tokens keep using GitHub directly.

## Capabilities

### New Capabilities

- `factory-host-ports`: the boundary between the factory's rules and the system that
  hosts its issues and code: which parts of the factory may know the host, how a
  capability a host lacks is represented, and how host failures reach the rules.

### Modified Capabilities

None. `issue-factory`, `factory-gate-outcomes`, `factory-spec` and
`factory-pipeline-board` keep their requirements: what the factory does with issues,
pull requests and gates is unchanged.

## Impact

- **Code:** `packages/server/src/services/factory/**` (new `host/` module, the `github/`
  adapter, and the 26 files that import `@funny/core/github-app` today).
  `scripts/fitness/check-factory-modules.ts` (the `host` entry in `MODULES`, the new
  rule) and its test.
- **Not affected:** the database, the tRPC `factory` group, the client, the runner,
  `@funny/core/github-app` itself, the flow definition and its prompts.
- **Risk:** a wide mechanical edit of the factory's types. A wrong mapping between a
  GitHub type and its host type would change a gate's decision; the existing factory
  suites are the check.
