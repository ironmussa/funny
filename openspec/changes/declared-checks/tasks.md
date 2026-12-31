# Tasks

## 1. Declaration

- [x] 1.1 `.funny.json` `checks`: type, lenient schema, warnings, published JSON Schema; verify with `funny-config-schema.test.ts`
- [x] 1.2 Settings save merges into the file as written; verify with `project-config-service.test.ts`

## 2. Runs

- [x] 2.1 `planCheck` uses the declared command, with scope, filter and `verify`; verify with `toolchain.test.ts` in projects without a known manifest
- [x] 2.2 `FUNNY_TEST_EVENTS=1` for test runs, and the unrecognised note decided after the run; verify with a real shell script in `check-tool.test.ts`

## 3. Redirect

- [x] 3.1 Redirect declared commands under the project's setting; verify with `check-redirect.test.ts`

## 4. Documentation and verification

- [x] 4.1 Document `checks` and the test events in `docs/visualizer-plugins.md`, and the key in openwiki
- [x] 4.2 `bun run lint`, `bun run typecheck` and the affected suites pass
- [ ] 4.3 In a project without a known manifest, a Claude thread's `kind: "test"` shows the live widget and a Bash call of the declared command is redirected
