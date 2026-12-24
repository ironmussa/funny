# Standalone executables

`funny` is also published as one executable per OS and architecture, built with
`bun build --compile`, for machines without Bun or Node. The executable embeds Bun, the
server and the runner; the files it cannot embed travel beside it.

```
funny-<version>-<os>-<arch>/
  funny[.exe]
  funny-assets/
    client/     the web UI (packages/client/dist)
    protocol/   gRPC proto descriptors
    defaults/   built-in factory flows and pipelines
```

Run it like the npm CLI: `./funny`, `./funny --team https://…`, `./funny --help`.

## Releasing

Push a tag that matches `version` in `package.json`:

```bash
npm version patch          # 0.1.14 → 0.1.15, commits and tags v0.1.15
git push origin main --follow-tags
```

`.github/workflows/release-binaries.yml` builds every target on its own runner
(linux x64 / arm64, macOS arm64 / x64, Windows x64), smoke-tests each executable
(`scripts/standalone/smoke.ts`: health check, client page, local runner registered),
and attaches the archives plus `SHA256SUMS.txt` to the tag's release, creating a draft
when none exists. A tag that does not match `package.json` fails the run. Run the
workflow by hand to get the archives as workflow artifacts without a release.

## Building locally

```bash
bun run --cwd packages/client build
bun scripts/build-standalone.ts                 # host target
bun scripts/build-standalone.ts --target bun-linux-arm64 --no-archive
bun scripts/standalone/smoke.ts dist/standalone/funny-*-linux-x64/funny
```

## Size and start-up

Measured on linux x64 (Bun 1.4.4):

| Build                           | Executable | Gzipped | `--help` start |
| ------------------------------- | ---------- | ------- | -------------- |
| `--minify`                      | 126 MB     | 54 MB   | 460 ms         |
| `--minify --bytecode` (default) | 164 MB     | 74 MB   | 40 ms          |
| `--minify` + `upx -9`           | 55 MB      | 52 MB   | 1.2 s          |

About 95 MB of every executable is Bun itself. UPX halves the size on disk but not the
download (the archive is gzipped anyway), adds a second to every start and keeps the
whole image in memory, so it is opt-in (`--upx`, Linux only: it breaks macOS code
signatures, and packed Windows executables trip antivirus heuristics).

## Not embedded

- **Claude Code**: the executable runs the `claude` placed in `funny-assets/`, else the
  one on `PATH`.
- **Codex, Playwright, agent-desktop**: not bundled; those providers and tools report
  themselves unavailable.
- **Native git (gitoxide)**: falls back to the git CLI. Git changes made outside funny (a commit
  in a terminal, an edit in an editor) are not reported as they happen, since the git watcher
  needs the native monitor: they show when the window gets the focus, and within 45 seconds
  while Changes or History is visible.
- **Background checks** (`funny_run_checks` as a job): need `run-cli.js` on disk, so they are
  not available yet.
- **DeepAgent**: its server runs under Bun from node_modules, so the provider is not offered.
- **Terminals**: on Linux and macOS they use the in-process backend (no PTY daemon), so they
  do not survive a restart. On Windows they need node-pty under Node, which is not shipped,
  so the standalone executable has no terminals there.
