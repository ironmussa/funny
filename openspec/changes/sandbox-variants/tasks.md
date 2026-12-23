# Tasks

## 1. Sandbox package

- [x] 1.1 `@funny/shared/sandbox-variant`; `variants` in the capabilities, `variant` in create / template requests, `resolveSandboxSize` by variant; verified by unit tests and the provider contract suite.
- [x] 1.2 InstaBox `android`: `templateId` for a machine without a snapshot, template name per variant; verified by provider tests.
- [x] 1.3 Template manager per variant, cleanup of other builds only; verified by manager tests (sibling variant kept, unsupported variant refused).

## 2. Server

- [x] 2.1 Migration 199: `variant` on `project_sandbox_settings` and `thread_sandboxes`.
- [x] 2.2 Project sandbox settings store and check the variant, reset it with the connection, and store the default size; verified by service and route tests.
- [x] 2.3 Launch, retry and recovery carry the variant, and the runner env names it; verified by service and launcher tests.
- [x] 2.4 Prewarm per (connection, variant), one build at a time per connection; verified by prewarm tests.

## 3. Runner

- [x] 3.1 `canUseDevice`, the device server in an android sandbox (no start / stop, waits for boot); verified by tests.

## 4. Client

- [x] 4.1 Variant picker in the project settings, sizes by variant, indexed setting; verified by component and data tests.

## 5. Integration

- [x] 5.1 Docs (openwiki, CLAUDE.md), `bun run lint`, `bun run typecheck`.
- [x] 5.2 Real test: a thread on an InstaBox `android` sandbox installs an APK and shows a screenshot; the template saves and a second thread starts from it.
- [x] 5.3 Fixes from the real test (2026-12-22, InstaBox): the template build starts after the thread's machine, so it cannot take its place in a one-machine plan; `launch_app` passes `--pct-syskeys 0`, since `monkey` refuses an Android without physical keys.
