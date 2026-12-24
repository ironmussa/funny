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

Median milliseconds per call:

| Call                         | Rust  | Blood |
| ---------------------------- | ----- | ----- |
| `getCurrentBranch`           | 0.05  | 1.07  |
| `listBranches`               | 0.08  | 1.02  |
| `listBranchesDetailed`       | 0.07  | 0.95  |
| `getDefaultBranch`           | 0.05  | 0.77  |
| `getLog` (20)                | 0.26  | 1.61  |
| `getLog` (500)               | 6.10  | 28.55 |
| `getCommitBody`              | 0.07  | 0.82  |
| `isAncestor` (40 commits)    | 0.34  | 1.59  |
| `isAncestor` (whole history) | 28.89 | 64.45 |
| `getUnpulledHashes`          | 0.10  | 0.88  |
| `getCommitFiles` (HEAD)      | 11.01 | 4.53  |

- The answers were equal, except the order of `getLog` (500): Blood's is `git log`'s, Rust's is not.
- The Rust module keeps repositories open between calls (`repo_cache.rs`); this one opens the
  repository each time, which is part of the gap on the small calls.
- `getCommitFiles` is faster because `git.diff.diff_trees` skips equal subtrees, while the Rust code
  lists both trees in full. The Rust code could do the same.

## What stops a full migration

- Blood's `git` package only reads. `addWorktree`, `removeWorktree` and `resetSoft` write.
- It refuses `extensions.worktreeConfig`, which funny's sparse worktrees turn on, and
  does not read split or sparse indexes, multi-pack indexes or reftable.
- It has no blame, stash, general config reader (`getRemoteUrl`, upstreams) or repository monitor.
- funny ships a Windows x64 build; Blood's Windows support is experimental.
- Blood is pre-alpha: no compatibility before 1.0, and its README lists known gaps in the
  ownership checker.
