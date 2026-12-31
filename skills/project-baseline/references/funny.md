# H. funny worktrees (`.funny.json`)

funny runs each agent thread in its own git worktree. `.funny.json` at the repository root tells it how to make a fresh worktree usable: which `.env` files to copy, which ports to give it, what to install. Without it a worktree is a bare checkout: no `node_modules`, no `.env`, and every dev server fights for the same port.

Add this group when the user works with funny (the repo already has `.funny.json`, or the user says so). Otherwise mention it in the plan as optional and move on.

Last checked against funny's schema in December 2026 (`packages/shared/src/funny-config-schema.ts` and `types/funny-config.ts` in `ironmussa/funny`). When that repo is at hand, read the schema there before writing: it is the source of truth.

## How funny reads it (the facts the rules below come from)

- **Read from the project's main checkout**, at every worktree creation, never from the worktree's branch. A change on a feature branch does nothing for new worktrees until it is in the checkout the runner reads (landed and pulled, or edited there).
- **One wrong field discards the whole file.** A JSON syntax error, or a wrong type in `envFiles`, `portGroups`, `postCreate`, `processes`, `automations` or `checkpointExclude`, makes funny ignore all of it. Recent funny says so as a failed `config` step of the worktree setup; older versions say nothing and the worktree just comes up with no setup. Only `setup` (an out-of-range number falls back to its default) and `worktree` (a malformed key reads as absent) are lenient, and those show as warnings. Unknown keys are ignored (a warning names them, with a "did you mean" for a case slip like `postcreate`).
- **Order of setup:** checkout (sparse when `worktree.exclude` is set), `.claude/commands` and `.claude/skills` synced, ports allocated and `.env` files written, then the `postCreate` commands one after the other. `postCreate` failures are collected, not fatal: the agent starts anyway unless the thread was created with `requireSetup`.
- **`envFiles` are copied from the main checkout.** With `portGroups`, the port variables a file holds are replaced by the worktree's ports; a file without any, or every file when there are no `portGroups`, is copied as it is, unless the worktree already has it. On funny versions before December 2026 a file was copied only together with `portGroups` and only if it held a port variable: if the user's funny is older, copy other `.env` files in `postCreate` instead.

## The keys

| Key                 | Shape                                          | Use it for                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `portGroups`        | `[{ "name", "basePort", "envVars": [...] }]`   | One group per thing that listens. Every worktree gets a free port per group, written to all its `envVars`, avoiding the ports of sibling worktrees.                                                          |
| `envFiles`          | `["path/to/.env", ...]`                        | The `.env` files that carry those port variables, relative to the root.                                                                                                                                      |
| `postCreate`        | `["cmd", { "cmd", "queue" }]`                  | Commands run in the new worktree, in order. A string waits in the `setup` queue; an object names its queue.                                                                                                  |
| `setup`             | `{ concurrency, timeoutMs, retries, queues }`  | Limits of the queues: `concurrency` 1–16 (default 2), `timeoutMs` 10 000–1 800 000 per command (default 120 000), `retries` 0–3 (default 1), `queues` named limits (`checks` defaults to 2, any other to 1). |
| `worktree.exclude`  | `["big/folder/", "*.mp4"]`                     | Large tracked paths agents never need, left out of the checkout (gitignore syntax, relative to the root). Needs git ≥ 2.35.                                                                                  |
| `checkpointExclude` | `["*.sqlite", "out/"]`                         | Extra paths kept out of rewind checkpoints and undo snapshots (build and dependency folders already are).                                                                                                    |
| `processes`         | `[{ "name", "command", "autoRestart"?, ... }]` | Long-running processes funny starts with the project.                                                                                                                                                        |
| `automations`       | `[{ "name", "prompt", "schedule", ... }]`      | Scheduled agent runs, synced to funny's database on project load.                                                                                                                                            |

## Rules

0. **Start the file with its `$schema`**, so the user's editor completes keys and flags mistakes as they type:
   ```json
   {
     "$schema": "https://raw.githubusercontent.com/ironmussa/funny/master/packages/shared/funny.schema.json"
   }
   ```
