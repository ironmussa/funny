# native-git-blood (experiment)

Ten of the reads of [`@funny/native-git`](../native-git) (Rust + gitoxide) written in
[Blood](https://github.com/anomalyco/blood), on Blood's own `git` package. **Nothing in funny loads
it**: `packages/core/src/git/native.ts` still uses the Rust module.

```sh
sh build.sh             # needs blood 0.0.22, clang 16+ and Node's headers
bun test .              # against the git CLI; skipped while not built
bun bench.ts <repo>     # against the Rust module, which must be built too
```

`src/ops.blood` and `src/status.blood` have the git reads, `src/abi.blood` the one C entry point (JSON in, JSON out),
`napi.c` runs it on libuv's workers and `index.js` gives the functions their usual signatures.

## Where this stands (2026-12-24)

- With the five patches Blood is as fast as the Rust module in the long log and the working tree
  status, and gives the same answers. Published Blood takes about twice as long.
- Next: publish the [issues](issues/README.md), then try each new Blood release again without the
  patches. What is left in `getLog` is mostly the JSON between Blood and JavaScript, in `napi.c`,
  `src/abi.blood` and `index.js`.
- To go on from a new machine: install Blood from a clone of its repository with
  `sh tools/install/install.sh --version 0.0.22`, then follow [tools/README.md](tools/README.md).
- The comparison also led to three fixes of the Rust module: pull requests #707, #708 and #709.

## All operations, Rust against Blood

Median ms of 31 calls from Bun, all in one run: Blood 0.0.22, 4 cores, funny's repository with a
commit-graph. Rust is the module of #709. "Patched" is what `tools/setup.sh` builds.

| Operation                     | Rust | Blood 0.0.22 | Blood, patched |
| ----------------------------- | ---- | ------------ | -------------- |
| `getCurrentBranch`            | 0.1  | 1.04         | 0.17           |
| `listBranches`                | 0.18 | 0.66         | 0.23           |
| `listBranchesDetailed`        | 0.22 | 0.81         | 0.37           |
| `getDefaultBranch`            | 0.11 | 1.19         | 0.18           |
| `getCommitBody`               | 0.12 | 1.16         | 0.23           |
| `getUnpulledHashes`           | 0.22 | 0.77         | 0.29           |
| `getLog` (20)                 | 0.36 | 1.56         | 0.46           |
| `getLog` (100)                | 1.36 | 3.24         | 1.82           |
| `getLog` (500)                | 5.27 | 11.65        | 4.24           |
| `getLog` (3,850)              | 36.8 | 73.7         | 25.0           |
| `isAncestor` (40 commits)     | 0.3  | 1.41         | 0.63           |
| `isAncestor` (first commit)   | 1.72 | 61.6         | 2.8            |
| `getCommitFiles` (21 files)   | 2.12 | 3.54         | 2.06           |
| `getCommitFiles` (256 files)  | 10.8 | 27.4         | 11.9           |
| `getCommitFiles` (666 files)  | 21.1 | 44.6         | 20.0           |
| `getUncommittedStats` (clean) | 13.8 | 21.8         | 11.6           |

The answers are the same but for the line counts of a few files in the two largest commits (see
`getCommitFiles` below).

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

## `getUncommittedStats`

`git status` with line counts, on the same repository. Median and CPU milliseconds per call;
"changed" has 120 changed files (60 modified, 20 staged, 40 new).

| Checkout | Rust  | Blood | Rust, CPU | Blood, CPU | `git status` + `git diff --numstat` |
| -------- | ----- | ----- | --------- | ---------- | ----------------------------------- |
| clean    | 14-15 | 24-26 | 31        | 24-26      |                                     |
| changed  | 19-20 | 34    | 36        | 35         | 33-44                               |

gitoxide compares files on several threads (4 cores here) and Blood's `git.status` on one, so Rust
answers sooner for about the same CPU. Limited to one core, clean: Rust 29, Blood 24; changed: Rust 27,
Blood 31.

Compared in 33 situations (staged, deleted, renamed, conflicts, links, submodules, attributes, no
commits yet, ...), 27 give the same answer. Rust was wrong in four
(fixed in #708): it did not count a file removed
from the index (`git rm`, `git rm --cached`, the old name of a `git mv`) or a staged mode change.
Blood is wrong in two, because its `git` package does not read the setting:

- `core.autocrlf` and other content filters: a file they rewrite can count as changed.
- `core.excludesFile`: files only the user's global ignore file covers count as untracked.

`git.status` looks only at whether a submodule's folder exists and knows no `.gitattributes`, so
`src/status.blood` adds both (`binary` and `-diff` only, from the checkout's own files).

## `getCommitFiles` on several cores

From 32 changed files on, the files are shared out among Blood's workers. The Rust column is #709,
which does the same with threads. Median ms from Bun, 4 cores; "x4" is four calls at once.

| Commit        | Rust | Blood | Blood, patched | Blood, patched, one worker |
| ------------- | ---- | ----- | -------------- | -------------------------- |
| 256 files     | 11   | 34    | 14             | 22                         |
| 256 files, x4 | 32   | 71    | 32             | 24                         |
| 666 files     | 21   | 51    | 24             | 46                         |
| 666 files, x4 | 71   | 141   | 64             | 50                         |

- Without the patches below, every worker reads far more of the pack than it needs, so sharing makes
  four calls at once slower than one worker each (52 and 110 ms).
- With the patches one call takes about half the time, and four at once still lose something: the
  cores are busy already, and each share opens the pack again.
- The two modules count 7 of these 922 files differently, by one to five lines: gitoxide is asked
  for a histogram diff, Blood uses its own. Blood's counts are the ones `git show --numstat` gives.

A log cannot be shared out this way, since each commit names the next one. With the ids known
beforehand, reading 500 commits goes from 5.2 to 2.9 ms on 4 workers; that needs git's
`commit-graph`, which Blood's package does not read (patches 4 and 5 below do it). Branch lists take 0.1 ms, too short to gain.

## 0.0.22

The tables above were measured on 0.0.21. On 0.0.22 every operation takes the same time within the
noise, with and without the patches, and gives the same answers. `git.status` still ignores
`core.autocrlf`, `eol` and the global ignore file.

## Patches to Blood's `git` package

`patches/` holds five changes to try there, made on v0.0.22 and tested on Linux x86-64 only. This
package is built on Blood's published `git`, without them. All of `pkg/git`'s tests pass with the
five applied.

| Patch               | What it does                                              | Effect here                                        |
| ------------------- | --------------------------------------------------------- | -------------------------------------------------- |
| `1-read-window`     | reads no more of a pack than an object can take           | `getLog` (500): 10-11 ms to 5-6 ms                 |
| `2-index-by-parts`  | reads the pack index as lookups need it                   | opening: 1.1 ms to 0.3 ms, public Blood repository |
| `3-parallel-status` | adds `git.status.status_par`, `status` on several workers | `status`: 22 ms to 11 ms with 4 workers            |
| `4-commit-graph`    | reads git's `commit-graph` in history walks               | see below                                          |
| `5-parallel-log`    | adds `git.rev.Walk.walk_par`, `walk` on several workers   | see below                                          |

With patch 3 (and 1 and 2) `getUncommittedStats` takes 14 ms clean and 20 ms changed, against Rust's
15 and 21 in the same run, with the same answers as `git.status`. `status_par` needs
`std.tasks.Tasks`, so it is a second function and `status` keeps its signature.

Patch 4 only helps a repository that has a commit-graph, which `git gc` writes and `git clone` does
not. funny's 3,850 commits, in ms, all with patches 1 to 3:

| Operation                               | Without patch 4 | Patch 4 and a graph |
| --------------------------------------- | --------------- | ------------------- |
| `HEAD~400`                              | 3.3             | 0.3                 |
| `HEAD~400` and its merge base with HEAD | 6.3             | 0.5                 |
| 500 commits in topological order        | 28              | 8                   |
| ids of all commits (`walk_oids`)        | 27 (no graph)   | 1.9                 |
| `getLog`'s walk (500, by date)          | 4.5             | 4.4                 |

`getLog` does not gain because it needs the text of every commit it returns.

Patch 5 reads the commits a walk returns on several workers. It needs patches 2, 3 and 4, and a
commit-graph: without one, the walk itself has to read every commit in turn. `getLog` from
JavaScript, in ms, on funny's repository with a commit-graph and 4 cores:

| Commits           | Rust | Blood 0.0.22 | Patches 1 to 4 | All five |
| ----------------- | ---- | ------------ | -------------- | -------- |
| 20                | 0.5  | 2.4          | 0.6            | 0.6      |
| 100               | 1.5  | 4.6          | 2.2            | 2.5      |
| 500               | 6.6  | 15.4         | 8.6            | 6.4      |
| 3,850             | 40   | 79           | 42             | 34       |
| 500, four at once | 11   | 25           | 13             | 13       |

It starts at 128 commits. Four calls at once gain nothing, since the cores are already busy. In
Blood alone, reading 500 commits goes from 5 to 3 ms; the rest is the JSON on both sides of the
Node-API shim. The column "Patches 1 to 4" was built without patch 4, which does not change `getLog`.

## What stops a full migration

- Blood's `git` package only reads. `addWorktree`, `removeWorktree` and `resetSoft` write.
- It refuses `extensions.worktreeConfig`, which funny's sparse worktrees turn on, and
  does not read split or sparse indexes, multi-pack indexes or reftable.
- It has no blame, stash, general config reader (`getRemoteUrl`, upstreams) or repository monitor.
- funny ships a Windows x64 build; Blood's Windows support is experimental.
- Blood is pre-alpha: no compatibility before 1.0, and its README lists known gaps in the
  ownership checker.
