# The factory reaches its host through two ports, and only the adapter knows GitHub

The issue factory's rules (admission, landing, review, risk, lanes) used to import
GitHub's client package (`@funny/core/github-app`) for its types, its error and its
constants. They now reach the system that hosts the factory's issues and code only
through two ports, declared in `services/factory/host/`:

- **`IssueTracker`**: the issues the factory admits, their labels, comments and
  dependencies, and the issues the factory opens and closes.
- **`CodeHost`**: the repository's contents and branches, pull requests with their CI,
  reviews, comments and merge, and what a lane does there.

`services/factory/github/` is the adapter that implements both with one object
(`FactoryHost = IssueTracker & CodeHost`). `engine` is the only module that imports it,
at one place (`resolveFactoryHost`, `engine/factory-host.ts`). `fitness:factory-modules`
fails on a factory file outside the adapter that imports `@funny/core/github-app` or
names a `Github…` identifier, with no exception list.

A failed call reaches the rules as a `HostCallError` with a closed kind (`rate-limited`,
`not-found`, `forbidden`, `conflict`, `transient`, `invalid`, `no-access`). The adapter
classifies GitHub's HTTP status in one function (`github/factory-host-errors.ts`);
retries and the per-route call count stay in the adapter.

Two members are `null` on a host that lacks them, so a caller must handle their absence:
`IssueTracker.dependencies` (no blockers from the tracker) and
`CodeHost.pullRequests.queue` (no base requires the host's merge queue).

This is architecture hygiene. There is no second host, and the change behaves as before.
See `openspec/changes/factory-host-ports/`.

## Left out on purpose

- **No second adapter, no in-memory fake, no provider contract suite.** Without a real
  second host they would be guesses. The ports are free of GitHub's API shapes; they
  are not proved to fit another host. Expect the first second adapter to adjust them.
- **No provider column.** A column with one possible value is dead state. Whoever adds
  an adapter adds the column with `github` as its default and a branch in
  `resolveFactoryHost`.
- **"Pull request" stays** the domain's word (columns, UI, glossary). An adapter for a
  host with merge requests translates.
- **Every call still names who asks.** The adapter is built once per server process, and
  each operation carries a reader or a pull request reference (repository, enabler,
  project), because the credential is capped by that enabler's access on each call. The
  ports are not bound to one repository per attempt. The repository travels as
  `HostRepoRef`, a string the rules carry and compare and never read inside.
- **The dependency's field is still named `github`** in the engine's dependencies and in
  the tests' fakes. Renaming it touches about sixty test files and changes nothing a
  rule can do.

## Where GitHub still shows outside the adapter

These are known, and each is a place a second host would have to change:

- `Closes #N`, which links a pull request to its issue, is written by the implementing
  agent from the flow's prompts (`.funny/workflows/prompts/`), and `create_pr` adds the
  line when the agent left it out (`host/closing-reference.ts`, written through
  `CodeHost`'s `pullRequests.body`). With a separate issue
  tracker, the factory would close the issue through `IssueTracker` after the merge.
- `prNumberOf` (`host/pull-request-url.ts`) reads a pull request's number from a URL of
  the form `…/pull/<n>`.
- The kind `github-error` of `HostAccessError` (pull request operations and the issue
  listing) is recorded in step results, so its name is kept.
- `READY_ISSUES_PAGE`, the size of one issue listing, is the adapter's constant, read by
  the engine.
- The read-only roles' prompts and the factory's messages to people say "GitHub".