1. **Commit `.funny.json`; keep secrets out of it.** It is shared with everyone who runs the repo in funny. Secrets go in funny's project secrets (Settings > project > Secrets), never in this file or in a `postCreate` command line.
2. **Install, don't build, in `postCreate`.** The usual line is the package manager's install, with the lockfile frozen so a worktree never rewrites it: `bun install --frozen-lockfile`, `pnpm install --frozen-lockfile`, `npm ci`, `uv sync --frozen`, `go mod download`. Long builds belong to the agent's task or a named queue (rule 5), not to every worktree.
3. **Every command non-interactive, idempotent, and quick to fail.** It runs with no terminal, may be retried, and can run in a worktree that already has the files. Use `cp -n`, `mkdir -p`, `--yes`; never a prompt, never a dev server (that is `processes`, or the agent's job), never `git checkout`/`switch` (the worktree's branch belongs to the thread).
4. **Copy untracked artefacts from the main checkout, not from the network.** `.env` files go in `envFiles`; other untracked files (prebuilt native binaries, local certificates) are copied in `postCreate`. The main checkout is the parent of the common git dir:
   ```json
   "postCreate": [
     "bun install --frozen-lockfile",
     "cp -n \"$(git rev-parse --path-format=absolute --git-common-dir)/../.env\" .env 2>/dev/null || true"
   ]
   ```
   End a copy that is optional with `|| true`; leave a step that must work without it, so its failure shows on the thread.
5. **Put heavy commands in their own queue.** Many worktrees can be created at once (several threads, the issue factory). Give a command that eats CPU or memory its own queue with limit 1, and raise `timeoutMs` only as much as a cold install actually needs:
   ```json
   "postCreate": ["bun install --frozen-lockfile", { "cmd": "bun run build:native", "queue": "native" }],
   "setup": { "timeoutMs": 300000, "queues": { "native": 1 } }
   ```
6. **One port group per listener, every variable that names its port.** If the server reads `PORT` and the client reads `VITE_SERVER_PORT` for the same server, both go in that group's `envVars`. Space the `basePort`s apart (3001, 5173, 6006) and make sure each variable already appears in the listed `.env` files of the main checkout, or that the file does not exist yet; otherwise it is not written.
7. **Exclude only what no task touches.** `worktree.exclude` is for big assets, recordings, vendored datasets. Never source, tests, or anything a build or test reads: the agent would see a repo with files missing. The excluded files stay in every commit; only the disk copy is skipped. The agent can bring one back with `git sparse-checkout add <path>`.
8. **No `automations` or `processes` unless the user asked for them.** Both act on their own (scheduled agent runs, started processes) for everyone who opens the project.
9. **Changing it is a sensitive change.** funny's issue factory treats `.funny.json` as a high-risk path that needs a member's approval to merge; land it through the normal review, as a change of its own.

## Where the worktrees go

By default `<parent of the repo>/.funny-worktrees/<project>/`, outside the repository, so nothing needs to be ignored. When the repo lives on a slow mount (NTFS over FUSE, a network share), set `FUNNY_WORKTREE_ROOT` on the runner to a local disk: the checkout and the install then run there, and package managers hardlink from their cache. That is a runner setting, not part of this file; tell the user rather than setting it.

## Prove it

- Check the file the way funny reads it. With a checkout of funny at hand: `bun <funny checkout>/scripts/check-funny-config.ts .funny.json` (exit 1 on an error; warnings are printed). Without one: `jq empty .funny.json` for the syntax, and the editor's diagnostics from `$schema` for the shapes.
- When the repository uses lefthook and the user has funny checked out, there is no portable hook to add: the `$schema` and the setup step's own report are the guard. Do not vendor funny's checker into the project.
- Run every `postCreate` command by hand in a throwaway worktree made from the default branch (`git worktree add /tmp/wt-check <default>`, run them there with `cwd` in it, then `git worktree remove /tmp/wt-check`). Run them twice: the second run must succeed too (rule 3).
- In funny, create one worktree thread on the project and read its setup steps in the Activity list: ports allocated, each `cmd:` step completed.
