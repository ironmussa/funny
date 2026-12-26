# Proposal

## Why

`packages/server/src/services/factory/` holds 86 flat files (27,800 lines) with a `factory-` prefix. Landing changes, guarding tests, the regression proof, GitHub access, integration lanes, run storage and the flow engine sit side by side, and any file may import any other. Nothing says which files form one responsibility, so a change to one part (the next one is `factory-affected-tests`, on the regression proof) has to be read against the whole folder.

## What Changes

- Group the factory's files into folders, one responsibility each: `landing`, `test-guard`, `proof`, `github`, `lanes`, `flow`, `flow-setup`, `runs`, `runner-jobs`, `settings`, `roles`, `engine`.
- Give each folder one public entry (`index.ts`). Code outside a folder imports only that entry.
- Declare which folders may import which, in one table, and fail `bun run lint` on any other import (`fitness:factory-modules`).
- Cut the few imports that would make a leaf folder depend on the engine: the batch store behind an interface in `landing`, the proof record written by the engine and not by `proof`, the base-branch and lane helpers that live in `factory-settings.ts` today.
- No package is created. A folder that follows the rules can become one later by moving it.
- No behavior changes: no flow, state, API, database or UI change.

## Capabilities

### New Capabilities

- `factory-module-boundaries`: the factory's modules, their public entries and the allowed imports between them, checked by a fitness function.

### Modified Capabilities

None.

## Impact

- `packages/server/src/services/factory/**`: every file moves into a folder; import paths change.
- Importers outside the folder: `trpc/ports/factory*.ts`, `hosts/bun/main.ts`, `routes/threads.ts`.
- Tests in `packages/server/src/__tests__/{services/factory,db,routes,trpc}`: import paths only.
- `scripts/fitness/check-factory-modules.ts` (new), `package.json` (`lint`).
- Path references in `CLAUDE.md`, `openwiki/architecture/issue-factory.md`, `docs/architecture/`, and the open change `factory-affected-tests`.
- Open branches that touch the factory will conflict on paths; the moves land in small steps to keep each conflict short.
