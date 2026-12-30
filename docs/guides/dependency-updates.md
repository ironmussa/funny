# Updating dependencies

Dependabot does not open version-update PRs for the Bun workspace
(`open-pull-requests-limit: 0` in `.github/dependabot.yml`). We update every
package at once, locally, and land the result as one PR. Security updates still
arrive as their own Dependabot PRs. GitHub Actions versions still come as one
grouped weekly PR.

## Steps

1. Branch from an up-to-date `master`, in a worktree if the main checkout holds
   other work.
2. Bump the versions: `bun update --latest`, or edit the `package.json` files.
   Move packages that must match together:
   - the whole `vitest` / `@vitest/*` family (the client's Storybook tests);
   - `@tanstack/db` with `@tanstack/react-db`;
   - `@anthropic-ai/claude-agent-sdk` with `pinned` in
     `packages/shared/src/claude-code-version.json` (the SDK's
     `claudeCodeVersion`).
3. `bun install`. In a new worktree, also build or copy the native git module
   (`bun run build:native`).
4. Run every check. Majors usually break the typecheck or the build before the
   tests:

   ```bash
   bun run lint
   bun run typecheck
   bun fmt --check .
   bun run test                              # every package except the client
   bun run --cwd packages/client test        # client unit tests
   bun run build
   bun run --cwd packages/client build-storybook
   ```

5. Fix what broke, in the same branch. Keep formatter-only output from an
   upgrade of Bun (which ships `bun fmt`) in its own commit.
6. Open one PR. CI also runs GPUIX on macOS and Windows, e2e, and the format
   check as CI sees it. Merge once it is green.

## Known constraints

- **`web-tree-sitter` stays at 0.20.8.** The `tree-sitter-wasms` grammars need
  that ABI. Dependabot ignores it.
- **`satteri`:** the client vendors the `@bruits/satteri-wasm32-wasip1` browser
  binding in `packages/client/vendor/satteri-wasm32-wasip1`, with a smaller
  initial memory. Refresh that copy to the same version, as `THIRD_PARTY.md`
  describes.
- **`typescript-eslint-typescript`** (the runtime's promise lint) stays on the
  TypeScript range `typescript-eslint` declares as its peer; TypeScript 7 is
  outside it.
- **`typescript-classic`** (the tests of evflow's editor plugin) stays below
  TypeScript 7, which has no in-process language service (`lib/tsserverlibrary`).
- **`@agentclientprotocol/sdk` stays at 2.15.0** (exact, in the root and
  `packages/core`). 2.16.0 removes `usage` from `PromptResponse` and its parser
  drops the field, so the context usage of an ACP agent that sends only `usage`
  would stop with no error. Moving on needs `token_usage` updates in the agents
  and in `packages/core/src/agents`.
- **`jsdom` stays at 30.** With 31.3.0 a `bun test --parallel` worker keeps the
  memory of every test file it ran: a sixth of the client suite peaked at
  4.7 GB instead of 0.9 GB. Measure that before moving on; passing tests do not
  show it.
- **Patched packages** (`patchedDependencies` in the root `package.json`): port
  each patch to the new version, or drop it when upstream has the fix.
