# Design

## Context

See proposal.md for the motivation. The facts that shape the approach:

- `services/factory/github/` already exposes interfaces of its own (`FactoryGithubPort`,
  `FactoryRepoReader`, `FactoryPullRequests`, `FactoryLaneBranches`,
  `FactoryLaneReportReads`, the CI actions). They are close to the split this change
  wants: issues on one side, code on the other.
- What leaks is `@funny/core/github-app`, imported by 26 files outside `github/`:

  | Module               | Names imported                                                                                                                                        |
  | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `landing`            | `CiState`, `FailingCheck`, `IntegrationProvider`, `MergeMethod`, `BaseChanges`, `PullRequestFiles`, `REGRESSION_PROOF_CHECK`, `REVIEW_STATUS_CONTEXT` |
  | `admission`          | `IssueBlocker`                                                                                                                                        |
  | `test-guard`         | `PullRequestFile`, `PullRequestFiles`                                                                                                                 |
  | `roles`              | `CiState`, `PullRequestComment`                                                                                                                       |
  | `lanes`              | `CiState`, `FailingCheck`                                                                                                                             |
  | `flow`, `flow-setup` | `GithubCallError`                                                                                                                                     |
  | `settings`           | `BranchRules`                                                                                                                                         |
  | `engine`             | `FailingCheck`, `IntegrationProvider`, `GithubCallError`                                                                                              |

- `fitness:factory-modules` (`MODULES` in `scripts/fitness/check-factory-modules.ts`)
  checks imports between factory modules, the database and server services. It does not
  look at package imports.
- The text `Closes #N` that links a pull request to its issue is written by the
  implementing agent, from the flow's prompts (`.funny/workflows/prompts/implement.md`,
  `open-pr.md`). The server never writes it.
- Steps receive what they use through six step capabilities built once per attempt
  (`engine/factory-step-capabilities/`), where a feature a host lacks is already `null`.

## Goals / Non-Goals

**Goals:**

- No file of the factory outside `github/` knows GitHub, and a lint rule keeps it so.
- The seam is shaped so that an adapter for another host is new code in a new module,
  plus one line at the resolution point.
- Zero behavior change, shown by the existing suites.

**Non-Goals:**

- A second adapter of any kind (GitLab, in-memory fake) or a provider contract suite.
- A provider column or any migration.
- Proving the ports fit GitLab. Without a second adapter that cannot be proved; the
  ports are only kept free of GitHub's API shapes.
- Touching `@funny/core/github-app`, the runner, the client or the flow's prompts.

## Decisions

### D1. A `host/` module that imports nothing

`services/factory/host/` holds the two port interfaces, their types and the host error.
Its `MODULES` entry is `{ imports: [], db: false, services: [] }`, and it imports no
package either. Every other module that needs a host type imports `host`; `github`
imports `host` to implement it.

Alternative: put the ports in `@funny/shared`. Rejected for now: the scope is the
server's factory only, and a shared location invites the runner and the client to depend
on types that have one consumer. Moving a leaf module later is cheap.

### D2. Two ports, split by the object acted on

- `IssueTracker`: list ready issues, read an issue and its detail, set and remove issue
  labels, comment on an issue, create an issue, and `dependencies` (nullable, D4).
