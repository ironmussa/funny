# native-git-blood (experiment)

Nine of the reads of [`@funny/native-git`](../native-git) (Rust + gitoxide) written in
[Blood](https://github.com/anomalyco/blood), on Blood's own `git` package. **Nothing in funny loads
it**: `packages/core/src/git/native.ts` still uses the Rust module.

```sh
sh build.sh             # needs blood 0.0.21, clang 16+ and Node's headers
bun test .              # against the git CLI; skipped while not built
bun bench.ts <repo>     # against the Rust module, which must be built too
```

`src/ops.blood` has the git reads, `src/abi.blood` the one C entry point (JSON in, JSON out),
`napi.c` runs it on libuv's workers and `index.js` gives the functions their usual signatures.

## Result (2026-12-24, Linux x86-64, funny's repository: 3,850 commits, 6,941 files)

Median milliseconds per call. The Rust module keeps repositories open between calls
(`repo_cache.rs`); "reopened" drops that cache before each call, which is what Blood does here.

| Call                      | Rust | Rust, reopened | Blood |
| ------------------------- | ---- | -------------- | ----- |
| `getCurrentBranch`        | 0.06 | 0.20           | 1.14  |
| `listBranches`            | 0.08 | 0.36           | 1.34  |
| `getLog` (20)             | 0.26 | 0.58           | 1.83  |
| `getLog` (500)            | 6.33 | 7.18           | 30.52 |
| `getCommitBody`           | 0.07 | 0.45           | 1.37  |
| `isAncestor` (40 commits) | 0.42 | 0.75           | 2.49  |
| `getCommitFiles` (HEAD)   | 2.02 | 3.68           | 5.07  |

The comparison found two defects in the Rust module, both fixed there since: `getLog` walked
breadth-first, not by date like `git log`, and `getCommitFiles` read both trees in full (11 ms).

## What stops a full migration

- Blood's `git` package only reads. `addWorktree`, `removeWorktree` and `resetSoft` write.
- It refuses `extensions.worktreeConfig`, which funny's sparse worktrees turn on, and
  does not read split or sparse indexes, multi-pack indexes or reftable.
- It has no blame, stash, general config reader (`getRemoteUrl`, upstreams) or repository monitor.
- funny ships a Windows x64 build; Blood's Windows support is experimental.
- Blood is pre-alpha: no compatibility before 1.0, and its README lists known gaps in the
  ownership checker.
