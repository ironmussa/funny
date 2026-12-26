# factory-module-boundaries Specification

## Purpose

Keeps the issue factory's source in modules with one responsibility each, reached through their public entries, and fails the lint on an import the declared table does not allow.

## Requirements

### Requirement: Every factory source file belongs to one module

Every source file under `packages/server/src/services/factory/` SHALL live in exactly one module folder declared in the factory module table. The fitness check `fitness:factory-modules` SHALL fail when a source file sits directly in `services/factory/` or in a folder the table does not declare. Test files are exempt.

#### Scenario: A file is added outside a module

- **WHEN** a source file is added at `services/factory/factory-new-thing.ts`
- **THEN** `bun run lint` fails and names the file

#### Scenario: A folder is added without declaring it

- **WHEN** a source file is added at `services/factory/reports/summary.ts` and `reports` is not in the module table
- **THEN** `bun run lint` fails and names the undeclared module

### Requirement: A module is imported through its public entry

Code outside a factory module SHALL import that module only through its `index.ts`. This applies to other factory modules and to the rest of the server. The check SHALL fail on an import of any other file of the module from outside it. Test files are exempt.

#### Scenario: Another module imports an internal file

- **WHEN** a file in `engine/` imports `../landing/factory-merge-queue.js`
- **THEN** `bun run lint` fails and says to import `landing` through its index

#### Scenario: The rest of the server imports an internal file

- **WHEN** `trpc/ports/factory.ts` imports `services/factory/runs/factory-runs-reads.js`
- **THEN** `bun run lint` fails

#### Scenario: A test imports an internal file

- **WHEN** a file under `__tests__` imports `services/factory/landing/factory-merge-queue.js`
- **THEN** the check reports no violation

### Requirement: Imports between modules follow the declared table

The module table SHALL list, for each module, the factory modules it may import. The check SHALL fail on an import of a module that the importer's entry does not list, including a type-only import. The table SHALL contain no cycle, and the check SHALL fail when an edit to the table introduces one.

#### Scenario: A leaf module imports the engine

- **WHEN** a file in `landing/` imports `../engine/index.js`
- **THEN** `bun run lint` fails and names both modules

#### Scenario: A type-only import crosses a boundary that is not declared

- **WHEN** a file in `test-guard/` adds `import type { FactoryRun } from '../runs/index.js'` and `test-guard` does not list `runs`
- **THEN** `bun run lint` fails

#### Scenario: The table gains a cycle

- **WHEN** the table is edited so that `github` lists `settings` while `settings` lists `github`
- **THEN** the check fails and names the cycle

### Requirement: Leaf modules do not reach the database or the server's services unless declared

The module table SHALL mark each module as allowed or not allowed to import the server's database layer (`db/**`, `drizzle-orm`) and the server's other services. The check SHALL fail on such an import from a module that is not allowed it. `test-guard`, `flow` and the queue logic of `landing` SHALL NOT be allowed the database layer.

#### Scenario: The merge queue imports the database

- **WHEN** a file in `landing/` other than its declared store adapter imports `../../../db/index.js`
- **THEN** `bun run lint` fails

#### Scenario: The store adapter imports the database

- **WHEN** the batch store adapter that the table declares imports `drizzle-orm`
- **THEN** the check reports no violation

### Requirement: The check proves its own rules

`fitness:factory-modules` SHALL run a test file that classifies a fixed set of allowed and forbidden imports, and fail when any of them is classified wrongly, before it scans the repository's files.

#### Scenario: The rule tests run in lint

- **WHEN** `bun run lint` runs
- **THEN** the rule tests run before the repository's files are scanned, and a failing one fails lint