- `CodeHost`, grouped by capability so a step takes only what it uses
  (`Pick<CodeHost, …>`), as the current interfaces already allow:
  - `repo`: file and directory reads at a ref, the default branch, branch rules;
  - `branches`: existence, create, delete, compare, own commits of a lane;
  - `pullRequests`: find, state, files, comments, reviews, labels, close, mark ready,
    bring up to date with its base, revert;
  - `ci`: state of a commit, failing checks, re-run, commit statuses the factory sets
    (review verdict, regression proof);
  - `landing`: merge, move a ref, server-side merge (today's `IntegrationProvider`), and
    `queue` (nullable, D4).

One adapter object may implement both ports. They are separate types because issues in
one system and code in another is the likeliest second configuration.

Alternative: one `Host` port. Rejected: a later split would touch every caller again.

### D3. Host types are the factory's own

Each leaked type gets a host type in `host/` with the fields the factory reads, and the
adapter maps to it. Names lose "Github" and keep the domain's words:

| Today (`@funny/core/github-app`)                  | `host/`                                                |
| ------------------------------------------------- | ------------------------------------------------------ |
| `GithubCallError`                                 | `HostCallError` (D5)                                   |
| `CiState`, `FailingCheck`                         | `CiState`, `FailingCheck`                              |
| `PullRequestFile(s)`, `PullRequestComment`        | same names                                             |
| `BranchRules`, `BaseChanges`, `MergeMethod`       | same names                                             |
| `IssueBlocker`                                    | `IssueBlocker`                                         |
| `IntegrationProvider`                             | members of `CodeHost.landing`                          |
| `REGRESSION_PROOF_CHECK`, `REVIEW_STATUS_CONTEXT` | constants in `host/`; the adapter uses the same values |

Where today's type is already a plain record of what the factory reads, the host type is
structurally the same and the adapter's mapping is the identity. Where it carries a raw
API field the factory does not read, the field is dropped. A field the factory does read
keeps its name, so assertions in existing tests do not change.

"Pull request" stays. An adapter for a host with merge requests would translate.

### D4. `null` only where hosts really differ

`CodeHost.landing.queue` and `IssueTracker.dependencies` are `T | null`. The GitHub
adapter always provides both. Everything else is required, and an adapter decides how it
fulfils it (bringing a branch up to date may be a merge or a rebase).

Alternative: every member optional. Rejected: it fills the rules with checks that are
never true today and hides which differences are real.

### D5. A closed host error

```ts
type HostCallError =
  | { kind: 'rate-limited'; resetAt: Date | null; message: string }
  | { kind: 'not-found' | 'forbidden' | 'conflict' | 'transient' | 'invalid'; message: string };
```

The adapter classifies `GithubCallError` into it in one function. The rules that today
read an HTTP status or `blockedByGithubLimit` read the kind. `factory-github-retry`, the
per-route call count and the 5,000-an-hour budget stay in `github/`.
`blockedByGithubLimit` / `nextBlockedCiStep` keep their logic and move behind a
host-named export, since `landing` and `engine` only need "is this run waiting for the
host's limit, and until when".

A status code the mapping has no rule for becomes `transient` when it is 5xx or a
network error and `invalid` otherwise, which is how the callers treat them today.

### D6. An opaque repository reference, resolved in the adapter

The ports are already bound to one repository when a step receives them, so most
operations take no repository argument. Where the domain must carry one (a lane's
record, a log line), it carries a `HostRepoRef`: a branded string the adapter makes and
reads. `resolveRepo` (the remote's URL), the App installation token and the cap by the
enabler's access stay in `github/` with their tests unchanged.

### D7. One resolution point

`engine` gets `resolveFactoryHost(factory) → ResultAsync<{ issues, code }, …>`, called
where the provider is built per attempt and by the watcher for its tick. It is the only
place that imports `github/`'s constructors, and today it always returns the GitHub
adapter. The step capability builders take `{ issues, code }` in place of the GitHub
ports. `testProvider` keeps its flat host; its fields are retyped to the host types.

No provider column: a column with one possible value is dead state. Whoever adds a
second adapter adds the column with `github` as its default and a branch here.

### D8. The guardrail extends `fitness:factory-modules`

Two checks are added to `check-factory-modules.ts`, in the same pass:

- a non-test file of `services/factory/**` outside `github/` that imports
  `@funny/core/github-app` (type-only imports count);
- such a file that names an identifier matching `/\bGithub[A-Z]\w*/` .

No exception list. The `MODULES` table changes: every module that lists `github` today
lists `host` instead, except `engine`, which lists both. Tests stay exempt, as they are
for the module rules: adapter tests mock GitHub on purpose.

The checks are switched on in the last commit, so no temporary allow-list exists.

Alternative: a new fitness script. Rejected: it is the same boundary and the same table.

### D9. The issue ↔ pull request link stays in the prompt

The grilling assumed the server might write `Closes #N`. It does not: the agent writes
it from the flow's prompts. No `CodeHost` operation is added for it. The ADR records
that this text is a GitHub convention living in the flow's prompts, and that a separate
issue tracker would close the issue through `IssueTracker` after the merge.

### D10. Delivery order

One openspec change, one commit per module, each green on its own:

1. `host/` with the types and ports; `github/` implements them and still exports its old
   names.
2. `test-guard`, `admission`, `flow`, `flow-setup`, `settings` (type swaps only).
3. `landing` (types, `IntegrationProvider` → `CodeHost.landing`, the nullable queue).
4. `lanes`, `roles`.
5. `engine`: the resolution point, the capability builders, `testProvider`.
6. Remove the old exports from `github/index.ts`, update `MODULES`, switch the checks on.
7. Documentation and the ADR.

## As built

What the implementation found and changed in the decisions above:

- **D1.** `host/` imports no factory module. It does import types from `neverthrow` and
  `@funny/shared` (`CiBlockedCause`), and it holds the pure rules over host records that
  other modules need without the adapter: `issue-text.ts`, `review-state.ts`,
  `blocked-ci.ts` (`blockedByHostLimit`, `nextBlockedCiStep`) and `prNumberOf`.
- **D2.** The ports are not grouped into `repo` / `branches` / `ci` / `landing` members.
  `CodeHost` keeps the flat operations the factory had plus `pullRequests`, `laneBranches`
  and `laneReports`; the batch queue's host is `FactoryLandingHost`
  (`pullRequests.integrationFor`). One object serves both ports
  (`FactoryHost = IssueTracker & CodeHost`), and the engine's dependency is still named
  `github`. About sixty test files build fakes of that shape; regrouping it would rewrite
  them for no change in what a rule can do.
- **D5.** A seventh kind, `no-access`: no credential for the repository (the host is not
  connected, not installed there, or the enabler has no access). A send fails whole on it
  and refuses one issue on a `forbidden`, as before. 422 is `invalid`, not `conflict`.
  Pull request operations and the issue listing keep their own error
  (`HostAccessError`: `not-configured`, `not-installed`, `no-access`, `github-error`),
  because its kind is recorded in step results and asserted by the adapter's tests.
- **D6 and D7.** The ports are not bound to a repository per attempt. The adapter is built
  once per server process and every operation names who asks (a reader or a pull request
  reference: repository, enabler, project), which is how the credential is capped by the
  enabler's access on each call. `resolveFactoryHost` (`engine/factory-host.ts`) is the
  one place that picks the adapter; a missing access is still refused per call, with the
  same message. `HostRepoRef` is a plain string alias, not a brand: a brand would need a
  cast at every test literal.
- **D4.** As designed: `IssueTracker.dependencies` and `CodeHost.pullRequests.queue`.
  GitHub's adapter also keeps the queue's three calls under their old names for its own
  tests.
- **Tests.** No assertion changed. What changed in existing tests: import paths, type
  names, the error literals of fakes (`{ status: 404 }` became `{ kind: 'not-found' }`),
  and the shape of fakes for the two nullable members.

## Risks / Trade-offs

- [A mapping drops or renames a field a gate reads] → host types keep the names of the
  fields the factory reads; each module's commit runs that module's suites, and no
  assertion may change. A test that needs a changed assertion is a finding, not an edit.
- [The error classification changes when a run waits or fails] → one classification
  function with a table test over the status codes and messages the current code
  branches on, written before the callers move.
- [The ports are shaped by GitHub alone and will not fit another host] → accepted. The
  change removes GitHub's API shapes from the rules; it does not claim more. The ADR
  says so, so the first second adapter is expected to adjust the ports.
- [The `Github*` identifier check has false positives] (a comment, a string) → the check
  reads identifiers from the same import/AST helpers the script uses, not raw text; if a
  legitimate name appears, it is renamed, since there is no exception list.
- [Conflicts with in-flight factory branches] (`factory-stack-on-path-overlap`,
  `worktree-setup-queue`, `factory-runner-interruption` are unpushed) → land those
  first, or rebase this change onto them; commits per module keep each conflict small.

## Migration Plan

No data migration and no deploy ordering: the server's behavior is the same before and
after. Rollback is reverting the commits. A server deploy is enough; the runner is not
touched.
