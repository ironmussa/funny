# Proposal

## Why

A step of a factory flow reaches the run, GitHub and the runner through three nested bags of
dependencies, each built from the one above it:

| Bag                         | File                                       | Members | Optional | Callbacks |
| --------------------------- | ------------------------------------------ | ------: | -------: | --------: |
| `FactoryWatcherDeps`        | `engine/factory-watcher-state.ts`          |      26 |       24 |        14 |
| `FactoryFlowRunsDeps`       | `engine/factory-flow-runs-support.ts`      |      19 |       16 |        15 |
| `FactoryActionProviderDeps` | `engine/factory-action-provider/shared.ts` |      66 |       56 |        37 |

(Measured on `origin/master` at `e45ed11c8` by counting the members of each interface. The review
said 67; one member has a call signature written over two lines.)

`engine/factory-flow-runs-provider.ts` (580 lines) is mostly glue between the second and the third:
`issueDepsOf`, `splitDepsOf`, `approvalDepsOf`, `triageDepsOf`, `reviewDepsOf`,
`integrationDepsFor`, `continuationFor` and `proofFor` turn the host's ports into one flat object
for a single `createFactoryActionProvider` call. Inside the provider, every step file gets the
whole bag (`ActionCore.deps`), so any of its 66 members is one property access away. The files
also pass each other 22 "link" closures across 7 interfaces. The reach of each file shows how
little of the bag each one needs:

| Step file                    | Bag members read |
| ---------------------------- | ---------------: |
| `roles.ts` (triage, review)  |               29 |
| `threads.ts` (agent steps)   |               13 |
| `factory-action-provider.ts` |               13 |
| `approvals.ts`               |               10 |
| `head.ts` (risk of the head) |                7 |
| `proof.ts`                   |                6 |
| `pr.ts`, `core.ts`           |                5 |
| `holds.ts`                   |                4 |
| `merge.ts`                   |                3 |

Adding a step input means editing the bag, the glue and every test fake that spreads a partial
bag. `shared.ts` and `factory-flow-runs-provider.ts` changed together in 15 commits (out of 21
and 19), the most coupled pair in the factory. Seven test files (5,414 lines) build the bag by
hand, and a member a test leaves out silently turns a feature off (an absent `queue` merges
serially, an absent `continuation` starts a new thread per step).

The pieces this change builds on are now on master: the merge gate
(`landing/factory-merge-gate.ts`), how a run ends (`engine/factory-run-settlement.ts`) and the
role runner (`role-runner/`, with its runner adapter in `engine/factory-role-threads.ts`). The
admission decision (`factory-admission-decision`) is not: it has not been proposed yet.

## What Changes

- A run's flow attempt builds a few cohesive **step capabilities** once, from the host's ports and
  the stored run: the run record, its threads, its issue, its pull request, its gates and its
  coordination with the factory's other runs. Each has only required members; an absent feature
  is an explicit value (`null`, or an implementation that answers "none"), never an omitted key.
- Each step module takes the capabilities it uses, by name. No step module sees the others' inputs.
- **Step 1**: the capabilities, built from today's `FactoryActionProviderDeps` by one adapter, and
  the triage and review steps (`roles.ts`, the widest reader) taking them. Nothing else changes:
  the provider's entry and every test fake stay as they are.
- **Step 2**: the other step modules take capabilities; the flow runs build them from
  `FactoryFlowRunsDeps` directly; `FactoryActionProviderDeps`, the step-1 adapter and the glue
  functions of `factory-flow-runs-provider.ts` are deleted; the tests build capabilities through
  one fake (`testing.ts`) instead of spreading a partial bag.
- The width of the interfaces is measured before and after with one script, and a compile-time
  check keeps optional members out of the capabilities.
- No behaviour changes: the steps make the same reads and writes, in the same order, as the same
  user.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a refactor: what each step of a factory flow reads, writes and decides does not
change (`skip_specs: true`).

## Impact

- Server, `packages/server/src/services/factory/engine/`: a new folder `factory-step-capabilities/`
  (one file per capability, the builder, the fake); `factory-action-provider.ts` and every file
  under `factory-action-provider/` take capabilities instead of `ActionCore.deps`;
  `factory-flow-runs-provider.ts` shrinks to building the attempt's capabilities;
  `FactoryActionProviderDeps` leaves `shared.ts`.
- Not touched: `FactoryWatcherDeps` and the watcher's module state (the admission change's scope),
  `FactoryFlowRunsDeps` (the host's ports stay as they are; only their consumer changes), the run
  settlement, the merge gate, the role runner, `MODULES` in `check-factory-modules.ts`.
- Tests: the seven provider test files move to the capability fake in step 2; no test changes in
  step 1. `module-size-limits.test.ts` includes the new folder.
- Docs: `openwiki/architecture/issue-factory.md` (how a step reaches the run) and the factory
  paragraph of `CLAUDE.md`, which names `factory-action-provider.ts`.
- No database, contract, client or runtime change.
