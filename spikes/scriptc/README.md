# scriptc spike: compiling funny to native binaries

[scriptc](https://github.com/vercel-labs/scriptc) (Vercel Labs, v0.5.2, experimental)
compiles TypeScript to LLVM and links a native executable. What it cannot compile
statically runs in a _Node island_: a `libnode` loaded into the binary.

This spike measures how much of funny compiles, and makes the first piece that
did not compile at all (the process layer) compile.

## Setup on this host

```bash
mkdir -p /tmp/scriptc-try && cd /tmp/scriptc-try
npm install scriptc@0.5.2 @scriptc/libnode-linux-x64-gnu@0.5.2   # ~700 MB
```

scriptc links with `clang`. This host has no clang and no sudo, so a shim calls
`zig cc` (pip package `ziglang`) and fixes two flags zig does not take
(`-target x86_64-unknown-linux-gnu` becomes `x86_64-linux-gnu.2.39`, `-lgcc_eh`
becomes the path of gcc's `libgcc_eh.a`): `/tmp/scriptc-try/shim/clang`, put
first in `PATH`. A CI build needs a real clang.

## Phase 0: coverage map (`coverage-sweep.sh`, `coverage.tsv`)

`scriptc coverage` per module of `packages/shared/src` and `packages/core/src`
(320 files, 90 s each):

| package                                                    | analyzable | 100 % native (no dynamic tier) | type errors | timeout |
| ---------------------------------------------------------- | ---------- | ------------------------------ | ----------- | ------- |
| shared                                                     | 201        | 104                            | 1           | 0       |
| core (before phase 2)                                      | 46         | 30                             | 61          | 11      |
| core (after phase 2, `coverage-core-after.tsv`, 121 files) | 80         | 33                             | 28          | 13      |

- scriptc type-checks with its own Node declarations: `NodeJS.ProcessEnv`,
  `NodeJS.Platform` and `globalThis.Bun` do not exist, and child streams are
  nullable. Of core's 61 type-error files, almost all failed only through
  `shared/lib/child-env.ts` (39) and `core/git/process.ts` (32), fixed in phase 2.
  The 28 left fail in their own code: `github-app/app-jwt.ts` (14, `crypto`
  overloads), `agents/reap-orphaned-agents.ts`, the Codex process files and the
  LLM tools (`NodeJS.ProcessEnv`, implicit `any`, `Bun.Glob`), and
  `spawn-bun.ts`, which scriptc never builds.
- The 11 timeouts are the agent providers (`agents/index.ts`, deepagents, pi,
  the LLM API process): their dependency graphs do not finish analyzing in 90 s.
  The runtime and server entry points did not finish in 10 minutes.
- "Static" counts include the dynamic tier (values typed only at run time:
  zod, effect, neverthrow). Fully native modules are mostly types, state
  machines and pure helpers.

## Phase 1: a native binary of pure code (`thread-transition.ts`)

`thread-machine.ts` compiles, gives the same transitions as Bun, but **xstate
runs in a Node island**: the 3.6 MB binary loads `libnode.so` by absolute path
(`/tmp/scriptc-try/...`) and every transition crosses the bridge.

|                        | native    | Bun       |
| ---------------------- | --------- | --------- |
| 100 000 transitions    | ~6 000 ms | ~1 000 ms |
| start + one transition | ~72 ms    | ~23 ms    |

A module is worth compiling natively only if its dependencies compile too.

## Phase 2: Bun → Node process layer (`git-probe.ts`)

`core/git/process.ts` used `Bun.spawn` / `Bun.spawnSync` behind a `globalThis.Bun`
check, which scriptc cannot type. It is now split:

- `process-spawn.ts`: options, result, errors, environment, kill helpers.
- `spawn-bun.ts` / `spawn-node.ts`: `spawnCommand` and `spawnCommandSync`.
- `process.ts` imports `#spawn`, resolved by the `imports` map of
  `packages/core/package.json`: `bun` → Bun backend (Bun at run time and
  `Bun.build --target=bun`), `scriptc` and `default` → Node backend.
  All four resolutions were checked.
- `__tests__/spawn-backends.test.ts` runs the same cases on both backends.

Result: `process.ts` goes from _not analyzable_ to **96 % static**, and
`git-probe` (funny's real `gitRead` / `executeSync` / `executeShell`) builds to a
**23 MB fully native binary** (no libnode loaded, only libc/libm) with the same
output and time as Bun (~95 ms).

## Phase 3: Claude Agent SDK as a Node island (`sdk-island.ts`)

```bash
scriptc build spikes/scriptc/sdk-island.ts \
  --node-island=@anthropic-ai/claude-agent-sdk --optimization dev -o sdk-island
```

- The default `release` build ran out of memory (LLVM codegen SIGKILLed at
  14.5 GB). `--optimization dev` built in 70 s at 4.8 GB.
- The executable is **717 MB**: it embeds the SDK's 342 MB `claude` binary and
  libnode.
- **Bug:** the island is unpacked to `~/.cache/scriptc/node-islands/<hash>/`
  with the `claude` binary at mode `0600`, so the SDK fails to launch it. After a
  manual `chmod +x` it works. funny would pass `pathToClaudeCodeExecutable`.
- With that, a haiku query answers like under Bun: ~2.1 s and ~286 MB RSS
  either way (the time is the `claude` CLI's).

## Conclusion

- A native runner is not worth it today. The agent work happens in the `claude`
  CLI, which the SDK spawns anyway, so the island gives the same speed and
  memory as Bun in a 717 MB file. And the runner's other dependencies (Hono,
  Socket.IO, gRPC, `bun:sqlite`, about 100 `Bun.*` uses) were not migrated.
- Worth keeping: the `#spawn` seam. It removes the `globalThis.Bun` check from
  the process layer, tests both backends, and makes `core/git` compilable, which
  any non-Bun target (Node, Workers, scriptc) needs.
- Candidates for small native tools: code that depends only on `process.ts` and
  pure `shared` modules (git helpers, `checks/classify.ts`, file search).
