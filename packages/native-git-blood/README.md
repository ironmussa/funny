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
| `getCurrentBranch`        | 0.06 | 0.2            | 0.8   |
| `listBranches`            | 0.08 | 0.2            | 0.7   |
| `getLog` (20)             | 0.30 | 0.7            | 1.2   |
| `getLog` (500)            | 7.20 | 7.0            | 16.8  |
| `getCommitBody`           | 0.08 | 0.3            | 0.8   |
| `isAncestor` (40 commits) | 0.41 | 0.8            | 1.8   |
| `getCommitFiles` (HEAD)   | 1.99 | 3.8            | 4.0   |

Where Blood's extra time goes, measured in native programs without Bun:

- **Reading objects.** `pkg/git/pack.blood` asks for 256 KiB of the pack for every object body. Once
  the object is not at the start of its read window it reads the pack file again, so a commit of a
  few hundred bytes costs a 256 KiB read. Asking only for what the object can take up in zlib form
  cuts the log of 500 commits from 10-11 ms to 5-6 ms; gitoxide takes about 4.6 ms with the open.
- **Opening the repository.** About 0.5 ms against 0.1 ms: Blood reads the whole pack index
  (2.6 MB here) and copies it, gitoxide maps it.
- **The bridge** is about 0.04 ms a call. Its first version ran a call twice when the answer passed
  64 KiB, which had doubled `getLog` (500) to about 31 ms.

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
