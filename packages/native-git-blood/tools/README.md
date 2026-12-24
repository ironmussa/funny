# Tools

- `setup.sh <folder> [test]` clones Blood at v0.0.22, applies `../patches` and builds in `<folder>/ws`
  the module on the patched sources (`native-git-blood.node`, with `index.js`) and `walks.bin`.
- `log-on-workers.patch` makes the module's `getLog` use `walk_par`, which only patch 5 has.
  `setup.sh` applies it.
- `walks/` times history walks in Blood alone: `walks.bin <repo> HEAD~400 times`. With `list` it
  prints the ids, to compare with `git rev-list`.
- `compare-log.mjs <repo> <module>...` compares `getLog` between builds from JavaScript, for example
  `../native-git/index.js` and `<folder>/ws/index.js`.

Patches 4 and 5 show only in a repository with a commit-graph: `git commit-graph write --reachable`.
