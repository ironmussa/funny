# Proposal

## Why

The factory's reviewer judges a pull request on two axes, Spec and Standards. Everything else it must catch (races, broken callers, data loss, security holes) is one line inside Spec, so the sub-agent that checks the issue also hunts for bugs, and one job can mask the other. No step of the flow looks for security problems in the code on purpose. The implementer, on its side, is asked for a regression test but not to write it first, and opens the pull request without looking at its own diff.

## What Changes

- The reviewer judges a third axis, **Defects**: bugs, races, broken callers, data loss and security problems the change introduces, whatever the issue says. It runs in its own sub-agent like the other two.
- **Spec** narrows to the issue: every case it names, implemented correctly, nothing nobody asked for, and a valid regression test.
- A finding may carry `axis: "defects"`. A `critical` or `high` one blocks the merge, as a Spec finding does. The pull request comment shows the axis in its own section.
- The review of an integration merge reports its findings as Defects.
- The built-in `implement.md` prompt asks the implementer to:
  - reproduce a bug with a command that fails before forming a theory of its cause;
  - write the test first, one case at a time, with expected values that do not come from the code under test;
  - review its own diff once before it opens the pull request, for the issue's cases, defects and security. Not for coding standards, which stay the reviewer's.
- This repository's own copy of the prompt (`.funny/workflows/prompts/implement.md`) gets the same text.

The order of the flow does not change: the independent review still starts with the checks, after the pull request opens, and its verdict holds for one commit.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: adds what the reviewer judges (three separate axes and which findings block) and how the built-in flows ask the implementer to work before the pull request.

## Impact

- **Shared:** `axis` in `packages/shared/src/contracts/factory.ts` accepts `defects`. No migration: verdicts are stored as JSON.
- **Server:** the prompt and the pull request comment in `services/factory/roles/factory-review.ts`.
- **Workflows package:** `defaults/prompts/implement.md`, used by `issue-to-merge` and `issue-to-pr`.
- **Cost:** one more sub-agent per review of a whole pull request, and a longer implementer turn.
- **Other repositories:** one that keeps its own copy of `implement.md` does not get the new text until its copy is updated. The reviewer's change reaches every factory.
- **Docs:** `openwiki/architecture/issue-factory.md`.
- **Deploy:** server only.
