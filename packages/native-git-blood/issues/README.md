# Issues for Blood

Blood takes no pull requests from outside, only issues. These are ready to paste at
https://github.com/anomalyco/blood/issues/new, one file per issue, with the template
"Compiler / Language Bug". None is published yet (2026-12-24). In the suggested order:

| File                      | Title                                                                                 | Patch               |
| ------------------------- | ------------------------------------------------------------------------------------- | ------------------- |
| [4](4-status-config.md)   | `[compiler] pkg/git: status ignores core.autocrlf / eol and the global ignore file`   | none: it is a bug   |
| [5](5-commit-graph.md)    | `[compiler] pkg/git: history walks ignore the commit-graph`                           | `4-commit-graph`    |
| [1](1-read-window.md)     | `[compiler] pkg/git: pack reads fetch 256 KiB per object body, even for tiny objects` | `1-read-window`     |
| [2](2-index-by-parts.md)  | `[compiler] pkg/git: Store.open reads and copies the whole pack index`                | `2-index-by-parts`  |
| [3](3-parallel-status.md) | `[compiler] pkg/git: status scans the worktree on one core`                           | `3-parallel-status` |

Each file has the reproduction, the measurements and its diff. `5-parallel-log` has no issue of its
own: number 5 offers it.
