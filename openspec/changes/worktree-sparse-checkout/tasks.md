# Tasks

## 1. Configuration and validation

- [ ] 1.1 Add `worktree?: { exclude?: string[] }` to `FunnyProjectConfig` (`packages/shared/src/types/funny-config.ts`) and the lenient `worktree` schema (`.catch(undefined)`) to `funnyProjectConfigSchema`; verify with a `config-reader` test that a malformed `worktree` key keeps `postCreate` and `portGroups` readable
- [ ] 1.2 Add the pure `sparseExcludePatterns(config)` in `@funny/shared` returning `{ patterns, ignored }` (leading `/` normalised to `!/…`, rejecting empty, absolute, `..`, leading `-`/`!`, line breaks); verify with a table test covering every rule from the spec

## 2. Sparse worktree creation (core)

- [ ] 2.1 Add a `sparseExclude` option to `createWorktree`; when non-empty, `addWorktree` skips gitoxide and runs `worktree add --no-checkout`, `sparse-checkout set --no-cone --stdin`, `read-tree -mu HEAD`, reporting the `worktree:sparse` progress step; verify with a core test on a temp repo that excluded files are absent, the rest present, and `git status --porcelain` is empty
- [ ] 2.2 Route a failure of any sparse step through `discardFailedWorktree`; verify with a test that forces the sparse step to fail and asserts no folder, registration or new branch remains
- [ ] 2.3 Verify with a test that a commit in a sparse worktree keeps the excluded files in its tree, and that the main checkout's `core.sparseCheckout` stays unset

## 3. Native git reads on sparse worktrees

- [ ] 3.1 Test the native status summary, diff summary and uncommitted stats (`packages/native-git`, through their core wrappers) on a sparse worktree; verify they report no changes, or route them to the git CLI when the worktree is sparse and verify the test then passes

## 4. Runtime wiring

- [ ] 4.1 Read `sparseExcludePatterns(readProjectConfig(projectPath))` in `prepareWorktree` and `POST /api/worktrees` and pass it to `createWorktree`; report ignored entries in the progress label; verify with a worktree-preparation test that the step label lists the count and the ignored entries
- [ ] 4.2 Add the `[SPARSE CHECKOUT]` block to `buildSystemPrefix`, fed at agent start from the checkout's own sparse state (worktree mode only, re-filtered, capped at 50 patterns); verify with `system-prefix` and launch-plan tests that a sparse worktree gets the block and a full checkout does not

## 5. Documentation

- [ ] 5.1 Document `worktree.exclude` in `openwiki/domain/threads-and-worktrees.md` (example, what stays in commits, `git sparse-checkout add`, git ≥ 2.35, out-of-scope checkouts) and add a one-line pointer in the `.funny.json` section of CLAUDE.md; verify the documented example parses with `funnyProjectConfigSchema` in a test

## 6. Integration check

- [ ] 6.1 Run `bun run lint`, `bun run typecheck` and the core / runtime / shared suites; then in an isolated `bun run dev:instance`, create a worktree thread on a repo with `worktree.exclude` and confirm the setup step, the missing folder, a clean Changes panel and the agent's `[SPARSE CHECKOUT]` block
