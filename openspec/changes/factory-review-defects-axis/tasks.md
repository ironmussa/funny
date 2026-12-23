# Tasks

## 1. Baseline

- [x] 1.1 Run `scripts/factory-gate-audit.ts` for a project with recent factory runs, read its outcome breakdown, and record in this change's `baseline.md` the proof holds, review holds, first reviews passed and agent cost, with the number of runs behind each

## 2. Reviewer

- [x] 2.1 Add `defects` to the finding's `axis` in `packages/shared/src/contracts/factory.ts`; verify with contract tests that a `high` Defects finding blocks, a `low` one does not, and verdicts with `spec`, `standards` or no axis read as before
- [x] 2.2 Rewrite the axes of the review prompt in `roles/factory-review.ts` as three (Spec narrowed, Defects with its security list and the limit of D3, three sub-agents or one after the other), add `defects` to the result format and note the source skill and commit in a comment; verify by updating the prompt test in `factory-roles-provider.test.ts`
- [x] 2.3 Ask for `defects` in the review of an integration merge; verify with a test of that prompt
- [x] 2.4 Show a Defects section in `reviewComment`, between Spec and Standards; verify with a test that has a finding on each axis
- [x] 2.5 Describe the three axes in `openwiki/architecture/issue-factory.md` and fix the comments that say two axes for the reviewer; verify with `rg -i "two axes"` that only the lane finish and the skill itself are left

## 3. Implementer

- [x] 3.1 Add the reproduction, test-first and self-review instructions to `packages/workflows/defaults/prompts/implement.md`, merged with the bullets already there; verify with a test in `factory-flow-validation.test.ts` that the rendered prompt has them, and that the self-review comes before opening the pull request
- [x] 3.2 Copy the file to `.funny/workflows/prompts/implement.md`; verify with `diff` that both are the same, and that `repo-issue-to-merge.test.ts` keeps this repository's prompt files equal to the built-in ones
- [x] 3.3 Note in `openwiki/architecture/issue-factory.md` where the instructions come from (skill and commit) and that a repository with its own copy must update it; verify the text names both skills

## 4. Integration

- [x] 4.1 Run `bun run lint`, `bun run typecheck` and the factory tests of `shared`, `workflows` and `server`; verify that all pass
- [ ] 4.2 On test-funny, run an issue whose natural fix leaves a security problem the issue does not mention; verify that the review reports on three axes, and record in `baseline.md` whether Defects caught it
- [ ] 4.3 After at least 10 runs with the change, repeat 1.1 and record the comparison in `baseline.md`; verify that it states whether to keep, adjust or split the Defects axis
