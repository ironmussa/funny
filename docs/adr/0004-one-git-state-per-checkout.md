# The client keeps one Git state per checkout, and one planner asks for it

The History graph and the powerline under the prompt showed different line counts for the
same folder. Each view kept what it had asked for: the client held a status per thread, one
per project and one per branch of the graph, so an update reached one of them and not the
others, and the same `git status` was asked for several times.

The client now keeps two facts, each once, in `packages/client/src/data/git/`:

- **a checkout**: what is uncommitted in a folder, and the branch at its `HEAD`;
- **a branch comparison**: a branch against its base and its remote, with its pull request.

A thread's status is not stored: it is the join of both (`entries.ts`). A checkout is named
by its folder (`@funny/shared/git-checkout`), so a local thread, its project with no thread
open and the graph read the same row. A sandbox's clone and another user's folder have keys
of their own.

One planner (`actions.ts`) chooses the request that answers a question. The threads of a
project on screen are asked for together, and the open thread goes with them.

`fitness:client-git` fails on a call to the Git API anywhere else in the client. The files
that still make one are listed in the check, and the list only shrinks.

See `openspec/changes/archive/2026-12-28-git-repository-per-checkout/`.

## Consequences

- A local thread on a branch that is not checked out shows that branch's commits and pull
  request, never the folder's changes, which are another branch's.
- A late answer cannot replace a newer one: each request reserves its place when it is made.
- When only a pull request is news, only the pull request is written.
- A status answers for the branch known to be checked out. When an answer is clean, nothing
  in it says which branch that is; the project's branch listing does.

## Left out on purpose

- **The runner is unchanged.** It still scans a folder once for each kind of question, and
  compares every local thread with one base. Both are later steps of the same change.
- **Diffs, logs, stashes and actions** still call the API from their own hooks, and are the
  check's list.
