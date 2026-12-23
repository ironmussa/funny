# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- The server builds the reviewer's prompt (`twoAxes`, `RESULT_FORMAT`, `reviewPrompt` in `roles/factory-review.ts`). The reviewer's thread is read-only: it has `Read`, `Glob`, `Grep`, `Bash` and the built-in sub-agents, no network and no Skill tool.
- `blockingReviewFindings` blocks on every `critical` or `high` finding that is not a code smell, and a smell is a `standards` finding without `rule`. A new axis therefore blocks with no change to that rule.
- `axis` is a closed enum. A verdict with an unknown value does not parse.
- The implementer's prompt is a file. A repository's copy on its default branch replaces the built-in.
- `fix-ci.md` already asks to reproduce the failure first, so it does not change.

## Goals / Non-Goals

**Goals:**

- Each axis starts with a fresh context and one question.
- Security is looked at in every whole-pull-request review.

**Non-Goals:**

- A separate security step, scanner or model.
- The lane finish analysis (`factory-lane-finish-report.ts`) and the `code-review` workflow. They keep their axes.
- Loading skills in factory threads.
- Changing the risk class, the number of review rounds or the order of the steps.

## Decisions

### D1. One Defects axis that includes security

Bugs and security holes are found the same way: by following the changed code to its callers and inputs. One sub-agent reads that code once.

_Alternatives:_ a security axis only leaves bugs inside Spec, where the problem is today. Two axes (bugs and security) cost two more sub-agents, and most changes have no security surface. If the figures in D6 show security findings being missed, split it then.

### D2. The axis always runs

_Alternative:_ run it only when the change touches sensitive paths. Those globs name files such as migrations and authentication, but a missing ownership check is usually added in an ordinary route, which no glob matches.

### D3. Only what the change introduces

A Defects finding must be a problem the change introduces or newly makes reachable, with the input or state that triggers it. A problem that was there before is not a finding. Without this limit, the implementer would be sent back to fix code its issue does not cover, and use up its three reviews.

The security part of the brief names what to look for: missing or wrong authorization and ownership checks, data of one user reaching another, untrusted input reaching a shell, query, path or HTML, secrets in code, logs or responses, and unsafe defaults or removed checks.

### D4. `defects` joins the enum, and integration reviews use it

`axis` becomes `spec | standards | defects`, still optional, so stored verdicts read as before. The review of an integration merge asks whether both sides still work, which is a Defects question, so its findings move there from `spec`. It stays one pass without sub-agents, since its scope is a few paths.

### D5. Rules written in our prompts, not skills loaded at run time

The rules come from `code-review`, `tdd` and `diagnosing-bugs` of `mattpocock/skills`, at the commit in `skills-lock.json` (`6f7f7831`). They are adapted because those skills ask a person to confirm test seams or to help reproduce a bug, and nobody answers in a factory run. The read-only roles cannot load a skill, and a factory on another repository would not have them.

The source and commit are noted in a comment beside the reviewer's prompt, and in the wiki for `implement.md`, whose whole text reaches the agent.

_Alternative:_ have the implementer load the skills, with a note that nobody will answer. It gets upstream fixes for free, but gives the agent instructions that contradict each other and depends on what each runner has installed.

### D6. Self-review is an instruction, not a gate

The implementer reads its own diff once and fixes what it finds. Nothing records or checks it, and the reviewer is not told about it, so it cannot lean on it. Standards are left out: the implementer already carries the most context, and the reviewer judges them.

Whether it pays for itself is read from what the factory already stores: `scripts/factory-gate-audit.ts` (proof and review holds, agent cost) and the outcome breakdown (first review passed, agent fixes), before and after.

## Risks / Trade-offs

- [More false positives send good changes back] → D3's limits, and the existing rule to report only what was verified in the code. Compare the review holds before and after.
- [The same problem is reported under Spec and Defects] → Each brief says what belongs to the other. A duplicate costs a line in the comment, not a round.
- [A rollback of the server meets stored `defects` verdicts it cannot parse] → Before a rollback, let the runs under review finish. A run whose verdict cannot be read needs a new review.
- [A longer `implement.md` is followed less closely] → Add a few lines and merge them with the bullets that already cover root cause and regression test.
- [Test-first does not fit every issue, such as docs] → The text applies to changes that need a regression test.

## Migration Plan

Record the baseline figures, deploy the server, and compare after the next runs. This repository's own prompt applies once it is on `master`. To roll back, deploy the previous server and revert the prompt files.
